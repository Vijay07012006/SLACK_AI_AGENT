// Dormant provider registry: validated metadata and signed status evidence,
// not a token vault, provider authorization or runtime routing mechanism.
import {verifiedSlackCommandIdentity,consumeVerifiedSessionIdentity} from './slack-tenant-identity.js';
import {validReleaseSignature,parseReleaseDelivery} from './github-release-events.js';
import {rawValid} from './dashboard-sessions.js';
const proofBrands=new WeakMap();
const id=x=>typeof x==='string'&&x.length===36&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
const validSlackApp=x=>typeof x==='string'&&/^A[A-Z0-9]{1,79}$/.test(x);
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const brand=value=>{const proof=Object.freeze(value);proofBrands.set(proof,performance.now());return proof;};
function take(proof){
 if(!proof||typeof proof!=='object')return null;
 const at=proofBrands.get(proof);proofBrands.delete(proof);
 return typeof at==='number'&&performance.now()-at<=60000?proof:null;
}
// SDK command, exact configured app, freshly fetched bot/channel responses
// only. Do not call this verifier with arbitrary HTTP JSON. No OAuth grant
// or token is accepted, and this metadata cannot activate any installation.
export function verifiedSlackBindingProof(command,context,auth,channel,env=process.env){
 if(!validSlackApp(env.SLACK_APP_ID)||command?.api_app_id!==env.SLACK_APP_ID)return null;
 const identity=verifiedSlackCommandIdentity(command,context,auth,channel,env);
 if(!identity||!consumeVerifiedSessionIdentity(identity))return null;
 return brand({identity,provider:'slack',accountId:command.team_id,resourceId:command.api_app_id,proofKind:'sdk_team'});
}
// Only the existing fixed repository's signed completed workflow evidence
// is recognized. A trusted future adapter must supply the intended server
// config secret; signed repository evidence is NOT proof of owner consent.
export function verifiedGithubBindingProof(identity,raw,secret,signature,event,deliveryId){
 if(!rawValid(secret)||!validReleaseSignature(raw,secret,signature))return null;
 const parsed=parseReleaseDelivery(raw,event,deliveryId);
 if(parsed.status!=='accepted'||!consumeVerifiedSessionIdentity(identity))return null;
 const payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));
 return brand({identity,provider:'github',accountId:String(payload.repository.id),resourceId:String(payload.workflow_run.workflow_id),proofKind:'signed_completion',record:Object.freeze({...parsed.record})});
}

const active=`workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND EXISTS (SELECT 1 FROM agent_tenant.workspaces w WHERE w.id::text=current_setting('slack_agent.tenant_workspace',true) AND w.state='active')
 AND EXISTS (SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active')`;
const owner=column=>`(${active}) AND ${column}::text=current_setting('slack_agent.tenant_principal',true)
 AND EXISTS (SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active' AND m.role='owner')`;
const read=`(${active}) AND EXISTS (SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active' AND m.role IN ('owner','admin'))`;
const tables=['provider_bindings','provider_binding_revocations','provider_release_evidence'];

