// Dormant tenant execution authorization. This is an immutable intent, not
// a queued job or permission to run. No routes, runtime credentials or worker.
import {validWorkflowDefinition,WORKFLOW_VERSION} from './workflow-engine.js';
const id=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const table='agent_tenant.workflow_execution_intents';
const readonly=['workspaces','memberships','workflow_proposals','workflow_revisions','workflow_approvals'];
const names=[...readonly,'workflow_execution_intents'];
const list=xs=>xs.map(x=>"'"+x+"'").join(',');
const scoped=xs=>list(xs.map(x=>'agent_tenant.'+x));
const requesterRoles=['owner','admin','operator'];
const scope=`workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND EXISTS(SELECT 1 FROM agent_tenant.workspaces w WHERE w.id=workflow_execution_intents.workspace_id AND w.state='active')
 AND EXISTS(SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id=workflow_execution_intents.workspace_id
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active'
 AND m.principal_id IN(workflow_execution_intents.requested_by,workflow_execution_intents.approved_by))`;
// Exact first-party actor generation is stamped by invoker triggers. Existing
// historical proposals/approvals stay NULL and cannot authorize execution.
export async function initTenantExecutionIntents(c){
 for(const [relation,actor] of [['workflow_proposals','requested_by'],['workflow_approvals','approved_by']]){
  await c.query('ALTER TABLE agent_tenant.'+relation+' ADD COLUMN IF NOT EXISTS actor_generation UUID, ADD COLUMN IF NOT EXISTS workspace_generation UUID');
  await c.query(`CREATE OR REPLACE FUNCTION agent_tenant.stamp_${relation}_generation() RETURNS trigger
   LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$ BEGIN
    NEW.actor_generation:=NULL; NEW.workspace_generation:=NULL;
    SELECT m.auth_generation,w.auth_generation INTO NEW.actor_generation,NEW.workspace_generation
    FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=NEW.workspace_id AND m.principal_id=NEW.${actor} AND m.state='active' AND w.state='active';
    RETURN NEW;
   END $$`);
  await c.query(`REVOKE ALL ON FUNCTION agent_tenant.stamp_${relation}_generation() FROM PUBLIC`);
  await c.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='agent_tenant.${relation}'::regclass AND tgname='tenant_execution_generation_v1' AND NOT tgisinternal) THEN
   CREATE TRIGGER tenant_execution_generation_v1 BEFORE INSERT ON agent_tenant.${relation} FOR EACH ROW EXECUTE FUNCTION agent_tenant.stamp_${relation}_generation();
   END IF; END $$`);
 }
 await c.query(`CREATE TABLE IF NOT EXISTS ${table} (
  workspace_id UUID NOT NULL,run_id UUID NOT NULL,template_id UUID NOT NULL,revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 50),
  requested_by UUID NOT NULL,approved_by UUID NOT NULL,requester_generation UUID NOT NULL,approver_generation UUID NOT NULL,workspace_generation UUID NOT NULL,
  confirmed_at TIMESTAMPTZ NOT NULL,scheduled_at TIMESTAMPTZ NOT NULL,expires_at TIMESTAMPTZ NOT NULL,
  step_count SMALLINT NOT NULL CHECK(step_count BETWEEN 1 AND 3),
  attempt_budget SMALLINT NOT NULL CHECK(attempt_budget=step_count*2),
  CHECK(requested_by<>approved_by AND confirmed_at<=scheduled_at AND scheduled_at<expires_at AND expires_at<=confirmed_at+INTERVAL '24 hours 1 second'),
  PRIMARY KEY(workspace_id,run_id),
  FOREIGN KEY(workspace_id,run_id,requested_by) REFERENCES agent_tenant.workflow_proposals(workspace_id,run_id,requested_by) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,run_id) REFERENCES agent_tenant.workflow_approvals(workspace_id,run_id) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,template_id,revision) REFERENCES agent_tenant.workflow_revisions(workspace_id,template_id,revision) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,approved_by) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
 )`);
 await c.query('REVOKE ALL ON '+table+' FROM PUBLIC');
 await c.query('ALTER TABLE '+table+' ENABLE ROW LEVEL SECURITY');
 await c.query('ALTER TABLE '+table+' FORCE ROW LEVEL SECURITY');
 const insert=`(${scope}) AND requested_by::text=current_setting('slack_agent.tenant_principal',true)
  AND confirmed_at<=clock_timestamp() AND expires_at>clock_timestamp()
  AND EXISTS(SELECT 1 FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=workflow_execution_intents.workspace_id AND m.principal_id=workflow_execution_intents.requested_by
    AND m.state='active' AND w.state='active' AND m.role IN('owner','admin','operator')
    AND m.auth_generation=workflow_execution_intents.requester_generation AND w.auth_generation=workflow_execution_intents.workspace_generation)
  AND EXISTS(SELECT 1 FROM agent_tenant.workflow_proposals p JOIN agent_tenant.workflow_approvals a USING(workspace_id,run_id)
    JOIN agent_tenant.workflow_revisions r ON r.workspace_id=p.workspace_id AND r.template_id=p.template_id AND r.revision=p.revision
    WHERE p.workspace_id=workflow_execution_intents.workspace_id AND p.run_id=workflow_execution_intents.run_id
    AND p.template_id=workflow_execution_intents.template_id AND p.revision=workflow_execution_intents.revision
    AND p.requested_by=workflow_execution_intents.requested_by AND a.requested_by=p.requested_by AND a.approved_by=workflow_execution_intents.approved_by
    AND p.actor_generation=workflow_execution_intents.requester_generation AND a.actor_generation=workflow_execution_intents.approver_generation
    AND p.workspace_generation=workflow_execution_intents.workspace_generation AND a.workspace_generation=p.workspace_generation
    AND p.expires_at=workflow_execution_intents.expires_at AND a.approved_at<=workflow_execution_intents.confirmed_at
    AND r.definition_version='readiness.v1' AND cardinality(r.steps)=workflow_execution_intents.step_count)`;
 for(const [suffix,definition] of [
  ['read','FOR SELECT USING(true)'],['read_fence',`AS RESTRICTIVE FOR SELECT USING(${scope})`],
  ['insert','FOR INSERT WITH CHECK(true)'],['insert_fence',`AS RESTRICTIVE FOR INSERT WITH CHECK(${insert})`],
  ['no_update','AS RESTRICTIVE FOR UPDATE USING(false) WITH CHECK(false)'],['no_delete','AS RESTRICTIVE FOR DELETE USING(false)']
 ])await c.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workflow_execution_intents' AND policyname='tenant_execution_${suffix}') THEN
  CREATE POLICY tenant_execution_${suffix} ON ${table} ${definition}; END IF; END $$`);
}
export async function assertTenantExecutionIntentRuntime(c){
 const r=await q(c,`SELECT (
 current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
 AND NOT EXISTS(SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
 AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('agent_tenant','public') AND n.nspowner=r.oid)
 AND has_schema_privilege(current_user,'agent_tenant','USAGE')
 AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE') AND NOT has_schema_privilege(current_user,'public','CREATE')
 AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','agent_tenant') AND c.relkind IN ('r','p','v','m','f')
 AND (n.nspname='public' OR c.relname NOT IN (${list(names)}))
 AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='agent_tenant' AND c.relname IN (${list(names)}) AND c.relowner=r.oid)
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[${scoped(readonly)}]) t(name)
 WHERE NOT row_security_active(t.name) OR NOT has_table_privilege(current_user,t.name,'SELECT')
 OR has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'INSERT,UPDATE,REFERENCES'))
 AND row_security_active('${table}') AND has_table_privilege(current_user,'${table}','SELECT') AND has_table_privilege(current_user,'${table}','INSERT')
 AND NOT has_table_privilege(current_user,'${table}','UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AND NOT has_any_column_privilege(current_user,'${table}','UPDATE,REFERENCES')
 ) AS safe FROM pg_roles r WHERE r.rolname=current_user`);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant execution intent runtime privilege check failed');
}
const setScope=(c,w,p)=>q(c,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[w,p]);
const actor=async(c,w,p)=>{
 await setScope(c,w,p);
 const r=await q(c,`SELECT m.role,m.auth_generation AS actor_generation,w.auth_generation AS workspace_generation
 FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.state='active' AND w.state='active'`,[w,p]);
 return r.rows[0]??null;
};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const canonicalDate=x=>x===null||(typeof x==='string'&&x.length===24&&Number.isFinite(Date.parse(x))&&new Date(x).toISOString()===x);
export const validExecutionIntent=x=>exact(x,['runId','templateId','revision','scheduledAt','confirm'])&&id(x.runId)&&id(x.templateId)&&Number.isInteger(x.revision)&&x.revision>=1&&x.revision<=50&&canonicalDate(x.scheduledAt)&&x.confirm===true;
export function createTenantExecutionIntentStore(pool){
 return {async confirm(identity,input){
  // This adapter accepts only an internally verified identity, never a public
  // request or role claim. No HTTP/Slack route is wired in this release.
  if(!identity||!id(identity.workspaceId)||!id(identity.principalId))return {status:'denied'};
  if(!validExecutionIntent(input))return {status:'invalid'};
  const w=identity.workspaceId,p=identity.principalId,c=await pool.connect();let committed=false;
  try{
   await q(c,'BEGIN ISOLATION LEVEL READ COMMITTED');await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await assertTenantExecutionIntentRuntime(c);
   await setScope(c,w,p);
   await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-workflow-v1:' || $1))",[w]);
   const requester=await actor(c,w,p);
   if(!requester||!requesterRoles.includes(requester.role))return {status:'denied'};
   const source=(await q(c,`SELECT p.template_id,p.revision,p.requested_by,p.actor_generation AS requester_generation,p.workspace_generation,
    p.expires_at,a.approved_by,a.actor_generation AS approver_generation,a.workspace_generation AS approval_workspace_generation,r.steps,r.definition_version
    FROM agent_tenant.workflow_proposals p JOIN agent_tenant.workflow_approvals a USING(workspace_id,run_id)
    JOIN agent_tenant.workflow_revisions r ON r.workspace_id=p.workspace_id AND r.template_id=p.template_id AND r.revision=p.revision
    WHERE p.workspace_id=$1 AND p.run_id=$2 AND p.requested_by=$3 AND p.expires_at>clock_timestamp()`,[w,input.runId,p])).rows[0];
   if(!source||source.template_id!==input.templateId||source.revision!==input.revision||source.approved_by===p||
    !source.requester_generation||!source.approver_generation||!source.workspace_generation||source.requester_generation!==requester.actor_generation||
    source.workspace_generation!==requester.workspace_generation||source.approval_workspace_generation!==source.workspace_generation||
    source.definition_version!==WORKFLOW_VERSION||!validWorkflowDefinition(source.steps))return {status:'denied'};
   // The approver ID comes only from the immutable scoped approval row. Resolve
   // their current role/generation through a separate subject context, then
   // restore requester scope before any write. Never return identity details.
   const approver=await actor(c,w,source.approved_by);
   if(!approver||approver.role!=='owner'||approver.actor_generation!==source.approver_generation||approver.workspace_generation!==source.workspace_generation)return {status:'denied'};
   await setScope(c,w,p);
   // At most one intent per proposal (50 lifetime slots per workspace).
   // The immutable per-intent attempt limit is not a tenant-wide execution
   // quota; durable worker budgets are a separate foundation.
   const inserted=await q(c,`WITH t AS (SELECT clock_timestamp() AS now)
    INSERT INTO ${table}(workspace_id,run_id,template_id,revision,requested_by,approved_by,requester_generation,approver_generation,workspace_generation,confirmed_at,scheduled_at,expires_at,step_count,attempt_budget)
    SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,t.now,COALESCE($10::timestamptz,t.now),prop.expires_at,$11::smallint,($11::smallint*2)::smallint FROM t
    JOIN agent_tenant.workflow_proposals prop ON prop.workspace_id=$1 AND prop.run_id=$2
    WHERE ($10::timestamptz IS NULL OR $10::timestamptz>=t.now) AND COALESCE($10::timestamptz,t.now)<prop.expires_at
    ON CONFLICT DO NOTHING RETURNING run_id`,[w,input.runId,input.templateId,input.revision,p,source.approved_by,source.requester_generation,source.approver_generation,source.workspace_generation,input.scheduledAt,source.steps.length]);
   if(inserted.rowCount!==1)return {status:'conflict'};
   await q(c,'COMMIT');committed=true;return {status:'confirmed',stepCount:source.steps.length,attemptBudget:source.steps.length*2};
  }catch(e){if(e?.code==='40001'||e?.code==='23505'||e?.code==='42501')return {status:'denied'};throw e;}
  finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }};
}
