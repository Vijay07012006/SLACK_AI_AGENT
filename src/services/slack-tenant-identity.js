import {createHash} from 'node:crypto';
import pg from 'pg';
import {neon,neonConfig} from '@neondatabase/serverless';
import {databaseConfig} from './db-config.js';
import {createTenantAccessStore,createTenantHttpAccessStore} from './tenant-access.js';
import {isVerifiedPrivateChannel} from './private-channel.js';
import {isOperator} from './safety.service.js';

const teamId=value=>typeof value==='string'&&/^T[A-Z0-9]{1,79}$/.test(value)&&value.trim()===value;
const userId=value=>typeof value==='string'&&/^U[A-Z0-9]{1,79}$/.test(value)&&value.trim()===value;
const botId=value=>typeof value==='string'&&/^B[A-Z0-9]{1,79}$/.test(value)&&value.trim()===value;
const verifiedBootstrapIdentities=new WeakSet();
const verifiedSessionIdentities=new WeakMap();
const neonHost=host=>typeof host==='string'&&/^ep-[a-z0-9-]+(?:\.[a-z0-9-]+)+\.neon\.tech$/.test(host);
const noEnterprise=value=>value===undefined||value===null||value==='';
const exactTeam=(auth)=>auth?.ok===true&&teamId(auth.team_id)&&userId(auth.user_id)&&botId(auth.bot_id)&&noEnterprise(auth.enterprise_id)&&auth.is_enterprise_install!==true&&auth.is_enterprise_install!=='true';

// IDs are deterministic, domain-separated UUIDv8 identifiers, not secrets.
// Distinct teams and user identities map to different tenant/principal keys.
function id(domain,...parts){
 const b=createHash('sha256').update('slack-agent:tenant-identity:v1\0'+domain+'\0'+parts.join('\0')).digest().subarray(0,16);
 b[6]=(b[6]&15)|128;b[8]=(b[8]&63)|128;
 const s=b.toString('hex');return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-');
}
function keys(team,user){return Object.freeze({workspaceId:id('workspace',team),principalId:id('principal',team,user)});}
// Configured identity is an expectation only, never a verified capability.
export const expectedSlackIdentity=(team,user)=>teamId(team)&&userId(user)?keys(team,user):null;
// Call only inside a trusted Bolt Socket Mode listener, not for arbitrary HTTP
// request objects. auth.test and channel metadata must come from the existing
// configured bot client. The checks bind the SDK actor to that installation.
// Fixed diagnostic categories are intended for owner-controlled server logs,
// never the command response. No provider fields or identity values are returned.
function commandIdentityFailure(command,context,auth,channel,env){
 if(!exactTeam(auth))return 'bot_auth_invalid';
 if(!teamId(command?.team_id)||!userId(command?.user_id)||command.command!=='/analyze')return 'command_invalid';
 if(command.team_id!==auth.team_id||context?.teamId!==auth.team_id)return 'team_context_mismatch';
 if(context.userId!==command.user_id)return 'actor_context_mismatch';
 if(context.botId!==auth.bot_id||context.botUserId!==auth.user_id)return 'bot_context_mismatch';
 if(context.isEnterpriseInstall!==false||!noEnterprise(context.enterpriseId)||!noEnterprise(command.enterprise_id)||
   command.is_enterprise_install===true||command.is_enterprise_install==='true')return 'enterprise_context_denied';
 if(!isOperator(command.user_id,command.channel_id,env))return 'operator_denied';
 if(!isVerifiedPrivateChannel(channel,command.channel_id))return 'channel_metadata_denied';
 return null;
}
export function verifiedSlackCommandIdentity(command,context,auth,channel,env=process.env){
 if(commandIdentityFailure(command,context,auth,channel,env))return null;
 const identity=keys(auth.team_id,command.user_id);
 verifiedSessionIdentities.set(identity,performance.now());
 return identity;
}

