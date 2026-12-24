// Dark installation quarantine: no network, credential return, or routing.
// Only trusted adapter-issued single-use capabilities may reach this store.
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {consumeTenantInstallationProof,consumeTenantInstallationClaim,verifiedTenantGrantFacts} from './tenant-oauth-consent.js';
const prefix='agent_tenant.',attempt=prefix+'installation_consent_attempts',vault=prefix+'installation_credentials',rev=prefix+'installation_revocations';
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const keyId=x=>typeof x==='string'&&/^[a-z0-9-]{1,32}$/.test(x);
const token=x=>typeof x==='string'&&x.length>=24&&x.length<=512&&/^xoxb-[A-Za-z0-9-]+$/.test(x);
const scope='team:read';
const cols=['workspace_id','installation_id','owner_id','owner_generation','workspace_generation','team_id','app_id','key_id','bot_scope','bot_user_id','bot_id'];
const binding=['workspaceId','installationId','principalId','ownerGeneration','workspaceGeneration','teamId','appId','keyId','scope','botUserId','botId'];
const aad=m=>Buffer.from(JSON.stringify(['slack-agent:tenant-installation-vault:v1',...binding.map(k=>m[k])]));
const validMeta=m=>m&&['teamId','appId','botUserId','botId'].every(k=>typeof m[k]==='string')&&['workspaceId','installationId','principalId','ownerGeneration','workspaceGeneration'].every(k=>uuid(m[k]))&&
 /^T[A-Z0-9]{1,79}$/.test(m.teamId)&&/^A[A-Z0-9]{1,79}$/.test(m.appId)&&keyId(m.keyId)&&m.scope===scope&&
 /^U[A-Z0-9]{1,79}$/.test(m.botUserId)&&/^B[A-Z0-9]{1,79}$/.test(m.botId);
const validKey=k=>Buffer.isBuffer(k)&&k.length===32;
export function sealTenantCredential(k,m,value){
 if(!validKey(k)||!validMeta(m)||!token(value))throw Error('Installation unavailable');
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',k,iv);cipher.setAAD(aad(m));
 return Buffer.concat([iv,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()]);
}
// Never return the decrypted token. Plaintext buffer cleared even on failure.
export function verifyTenantCredential(k,m,encrypted){
 if(!validKey(k)||!validMeta(m)||!Buffer.isBuffer(encrypted)||encrypted.length<52||encrypted.length>540)return false;
 let first,last,clear;
 try{
  const d=createDecipheriv('aes-256-gcm',k,encrypted.subarray(0,12));d.setAAD(aad(m));d.setAuthTag(encrypted.subarray(-16));
  first=d.update(encrypted.subarray(12,-16));last=d.final();clear=Buffer.concat([first,last]);
  return token(clear.toString('utf8'));
 }catch{return false;}finally{first?.fill(0);last?.fill(0);clear?.fill(0);}
}
const ownerFor=t=>` ${t}.workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND ${t}.owner_id::text=current_setting('slack_agent.tenant_principal',true)
 AND EXISTS(SELECT 1 FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=${t}.workspace_id AND m.principal_id=${t}.owner_id AND m.role='owner' AND m.state='active' AND w.state='active'
 AND m.auth_generation=${t}.owner_generation AND w.auth_generation=${t}.workspace_generation)`;