export async function initTenantProviderEvidence(c){
 await c.query(`CREATE TABLE IF NOT EXISTS agent_tenant.provider_bindings (
  workspace_id UUID NOT NULL,binding_id UUID NOT NULL,slot SMALLINT NOT NULL CHECK(slot BETWEEN 1 AND 8),
  provider TEXT NOT NULL CHECK(provider IN ('slack','github')),account_id TEXT NOT NULL,resource_id TEXT NOT NULL,
  proof_kind TEXT NOT NULL,registered_by UUID NOT NULL,registered_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  CHECK((provider='slack' AND account_id ~ '^T[A-Z0-9]{1,79}$' AND resource_id ~ '^A[A-Z0-9]{1,79}$' AND proof_kind='sdk_team')
    OR (provider='github' AND account_id ~ '^[1-9][0-9]{0,15}$' AND resource_id ~ '^[1-9][0-9]{0,15}$' AND proof_kind='signed_completion')),
  PRIMARY KEY(workspace_id,binding_id),UNIQUE(workspace_id,slot),UNIQUE(provider,account_id),
  UNIQUE(workspace_id,binding_id,provider,account_id,resource_id),
  FOREIGN KEY(workspace_id,registered_by) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
 )`);
 await c.query(`CREATE TABLE IF NOT EXISTS agent_tenant.provider_binding_revocations (
  workspace_id UUID NOT NULL,binding_id UUID NOT NULL,revoked_by UUID NOT NULL,revoked_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,binding_id),
  FOREIGN KEY(workspace_id,binding_id) REFERENCES agent_tenant.provider_bindings(workspace_id,binding_id) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,revoked_by) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
 )`);
 await c.query(`CREATE TABLE IF NOT EXISTS agent_tenant.provider_release_evidence (
  workspace_id UUID NOT NULL,binding_id UUID NOT NULL,slot SMALLINT NOT NULL CHECK(slot BETWEEN 1 AND 100),
  provider TEXT NOT NULL DEFAULT 'github' CHECK(provider='github'),account_id TEXT NOT NULL,resource_id TEXT NOT NULL,
  delivery_id UUID NOT NULL,run_id BIGINT NOT NULL CHECK(run_id BETWEEN 1 AND 9007199254740991),
  attempt SMALLINT NOT NULL CHECK(attempt BETWEEN 1 AND 1000),head_sha TEXT NOT NULL CHECK(head_sha ~ '^[a-f0-9]{40}$'),
  conclusion TEXT NOT NULL CHECK(conclusion IN ('success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure')),
  updated_at TIMESTAMPTZ NOT NULL,recorded_by UUID NOT NULL,received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,binding_id,run_id,attempt),UNIQUE(workspace_id,binding_id,delivery_id),UNIQUE(workspace_id,binding_id,slot),
  FOREIGN KEY(workspace_id,binding_id,provider,account_id,resource_id) REFERENCES agent_tenant.provider_bindings(workspace_id,binding_id,provider,account_id,resource_id) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,recorded_by) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
 )`);
 const insertPolicy={
  provider_bindings:owner('registered_by'),
  provider_binding_revocations:owner('revoked_by'),
  provider_release_evidence:`(${owner('recorded_by')}) AND updated_at BETWEEN clock_timestamp()-INTERVAL '24 hours' AND clock_timestamp()+INTERVAL '5 minutes'
   AND NOT EXISTS (SELECT 1 FROM agent_tenant.provider_binding_revocations r WHERE r.workspace_id=provider_release_evidence.workspace_id AND r.binding_id=provider_release_evidence.binding_id)`
 };
 for(const table of tables){
  await c.query('REVOKE ALL ON agent_tenant.'+table+' FROM PUBLIC');
  await c.query('ALTER TABLE agent_tenant.'+table+' ENABLE ROW LEVEL SECURITY');
  await c.query('ALTER TABLE agent_tenant.'+table+' FORCE ROW LEVEL SECURITY');
  for(const [suffix,definition] of [
   ['read','FOR SELECT USING(true)'],['read_fence',`AS RESTRICTIVE FOR SELECT USING(${read})`],
   ['insert','FOR INSERT WITH CHECK(true)'],['insert_fence',`AS RESTRICTIVE FOR INSERT WITH CHECK(${insertPolicy[table]})`],
   ['no_update','AS RESTRICTIVE FOR UPDATE USING(false) WITH CHECK(false)'],['no_delete','AS RESTRICTIVE FOR DELETE USING(false)']
  ])await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='${table}' AND policyname='tenant_provider_${suffix}') THEN
    CREATE POLICY tenant_provider_${suffix} ON agent_tenant.${table} ${definition};
   END IF; END $$`);
 }
}

export async function assertTenantProviderRuntime(c,{readOnly=false}={}){
 const r=await q(c,`SELECT (
 current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
 AND NOT EXISTS (SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
 AND NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
 AND NOT EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('agent_tenant','public') AND n.nspowner=r.oid)
 AND has_schema_privilege(current_user,'agent_tenant','USAGE') AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE')
 AND NOT has_schema_privilege(current_user,'public','CREATE') AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('agent_tenant','public')
 AND c.relkind IN ('r','p','v','m','f') AND (n.nspname='public' OR c.relname NOT IN ('workspaces','memberships','provider_bindings','provider_binding_revocations','provider_release_evidence'))
 AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='agent_tenant'
 AND c.relname IN ('workspaces','memberships','provider_bindings','provider_binding_revocations','provider_release_evidence') AND c.relowner=r.oid)
 AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['agent_tenant.workspaces','agent_tenant.memberships']) t(name)
 WHERE NOT has_table_privilege(current_user,t.name,'SELECT') OR NOT row_security_active(t.name)
 OR has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'INSERT,UPDATE,REFERENCES'))
 AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['agent_tenant.provider_bindings','agent_tenant.provider_binding_revocations','agent_tenant.provider_release_evidence']) t(name)
 WHERE NOT row_security_active(t.name) OR NOT has_table_privilege(current_user,t.name,'SELECT')
 OR ${readOnly?"has_table_privilege(current_user,t.name,'INSERT') OR has_any_column_privilege(current_user,t.name,'INSERT')":"NOT has_table_privilege(current_user,t.name,'INSERT')"}
 OR has_table_privilege(current_user,t.name,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'UPDATE,REFERENCES'))
 ) AS safe FROM pg_roles r WHERE rolname=current_user`);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant provider runtime privilege check failed');
}
const denied=()=>({status:'denied'}),conflict=()=>({status:'conflict'});
export function createTenantProviderStore(pool,{readOnly=false}={}){
 async function tx(identity,write,work){
  if((write&&readOnly)||!identity||!id(identity.workspaceId)||!id(identity.principalId))return denied();
  const w=identity.workspaceId,p=identity.principalId,c=await pool.connect();let committed=false;
  try{
   await q(c,write?'BEGIN':'BEGIN READ ONLY');await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await assertTenantProviderRuntime(c,{readOnly});
   await q(c,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[w,p]);
   if(write)await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-provider-v1:' || $1))",[w]);
   const r=await q(c,`SELECT m.role FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.state='active' AND w.state='active'`,[w,p]);
   const role=r.rows.length===1?r.rows[0].role:null;
   const result=(write?role==='owner':['owner','admin'].includes(role))?await work(c,w,p):denied();
   await q(c,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 const record=async(c,w,p,bindingId,proof)=>{
  const x=proof.record;
  const binding=await q(c,`SELECT 1 FROM agent_tenant.provider_bindings b WHERE b.workspace_id=$1 AND b.binding_id=$2
   AND b.provider='github' AND b.account_id=$3 AND b.resource_id=$4
   AND NOT EXISTS(SELECT 1 FROM agent_tenant.provider_binding_revocations r WHERE r.workspace_id=b.workspace_id AND r.binding_id=b.binding_id)`,[w,bindingId,proof.accountId,proof.resourceId]);
  if(binding.rowCount!==1)return conflict();
  const fresh=await q(c,"SELECT $1::timestamptz BETWEEN clock_timestamp()-INTERVAL '24 hours' AND clock_timestamp()+INTERVAL '5 minutes' AS fresh",[x.updatedAt]);
  if(fresh.rows[0]?.fresh!==true)return conflict();
  const prior=await q(c,`SELECT run_id,attempt,head_sha,conclusion FROM agent_tenant.provider_release_evidence WHERE workspace_id=$1 AND binding_id=$2
   AND (delivery_id=$3 OR (run_id=$4 AND attempt=$5))`,[w,bindingId,x.deliveryId,x.runId,x.attempt]);
  if(prior.rows.length)return prior.rows.length===1&&Number(prior.rows[0].run_id)===x.runId&&prior.rows[0].attempt===x.attempt&&prior.rows[0].head_sha===x.sha&&prior.rows[0].conclusion===x.conclusion?{status:'duplicate'}:conflict();
  const r=await q(c,`INSERT INTO agent_tenant.provider_release_evidence(workspace_id,binding_id,slot,account_id,resource_id,delivery_id,run_id,attempt,head_sha,conclusion,updated_at,recorded_by)
   SELECT $1,$2,s,$3,$4,$5,$6,$7,$8,$9,$10,$11 FROM generate_series(1,100) s WHERE NOT EXISTS(SELECT 1 FROM agent_tenant.provider_release_evidence WHERE workspace_id=$1 AND binding_id=$2 AND slot=s)
   ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING run_id`,[w,bindingId,proof.accountId,proof.resourceId,x.deliveryId,x.runId,x.attempt,x.sha,x.conclusion,x.updatedAt,p]);
  return r.rowCount===1?{status:'stored'}:conflict();
 };
 return {
  list:identity=>tx(identity,false,async(c,w)=>{
   const bindings=(await q(c,`SELECT b.binding_id,b.provider,b.account_id,b.resource_id,b.proof_kind,CASE WHEN r.binding_id IS NULL THEN 'quarantined' ELSE 'revoked' END AS state
    FROM agent_tenant.provider_bindings b LEFT JOIN agent_tenant.provider_binding_revocations r USING(workspace_id,binding_id) WHERE b.workspace_id=$1 ORDER BY b.slot LIMIT 8`,[w])).rows;
   const evidence=(await q(c,`SELECT binding_id,run_id,attempt,head_sha,conclusion,updated_at FROM agent_tenant.provider_release_evidence WHERE workspace_id=$1 ORDER BY updated_at DESC LIMIT 20`,[w])).rows;
   return {status:'ok',bindings,evidence};
  }),
  async stage(proof,bindingId){
   if(!id(bindingId))return {status:'invalid'};
   const verified=take(proof);if(!verified)return denied();
   return tx(verified.identity,true,async(c,w,p)=>{
    const r=await q(c,`INSERT INTO agent_tenant.provider_bindings(workspace_id,binding_id,slot,provider,account_id,resource_id,proof_kind,registered_by)
     SELECT $1,$2,s,$3,$4,$5,$6,$7 FROM generate_series(1,8) s WHERE NOT EXISTS(SELECT 1 FROM agent_tenant.provider_bindings WHERE workspace_id=$1 AND slot=s)
     ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING binding_id`,[w,bindingId,verified.provider,verified.accountId,verified.resourceId,verified.proofKind,p]);
    return r.rowCount===1?{status:'quarantined'}:conflict();
   });
  },
  async recordGithub(proof,bindingId){
   if(!id(bindingId))return {status:'invalid'};
   const verified=take(proof);if(!verified||verified.provider!=='github')return denied();
   return tx(verified.identity,true,(c,w,p)=>record(c,w,p,bindingId,verified));
  },
  async revoke(identity,bindingId){
   if(!id(bindingId))return {status:'invalid'};
   return tx(identity,true,async(c,w,p)=>{
    const r=await q(c,`INSERT INTO agent_tenant.provider_binding_revocations(workspace_id,binding_id,revoked_by)
     SELECT workspace_id,binding_id,$3 FROM agent_tenant.provider_bindings WHERE workspace_id=$1 AND binding_id=$2
     ON CONFLICT DO NOTHING RETURNING binding_id`,[w,bindingId,p]);
    return r.rowCount===1?{status:'revoked'}:conflict();
   });
  }
 };
}