// A short-lived, one-use in-process capability; cloned/request identities
// cannot issue a browser challenge. The originating adapter must call the
// verifier only with trusted SDK events and freshly fetched provider facts.
export function consumeVerifiedSessionIdentity(identity){
 if(!identity||typeof identity!=='object')return false;
 const at=verifiedSessionIdentities.get(identity);
 verifiedSessionIdentities.delete(identity);
 return typeof at==='number'&&performance.now()-at<=60000;
}

// Provision only the explicitly selected workspace owner. Fresh responses from
// auth.test, users.info, conversations.info and conversations.members are
// required, not input from a slash command or public signup.
export function verifiedSlackBootstrapIdentity({auth,user,channel,members},owner,env=process.env){
 if(!exactTeam(auth)||!userId(owner)||!isOperator(owner,env.SLACK_PRIVATE_CHANNEL_ID,env)||
   user?.ok!==true||user.user?.id!==owner||user.user?.team_id!==auth.team_id||
   (user.user?.is_owner!==true&&user.user?.is_primary_owner!==true)||
   user.user?.deleted!==false||user.user?.is_bot!==false||user.user?.is_restricted!==false||user.user?.is_ultra_restricted!==false||
   !isVerifiedPrivateChannel(channel,env.SLACK_PRIVATE_CHANNEL_ID)||members?.ok!==true||
   !Array.isArray(members.members)||members.members.length>200||!members.members.includes(owner))return null;
 const identity=keys(auth.team_id,owner);verifiedBootstrapIdentities.add(identity);return identity;
}
const sql=(client,text,values=[])=>client.query({text,values,query_timeout:3000});
// Explicit admin CLI only. No automatic provisioning in request handlers.
// Never reactivate a revoked/suspended workspace, or add another owner to an
// already-provisioned workspace. Transaction/advisory lock handles concurrency.
export async function provisionVerifiedOwner(pool,identity){
 if(!identity||!verifiedBootstrapIdentities.has(identity))throw Error('Verified owner identity required');
 const {workspaceId,principalId}=identity;
 const c=await pool.connect();let commit=false;
 try{
  await sql(c,'BEGIN');
  await sql(c,"SET LOCAL statement_timeout='3s'");await sql(c,"SET LOCAL lock_timeout='2s'");
  const check=await sql(c,"SELECT current_user=session_user AND (rolsuper OR rolbypassrls) AS permitted FROM pg_roles WHERE rolname=current_user");
  if(check.rows.length!==1||check.rows[0].permitted!==true)throw Error('Dedicated provisioning administrator required');
  await sql(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-bootstrap-v1:' || $1))",[workspaceId]);
  const insert=await sql(c,"INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active') ON CONFLICT(id) DO NOTHING RETURNING id",[workspaceId]);
  let status='created';
  if(insert.rowCount===1){
   await sql(c,"INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$2,'owner','active')",[workspaceId,principalId]);
  }else{
   const existing=await sql(c,"SELECT 1 FROM agent_tenant.workspaces w JOIN agent_tenant.memberships m ON m.workspace_id=w.id WHERE w.id=$1 AND m.principal_id=$2 AND w.state='active' AND m.state='active' AND m.role='owner'",[workspaceId,principalId]);
   status=existing.rowCount===1?'already_provisioned':'conflict';
  }
  await sql(c,'COMMIT');commit=true;return {status};
 }finally{if(!commit)try{await sql(c,'ROLLBACK');}catch{}c.release(commit?undefined:true);}
}

// Optional tenant-specific pool; the legacy pool can never be substituted.
// Invalid/missing config disables only this feature, not the existing agent.
export function createOptionalTenantRuntime(env=process.env){
 if(env.TENANT_ACCESS_ENABLED!=='true'||!env.TENANT_DATABASE_URI||env.TENANT_DATABASE_URI===env.DATABASE_URI)return null;
 try{
  const config=databaseConfig({DATABASE_URI:env.TENANT_DATABASE_URI,DB_SSL_ENABLED:env.DB_SSL_ENABLED});
  const transport=env.TENANT_DATABASE_TRANSPORT??'tcp';
  if(transport==='neon_https'){
   // Only the official HTTPS endpoint derived from a validated Neon host is
   // allowed. No generic HTTP proxy, URL override, or admin/legacy URI fallback.
   const u=new URL(config.connectionString);
   if(!neonHost(u.hostname)||
      u.username!=='slack_agent_tenant_reader'||!u.password||(u.port&&u.port!=='5432')||
      !/^\/[a-zA-Z0-9_]+$/.test(u.pathname))return null;
   // Pin the official database endpoint (the same HTTPS transport tested
   // during provisioning). Reject arbitrary destinations and redirects.
   neonConfig.fetchEndpoint=host=>{if(!neonHost(host))throw Error('Invalid Neon endpoint');return 'https://'+host+'/sql';};
   const sql=neon(config.connectionString,{fetchOptions:{redirect:'error'}});
   const store=createTenantHttpAccessStore(sql);
   return {store,probe:()=>store.probe(),close:async()=>{}};
  }
  if(transport!=='tcp')return null;
  const pool=new pg.Pool({...config,max:2,connectionTimeoutMillis:3000,idleTimeoutMillis:10000});
  pool.on('error',()=>{});
  return {store:createTenantAccessStore(pool),close:()=>pool.end()};
 }catch{return null;}
}

// This read-only command cannot provision, execute workflows or expose IDs.
export async function tenantAccessStatus(agent,{command,context},env=process.env,onDiagnostic){
 // Never emit a diagnostic for a non-operator; the public result stays generic.
 if(!isOperator(command?.user_id,command?.channel_id,env))return {status:'unavailable'};
 const report=(status,code,role)=>{
  try{if(typeof onDiagnostic==='function')onDiagnostic(code);}catch{/* diagnostic must not affect access */}
  return role?{status,role}:{status};
 };
 if(!agent?.tenantRuntime)return report('unavailable','runtime_unconfigured');
 if(!agent.ready||agent.stopping)return report('unavailable','agent_not_ready');
 if(agent.privateChannelVerified!==true)return report('unavailable','boot_channel_unverified');
 if(agent.tenantAccessInFlight||Date.now()-(agent.tenantAccessLastAt??0)<30000)return {status:'cooldown'};
 agent.tenantAccessInFlight=true;agent.tenantAccessLastAt=Date.now();
 let stage='provider';
 try{
  const [auth,channel]=await Promise.all([agent.webClient.auth.test(),agent.webClient.conversations.info({channel:command.channel_id})]);
  const failure=commandIdentityFailure(command,context,auth,channel,env);
  if(failure)return report('denied',failure);
  if(agent.stopping||!agent.ready)return report('denied','agent_not_ready');
  const identity=keys(auth.team_id,command.user_id);
  stage='reader';
  const result=await agent.tenantRuntime.store.resolve(identity.principalId,identity.workspaceId,'workspace.read');
  if(agent.stopping||!agent.ready)return report('unavailable','agent_not_ready');
  return result.allowed===true&&['owner','admin','operator','viewer'].includes(result.role)
   ?report('authorized','authorized',result.role):report('denied','membership_denied');
 }catch(error){
  if(stage==='provider')return report('unavailable','provider_unavailable');
  // Map only exact internal error messages or a fixed allowlist of SQL/network
  // codes. Never log arbitrary messages, provider bodies, credentials or IDs.
  if(error?.message==='Tenant runtime privilege check failed')return report('unavailable','reader_privilege_rejected');
  if(['28P01','28000'].includes(error?.code))return report('unavailable','reader_auth_failed');
  if(error?.code==='42501')return report('unavailable','reader_permission_failed');
  if(error?.code==='3D000')return report('unavailable','reader_database_missing');
  if(['ECONNREFUSED','ECONNRESET','ENOTFOUND','EAI_AGAIN','ETIMEDOUT','ENETUNREACH','EHOSTUNREACH','08001','08006'].includes(error?.code)||
     /timeout|timed out/i.test(typeof error?.message==='string'?error.message:''))return report('unavailable','reader_network_timeout');
  return report('unavailable','reader_unavailable');
 }finally{agent.tenantAccessInFlight=false;}
}