const match=(l,r)=>cols.slice(0,9).map(k=>`${l}.${k}=${r}.${k}`).join(' AND ');
export async function initTenantInstallationVault(c){
 await c.query(`CREATE TABLE IF NOT EXISTS ${vault} (
 workspace_id UUID NOT NULL,installation_id UUID NOT NULL,owner_id UUID NOT NULL,owner_generation UUID NOT NULL,workspace_generation UUID NOT NULL,
 team_id TEXT NOT NULL CHECK(team_id~'^T[A-Z0-9]{1,79}$'),app_id TEXT NOT NULL CHECK(app_id~'^A[A-Z0-9]{1,79}$'),
 key_id TEXT NOT NULL CHECK(key_id~'^[a-z0-9-]{1,32}$'),bot_scope TEXT NOT NULL CHECK(bot_scope='team:read'),
 bot_user_id TEXT NOT NULL CHECK(bot_user_id~'^U[A-Z0-9]{1,79}$'),bot_id TEXT NOT NULL CHECK(bot_id~'^B[A-Z0-9]{1,79}$'),
 envelope BYTEA NOT NULL CHECK(octet_length(envelope) BETWEEN 52 AND 540),created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(workspace_id,installation_id),UNIQUE(team_id,app_id),UNIQUE(workspace_id,app_id),
 FOREIGN KEY(workspace_id,installation_id) REFERENCES ${attempt}(workspace_id,installation_id) ON DELETE RESTRICT)`);
 await c.query(`CREATE TABLE IF NOT EXISTS ${rev} (
 workspace_id UUID NOT NULL,installation_id UUID NOT NULL,owner_id UUID NOT NULL,owner_generation UUID NOT NULL,workspace_generation UUID NOT NULL,
 revoked_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(workspace_id,installation_id),
 FOREIGN KEY(workspace_id,installation_id) REFERENCES ${vault}(workspace_id,installation_id) ON DELETE RESTRICT)`);
 for(const [name,table,insert] of [
 ['installation_credentials',vault,`EXISTS(SELECT 1 FROM ${attempt} a WHERE ${match('a','installation_credentials')} AND a.stage='claimed' AND a.expires_at>clock_timestamp())`],
 ['installation_revocations',rev,`EXISTS(SELECT 1 FROM ${attempt} a
 WHERE a.workspace_id=installation_revocations.workspace_id AND a.installation_id=installation_revocations.installation_id
 AND a.owner_id=installation_revocations.owner_id AND a.owner_generation=installation_revocations.owner_generation
 AND a.workspace_generation=installation_revocations.workspace_generation AND a.stage='complete')`]]){
  await c.query('REVOKE ALL ON '+table+' FROM PUBLIC');
  await c.query('ALTER TABLE '+table+' ENABLE ROW LEVEL SECURITY');await c.query('ALTER TABLE '+table+' FORCE ROW LEVEL SECURITY');
  for(const [suffix,def] of [['read','FOR SELECT USING(true)'],['read_fence',`AS RESTRICTIVE FOR SELECT USING((${ownerFor(name)})${name==='installation_credentials'?` AND NOT EXISTS(SELECT 1 FROM ${rev} r WHERE r.workspace_id=installation_credentials.workspace_id AND r.installation_id=installation_credentials.installation_id)`:''})`],
   ['insert','FOR INSERT WITH CHECK(true)'],['insert_fence',`AS RESTRICTIVE FOR INSERT WITH CHECK((${ownerFor(name)}) AND (${insert}))`],
   ['no_update','AS RESTRICTIVE FOR UPDATE USING(false) WITH CHECK(false)'],['no_delete','AS RESTRICTIVE FOR DELETE USING(false)']]){
   await c.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='${name}' AND policyname='vault_${suffix}') THEN
   CREATE POLICY vault_${suffix} ON ${table} ${def}; END IF; END $$`);
  }
 }
 // A database-side commit fence catches a partial insertion even if a
 // privileged writer bypasses application flow. It is deferred to commit.
 await c.query(`CREATE OR REPLACE FUNCTION agent_tenant.guard_vault_completion() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM agent_tenant.installation_consent_attempts a WHERE ${match('a','NEW')} AND a.stage='complete') THEN
 RAISE EXCEPTION 'vault requires completed consent'; END IF; RETURN NULL; END $$`);
 await c.query('REVOKE ALL ON FUNCTION agent_tenant.guard_vault_completion() FROM PUBLIC');
 await c.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='${vault}'::regclass AND tgname='vault_complete_v1' AND NOT tgisinternal) THEN
 CREATE CONSTRAINT TRIGGER vault_complete_v1 AFTER INSERT ON ${vault} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION agent_tenant.guard_vault_completion(); END IF; END $$`);
}
const tables=['workspaces','memberships','installation_consent_attempts','installation_credentials','installation_revocations'];
const safeBase=`current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
 AND NOT EXISTS(SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
 AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN('agent_tenant','public') AND n.nspowner=r.oid)
 AND has_schema_privilege(current_user,'agent_tenant','USAGE') AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE')
 AND NOT has_schema_privilege(current_user,'public','CREATE') AND NOT has_database_privilege(current_user,current_database(),'CREATE')`;
export async function assertTenantVaultRuntime(c,writer){
 const r=await q(c,`SELECT (${safeBase}
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','agent_tenant') AND c.relkind IN('r','p','v','m','f')
 AND (n.nspname='public' OR NOT(c.relname=ANY($1::text[]))) AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='agent_tenant' AND c.relname=ANY($1::text[])
 AND (c.relowner=r.oid OR NOT row_security_active(c.oid) OR has_table_privilege(current_user,c.oid,'DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'REFERENCES')
 OR EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND (
 has_column_privilege(current_user,c.oid,a.attnum,'SELECT') IS DISTINCT FROM (NOT($2 AND c.relname='installation_credentials' AND a.attname='envelope'))
 OR has_column_privilege(current_user,c.oid,a.attnum,'INSERT') IS DISTINCT FROM ($2 AND c.relname IN('installation_credentials','installation_revocations') AND a.attname NOT IN('created_at','revoked_at'))
 OR has_column_privilege(current_user,c.oid,a.attnum,'UPDATE') IS DISTINCT FROM ($2 AND c.relname='installation_consent_attempts' AND a.attname='stage')))))
 ) AS safe FROM pg_roles r WHERE r.rolname=current_user`,[tables,writer]);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant vault runtime privilege check failed');
}
const metaFrom=(p,g,installationId,botUserId,botId)=>({...p,installationId,ownerGeneration:g.owner_generation,workspaceGeneration:g.workspace_generation,scope,botUserId,botId});
const fromRow=r=>Object.fromEntries(binding.map((k,i)=>[k,r[cols[i]]]));
const same=(p,claim)=>['workspaceId','principalId','teamId','ownerSlackId','appId','keyId'].every(k=>p[k]===claim[k]);
const refused=()=>({status:'denied'});
export function createTenantInstallationVault({writerPool,verifierPool,key,keyId:configuredKeyId}){
 if(!validKey(key)||!keyId(configuredKeyId)||!writerPool||!verifierPool||writerPool===verifierPool)throw Error('Installation unavailable');
 const secret=Buffer.from(key);
 async function tx(proof,write,work){
  const p=consumeTenantInstallationProof(proof);
  if(!p||p.keyId!==configuredKeyId)return refused();
  let c,committed=false;
  try{
   c=await (write?writerPool:verifierPool).connect();
   await q(c,write?'BEGIN ISOLATION LEVEL READ COMMITTED':'BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY');
   await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await assertTenantVaultRuntime(c,write);
   await q(c,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[p.workspaceId,p.principalId]);
   await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-installation-v1:' || $1))",[p.workspaceId]);
   const g=(await q(c,`SELECT m.auth_generation AS owner_generation,w.auth_generation AS workspace_generation FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
   WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.role='owner' AND m.state='active' AND w.state='active'`,[p.workspaceId,p.principalId])).rows[0];
   if(!g)return refused();
   const result=await work(c,p,g);await q(c,'COMMIT');committed=true;return result;
  }catch{return refused();}finally{if(c){if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}}
 }
 const select=(c,p,g,id,withEnvelope)=>q(c,`SELECT ${cols.map(k=>'v.'+k).join(',')}${withEnvelope?',v.envelope':''} FROM ${vault} v JOIN ${attempt} a USING(workspace_id,installation_id)
 WHERE v.workspace_id=$1 AND v.installation_id=$2 AND v.owner_id=$3 AND v.owner_generation=$4 AND v.workspace_generation=$5 AND v.team_id=$6 AND v.app_id=$7 AND v.key_id=$8
 AND a.stage='complete' AND NOT EXISTS(SELECT 1 FROM ${rev} r WHERE r.workspace_id=v.workspace_id AND r.installation_id=v.installation_id)`,
 [p.workspaceId,id,p.principalId,g.owner_generation,g.workspace_generation,p.teamId,p.appId,p.keyId]);
 return {
  async complete(proof,cap,grant,auth){
   const claim=consumeTenantInstallationClaim(cap);
   if(!claim||!verifiedTenantGrantFacts(grant,auth,claim))return refused();
   return tx(proof,true,async(c,p,g)=>{
    if(!same(p,claim)||claim.ownerGeneration!==g.owner_generation||claim.workspaceGeneration!==g.workspace_generation)return refused();
    const m=metaFrom(p,g,claim.installationId,grant.bot_user_id,auth.bot_id),encrypted=sealTenantCredential(secret,m,grant.access_token);
    const values=binding.map(k=>m[k]);
    await q(c,`INSERT INTO ${vault}(${cols.join(',')},envelope) VALUES(${values.map((_,i)=>'$'+(i+1)).join(',')},$12)`,[...values,encrypted]);
    const r=await q(c,`UPDATE ${attempt} SET stage='complete' WHERE workspace_id=$1 AND installation_id=$2 AND stage='claimed' AND expires_at>clock_timestamp()`,values.slice(0,2));
    if(r.rowCount!==1)throw Error('Installation unavailable');
    return {status:'quarantined'};
   });
  },
  verify:(proof,id)=>!uuid(id)?Promise.resolve(refused()):tx(proof,false,async(c,p,g)=>{
   const r=(await select(c,p,g,id,true)).rows[0];
   return r&&verifyTenantCredential(secret,fromRow(r),r.envelope)?{status:'verified_quarantine'}:refused();
  }),
  revoke:(proof,id,confirm)=>!uuid(id)||confirm!==true?Promise.resolve(refused()):tx(proof,true,async(c,p,g)=>{
   if(!(await select(c,p,g,id,false)).rowCount)return refused();
   await q(c,`INSERT INTO ${rev}(workspace_id,installation_id,owner_id,owner_generation,workspace_generation) VALUES($1,$2,$3,$4,$5)`,[p.workspaceId,id,p.principalId,g.owner_generation,g.workspace_generation]);
   return {status:'locally_revoked'};
  })
 };
}
