// Dormant tenant dispatch state. No polling, evaluator, worker credential,
// HTTP routes or external effects. Trusted adapter must supply scoped identity.
import {createHash,randomBytes,timingSafeEqual} from 'node:crypto';
import {validWorkflowDefinition,WORKFLOW_VERSION} from './workflow-engine.js';
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const id=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const raw=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const hash=x=>createHash('sha256').update('slack-agent:tenant-dispatch-lease:v1\0').update(x).digest('hex');
const sameHash=(a,b)=>typeof a==='string'&&/^[a-f0-9]{64}$/.test(a)&&timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
const states=['queued','running','succeeded','failed','cancelled','expired','revoked','uncertain'];
const terminal=s=>states.slice(2).includes(s);
// Pure decision after the scoped transaction has verified actor and intent.
// SQL constraints and the atomic daily budget trigger remain authoritative.
export function tenantClaimDecision(d){
 if(!d)return 'unavailable';
 if(terminal(d.state))return d.state;
 if(d.state==='running')return d.lease_valid?'busy':'uncertain';
 if(d.state!=='queued')return 'uncertain';
 if(!d.due)return 'not_due';
 if(d.step_attempt>=2||d.attempts_used>=d.attempt_budget)return 'budget_exhausted';
 return 'claim';
}
export function tenantReadinessDecision(step,probeReady){
 if(!['database','release_evidence','recorded_diagnostics'].includes(step))return 'uncertain';
 if(probeReady!==true)return 'denied';
 return step==='database'?'passed':'evidence_unavailable';
}
const dispatch='agent_tenant.workflow_dispatch_state',budget='agent_tenant.workflow_dispatch_budget';
const readers=['workspaces','memberships','workflow_execution_intents','workflow_revisions'];
const writers=['workflow_dispatch_state','workflow_dispatch_budget'];
const list=xs=>xs.map(x=>"'"+x+"'").join(',');
const scoped=xs=>list(xs.map(x=>'agent_tenant.'+x));
const participant=`workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND EXISTS(SELECT 1 FROM agent_tenant.workflow_execution_intents i WHERE i.workspace_id=workflow_dispatch_state.workspace_id AND i.run_id=workflow_dispatch_state.run_id)`;
const budgetScope=`workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND EXISTS(SELECT 1 FROM agent_tenant.workspaces w WHERE w.id=workflow_dispatch_budget.workspace_id AND w.state='active')
 AND EXISTS(SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id=workflow_dispatch_budget.workspace_id
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active' AND m.role IN('owner','admin','operator'))`;
export async function initTenantDispatch(c){
 await c.query(`CREATE TABLE IF NOT EXISTS ${dispatch} (
  workspace_id UUID NOT NULL,run_id UUID NOT NULL,
  step_count SMALLINT NOT NULL CHECK(step_count BETWEEN 1 AND 3),
  attempt_budget SMALLINT NOT NULL CHECK(attempt_budget=step_count*2),
  state TEXT NOT NULL CHECK(state IN(${list(states)})),
  step_index SMALLINT NOT NULL DEFAULT 0 CHECK(step_index>=0 AND step_index<=step_count),
  step_attempt SMALLINT NOT NULL DEFAULT 0 CHECK(step_attempt BETWEEN 0 AND 2),
  attempts_used SMALLINT NOT NULL DEFAULT 0 CHECK(attempts_used>=step_index AND attempts_used<=attempt_budget AND attempts_used>=step_attempt),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version BETWEEN 0 AND 32),
  claim_hash CHAR(64) CHECK(claim_hash ~ '^[a-f0-9]{64}$'),lease_until TIMESTAMPTZ,
  next_attempt_at TIMESTAMPTZ NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,run_id),
  FOREIGN KEY(workspace_id,run_id) REFERENCES agent_tenant.workflow_execution_intents(workspace_id,run_id) ON DELETE RESTRICT,
  CHECK((state='running' AND claim_hash IS NOT NULL AND lease_until IS NOT NULL AND step_attempt>0) OR (state<>'running' AND claim_hash IS NULL AND lease_until IS NULL)),
  CHECK((state='succeeded')=(step_index=step_count)),CHECK(updated_at>=created_at)
 )`);
 await c.query(`CREATE TABLE IF NOT EXISTS ${budget} (
  workspace_id UUID PRIMARY KEY REFERENCES agent_tenant.workspaces(id) ON DELETE RESTRICT,
  budget_day DATE NOT NULL,used_attempts SMALLINT NOT NULL CHECK(used_attempts BETWEEN 1 AND 30)
 )`);
 // Database-side monotonic transition protection supplements application checks.
 await c.query(`CREATE OR REPLACE FUNCTION agent_tenant.guard_dispatch_transition() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$ DECLARE charged SMALLINT; expiry TIMESTAMPTZ; BEGIN
 IF OLD.state NOT IN('queued','running') OR NEW.workspace_id<>OLD.workspace_id OR NEW.run_id<>OLD.run_id
 OR NEW.step_count<>OLD.step_count OR NEW.attempt_budget<>OLD.attempt_budget OR NEW.created_at<>OLD.created_at
 OR NEW.version<>OLD.version+1 OR NEW.updated_at<OLD.updated_at THEN RAISE EXCEPTION 'invalid dispatch transition'; END IF;
 IF OLD.state='queued' AND NEW.state='running' THEN
  IF NEW.step_index<>OLD.step_index OR NEW.step_attempt<>OLD.step_attempt+1 OR NEW.attempts_used<>OLD.attempts_used+1 THEN RAISE EXCEPTION 'invalid dispatch claim'; END IF;
  SELECT i.expires_at INTO expiry FROM agent_tenant.workflow_execution_intents i
   WHERE i.workspace_id=NEW.workspace_id AND i.run_id=NEW.run_id;
  IF expiry IS NULL OR OLD.next_attempt_at>clock_timestamp() OR NEW.lease_until IS NULL OR NEW.lease_until<=clock_timestamp()
   OR NEW.lease_until>expiry OR NEW.lease_until>clock_timestamp()+INTERVAL '30 seconds' THEN RAISE EXCEPTION 'invalid dispatch due or lease'; END IF;
  -- This trigger couples every legal claim with a real workspace budget debit,
  -- even if a trusted ordinary writer attempts a direct SQL transition.
  INSERT INTO agent_tenant.workflow_dispatch_budget(workspace_id,budget_day,used_attempts) VALUES(NEW.workspace_id,(clock_timestamp() AT TIME ZONE 'UTC')::date,1)
   ON CONFLICT(workspace_id) DO UPDATE SET budget_day=EXCLUDED.budget_day,used_attempts=CASE WHEN agent_tenant.workflow_dispatch_budget.budget_day=EXCLUDED.budget_day THEN agent_tenant.workflow_dispatch_budget.used_attempts+1 ELSE 1 END
   WHERE agent_tenant.workflow_dispatch_budget.budget_day<EXCLUDED.budget_day OR (agent_tenant.workflow_dispatch_budget.budget_day=EXCLUDED.budget_day AND agent_tenant.workflow_dispatch_budget.used_attempts<30)
   RETURNING used_attempts INTO charged;
  IF NOT FOUND THEN RAISE EXCEPTION 'tenant dispatch workspace budget exhausted'; END IF;
 ELSIF OLD.state='running' AND NEW.state IN('queued','succeeded') THEN
  IF NEW.attempts_used<>OLD.attempts_used OR NOT (
   (NEW.step_index=OLD.step_index+1 AND NEW.step_attempt=0) OR
   (NEW.state='queued' AND NEW.step_index=OLD.step_index AND NEW.step_attempt=OLD.step_attempt AND NEW.step_attempt<2)
  ) THEN RAISE EXCEPTION 'invalid dispatch settlement'; END IF;
 ELSIF NEW.state IN('failed','cancelled','expired','revoked','uncertain') THEN
  IF OLD.state='queued' AND NEW.state IN('failed','uncertain') THEN RAISE EXCEPTION 'invalid queued terminal transition'; END IF;
  IF NEW.step_index<>OLD.step_index OR NEW.step_attempt<>OLD.step_attempt OR NEW.attempts_used<>OLD.attempts_used THEN RAISE EXCEPTION 'invalid dispatch termination'; END IF;
 ELSE RAISE EXCEPTION 'invalid dispatch transition'; END IF;
 RETURN NEW; END $$`);
 await c.query(`CREATE OR REPLACE FUNCTION agent_tenant.guard_dispatch_budget() RETURNS trigger
 LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$ BEGIN
 IF NEW.budget_day<>(clock_timestamp() AT TIME ZONE 'UTC')::date THEN RAISE EXCEPTION 'invalid budget day'; END IF;
 IF TG_OP='INSERT' THEN IF NEW.used_attempts<>1 THEN RAISE EXCEPTION 'invalid budget start'; END IF;
 ELSE
  IF NEW.workspace_id<>OLD.workspace_id OR NEW.budget_day<OLD.budget_day OR
   (NEW.budget_day=OLD.budget_day AND NEW.used_attempts<>OLD.used_attempts+1) OR
   (NEW.budget_day>OLD.budget_day AND NEW.used_attempts<>1) THEN RAISE EXCEPTION 'invalid budget increment'; END IF;
 END IF; RETURN NEW; END $$`);
 for(const [rel,fn,event] of [['workflow_dispatch_state','guard_dispatch_transition','BEFORE UPDATE'],['workflow_dispatch_budget','guard_dispatch_budget','BEFORE INSERT OR UPDATE']]){
  await c.query('REVOKE ALL ON FUNCTION agent_tenant.'+fn+'() FROM PUBLIC');
  await c.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='agent_tenant.${rel}'::regclass AND tgname='tenant_dispatch_guard_v1' AND NOT tgisinternal) THEN
   CREATE TRIGGER tenant_dispatch_guard_v1 ${event} ON agent_tenant.${rel} FOR EACH ROW EXECUTE FUNCTION agent_tenant.${fn}();
   END IF; END $$`);
 }
 const insert=`(${participant}) AND state='queued' AND step_index=0 AND step_attempt=0 AND attempts_used=0 AND version=0
  AND EXISTS(SELECT 1 FROM agent_tenant.workflow_execution_intents i WHERE i.workspace_id=workflow_dispatch_state.workspace_id AND i.run_id=workflow_dispatch_state.run_id
    AND i.requested_by::text=current_setting('slack_agent.tenant_principal',true) AND i.expires_at>clock_timestamp()
    AND i.step_count=workflow_dispatch_state.step_count AND i.attempt_budget=workflow_dispatch_state.attempt_budget AND i.scheduled_at=workflow_dispatch_state.next_attempt_at)`;
 for(const [name,fence,create] of [[dispatch,participant,insert],[budget,budgetScope,budgetScope]]){
  await c.query('REVOKE ALL ON '+name+' FROM PUBLIC');await c.query('ALTER TABLE '+name+' ENABLE ROW LEVEL SECURITY');await c.query('ALTER TABLE '+name+' FORCE ROW LEVEL SECURITY');
  for(const [suffix,definition] of [
   ['read','FOR SELECT USING(true)'],['read_fence',`AS RESTRICTIVE FOR SELECT USING(${fence})`],
   ['insert','FOR INSERT WITH CHECK(true)'],['insert_fence',`AS RESTRICTIVE FOR INSERT WITH CHECK(${create})`],
   ['update','FOR UPDATE USING(true) WITH CHECK(true)'],['update_fence',`AS RESTRICTIVE FOR UPDATE USING(${fence}) WITH CHECK(${fence})`],
   ['no_delete','AS RESTRICTIVE FOR DELETE USING(false)']
  ])await c.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='${name.split('.')[1]}' AND policyname='tenant_dispatch_${suffix}') THEN
  CREATE POLICY tenant_dispatch_${suffix} ON ${name} ${definition};END IF;END $$`);
 }
}
export async function assertTenantDispatchRuntime(c){
 const r=await q(c,`SELECT (
 current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
 AND NOT EXISTS(SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
 AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN('agent_tenant','public') AND n.nspowner=r.oid)
 AND has_schema_privilege(current_user,'agent_tenant','USAGE') AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE')
 AND NOT has_schema_privilege(current_user,'public','CREATE') AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','agent_tenant') AND c.relkind IN('r','p','v','m','f')
 AND (n.nspname='public' OR c.relname NOT IN(${list([...readers,...writers])}))
 AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='agent_tenant' AND c.relname IN(${list([...readers,...writers])}) AND c.relowner=r.oid)
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[${scoped(readers)}]) t(name) WHERE NOT row_security_active(t.name) OR NOT has_table_privilege(current_user,t.name,'SELECT')
 OR has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'INSERT,UPDATE,REFERENCES'))
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[${scoped(writers)}]) t(name) WHERE NOT row_security_active(t.name) OR NOT has_table_privilege(current_user,t.name,'SELECT') OR NOT has_table_privilege(current_user,t.name,'INSERT') OR NOT has_table_privilege(current_user,t.name,'UPDATE')
 OR has_table_privilege(current_user,t.name,'DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'REFERENCES'))
 ) AS safe FROM pg_roles r WHERE r.rolname=current_user`);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant dispatch runtime privilege check failed');
}
const setScope=(c,w,p)=>q(c,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[w,p]);
async function subject(c,w,p){
 await setScope(c,w,p);
 return (await q(c,`SELECT m.role,m.auth_generation AS actor_generation,w.auth_generation AS workspace_generation
 FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.state='active' AND w.state='active'`,[w,p])).rows[0];
}
async function authorized(c,w,p,i){
 const requester=await subject(c,w,i.requested_by),approver=await subject(c,w,i.approved_by);
 await setScope(c,w,p);
 return !!requester&&!!approver&&['owner','admin','operator'].includes(requester.role)&&approver.role==='owner'&&i.requested_by!==i.approved_by
 &&requester.actor_generation===i.requester_generation&&approver.actor_generation===i.approver_generation
 &&requester.workspace_generation===i.workspace_generation&&approver.workspace_generation===i.workspace_generation;
}
const intent=(c,w,r)=>q(c,`SELECT i.*,r.steps,r.definition_version,i.expires_at>clock_timestamp() AS active FROM agent_tenant.workflow_execution_intents i
 JOIN agent_tenant.workflow_revisions r USING(workspace_id,template_id,revision) WHERE i.workspace_id=$1 AND i.run_id=$2`,[w,r]).then(x=>x.rows[0]);
const state=(c,w,r)=>q(c,`SELECT *,lease_until>clock_timestamp() AS lease_valid,next_attempt_at<=clock_timestamp() AS due FROM ${dispatch} WHERE workspace_id=$1 AND run_id=$2`,[w,r]).then(x=>x.rows[0]);
const summary=d=>({status:d.state,stepIndex:d.step_index,attemptsUsed:d.attempts_used,stepAttempt:d.step_attempt});
export function createTenantDispatchStore(pool){
 async function tx(identity,runId,work){
  if(!identity||!id(identity.workspaceId)||!id(identity.principalId)||!id(runId))return {status:'denied'};
  const w=identity.workspaceId,p=identity.principalId,c=await pool.connect();let committed=false;
  try{
   await q(c,'BEGIN ISOLATION LEVEL READ COMMITTED');await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await assertTenantDispatchRuntime(c);await setScope(c,w,p);await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-dispatch-v1:' || $1))",[w]);
   const i=await intent(c,w,runId);
   if(!i||![i.requested_by,i.approved_by].includes(p)||i.definition_version!==WORKFLOW_VERSION||!validWorkflowDefinition(i.steps)||i.steps.length!==i.step_count)return {status:'denied'};
   const result=await work(c,w,p,runId,i);await q(c,'COMMIT');committed=true;return result;
  }catch(e){if(e?.code==='P0001'&&e?.message==='tenant dispatch workspace budget exhausted')return {status:'workspace_budget_exhausted'};throw e;}
  finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 async function stop(c,w,r,d,status){
  const x=await q(c,`UPDATE ${dispatch} SET state=$4,claim_hash=NULL,lease_until=NULL,version=version+1,updated_at=clock_timestamp()
   WHERE workspace_id=$1 AND run_id=$2 AND version=$3 AND state IN('queued','running') RETURNING *`,[w,r,d.version,status]);
  return x.rowCount===1?summary(x.rows[0]):{status:'conflict'};
 }
 async function validity(c,w,p,r,i,d){
  if(!await authorized(c,w,p,i))return stop(c,w,r,d,'revoked');
  if(!i.active)return stop(c,w,r,d,'expired');
  return null;
 }
 async function settleOutcome(c,w,r,i,d,claim,outcome){
  const passed=outcome==='passed',stepIndex=d.step_index+(passed?1:0),stepAttempt=passed?0:d.step_attempt;
  const next=outcome==='failed'||outcome==='uncertain'?outcome:
   !passed&&(d.step_attempt>=2||d.attempts_used>=d.attempt_budget)?'failed':
   stepIndex===d.step_count?'succeeded':'queued';
  // Every outcome, including a negative/uncertain terminal result, uses
  // the exact unexpired lease predicate. No late result can change state.
  const x=await q(c,`UPDATE ${dispatch} d SET state=$4,step_index=$5,step_attempt=$6,claim_hash=NULL,lease_until=NULL,
    next_attempt_at=clock_timestamp()+CASE WHEN $7 THEN INTERVAL '0 seconds' ELSE INTERVAL '5 seconds' END,
    version=d.version+1,updated_at=clock_timestamp() FROM agent_tenant.workflow_execution_intents i
    WHERE d.workspace_id=$1 AND d.run_id=$2 AND d.version=$3 AND d.state='running' AND d.claim_hash=$8 AND d.lease_until>clock_timestamp()
    AND i.workspace_id=d.workspace_id AND i.run_id=d.run_id AND i.expires_at>clock_timestamp() RETURNING d.*`,[w,r,d.version,next,stepIndex,stepAttempt,passed||terminal(next),hash(claim.lease)]);
  return x.rowCount===1?summary(x.rows[0]):{status:'denied'};
 }
 return {
  enqueue:(identity,r)=>tx(identity,r,async(c,w,p,r,i)=>{
   if(i.requested_by!==p||!i.active||!await authorized(c,w,p,i))return {status:'denied'};
   const x=await q(c,`INSERT INTO ${dispatch}(workspace_id,run_id,step_count,attempt_budget,state,next_attempt_at)
    SELECT workspace_id,run_id,step_count,attempt_budget,'queued',scheduled_at FROM agent_tenant.workflow_execution_intents WHERE workspace_id=$1 AND run_id=$2 AND expires_at>clock_timestamp()
    ON CONFLICT DO NOTHING RETURNING *`,[w,r]);
   if(x.rowCount===1)return summary(x.rows[0]);const d=await state(c,w,r);return d?summary(d):{status:'conflict'};
  }),
  inspect:(identity,r)=>tx(identity,r,async(c,w,_p,r)=>{const d=await state(c,w,r);return d?summary(d):{status:'unavailable'};}),
  claim:(identity,r)=>tx(identity,r,async(c,w,p,r,i)=>{
   const d=await state(c,w,r);if(!d)return {status:'unavailable'};if(terminal(d.state))return summary(d);
   const invalid=await validity(c,w,p,r,i,d);if(invalid)return invalid;
   const decision=tenantClaimDecision(d);
   if(decision==='uncertain')return stop(c,w,r,d,'uncertain');
   if(decision!=='claim')return {status:decision};
   // The database transition trigger atomically charges the workspace budget.
   const lease=randomBytes(32).toString('base64url');
   const x=await q(c,`UPDATE ${dispatch} d SET state='running',step_attempt=step_attempt+1,attempts_used=attempts_used+1,claim_hash=$4,
    lease_until=LEAST(i.expires_at,clock_timestamp()+INTERVAL '30 seconds'),version=d.version+1,updated_at=clock_timestamp()
    FROM agent_tenant.workflow_execution_intents i WHERE d.workspace_id=$1 AND d.run_id=$2 AND d.version=$3 AND d.state='queued'
    AND i.workspace_id=d.workspace_id AND i.run_id=d.run_id AND i.expires_at>clock_timestamp()+INTERVAL '1 second' AND d.next_attempt_at<=clock_timestamp()
    RETURNING d.step_index,d.step_attempt,d.attempts_used,d.version`,[w,r,d.version,hash(lease)]);
   if(x.rowCount!==1)throw Error('Dispatch claim changed; transaction rolled back');
   const row=x.rows[0];return {status:'claimed',lease,step:i.steps[row.step_index],stepIndex:row.step_index,attempt:row.step_attempt,version:row.version};
  }),
  settle:(identity,r,claim,outcome)=>{
   if(!claim||!raw(claim.lease)||!Number.isInteger(claim.version)||!['passed','retryable','failed','uncertain'].includes(outcome))return Promise.resolve({status:'invalid'});
   return tx(identity,r,async(c,w,p,r,i)=>{
    const d=await state(c,w,r);if(!d||d.state!=='running'||d.version!==claim.version||!sameHash(d.claim_hash,hash(claim.lease)))return {status:'denied'};
    const invalid=await validity(c,w,p,r,i,d);if(invalid)return invalid;
    if(!d.lease_valid)return stop(c,w,r,d,'uncertain');
    return settleOutcome(c,w,r,i,d,claim,outcome);
   });
  },
  // Fixed worker path: only an active exact lease can reach a bounded
  // scoped read. Never use a caller's claimed step/outcome or arbitrary tool.
  // Evidence capabilities are deliberately not wired to this ordinary role.
  evaluateAndSettle:(identity,r,claim)=>{
   if(!claim||!raw(claim.lease)||!Number.isInteger(claim.version))return Promise.resolve({status:'invalid'});
   return tx(identity,r,async(c,w,p,r,i)=>{
    const d=await state(c,w,r);
    if(!d||d.state!=='running'||d.version!==claim.version||!sameHash(d.claim_hash,hash(claim.lease)))return {status:'denied'};
    const invalid=await validity(c,w,p,r,i,d);if(invalid)return invalid;
    if(!d.lease_valid)return stop(c,w,r,d,'uncertain');
    // The exact lease/due intent is checked again on the actual scoped probe.
    // Read-only SQL is the entire database-readiness evaluator. No fetched
    // content, provider credentials, model output or user-selected SQL.
    const step=i.steps[d.step_index];
    if(tenantReadinessDecision(step,true)==='uncertain')return stop(c,w,r,d,'uncertain');
    const probe=await q(c,`SELECT true AS ready FROM ${dispatch} d JOIN agent_tenant.workflow_execution_intents i USING(workspace_id,run_id)
       WHERE d.workspace_id=$1 AND d.run_id=$2 AND d.state='running' AND d.version=$3 AND d.claim_hash=$4
       AND d.lease_until>clock_timestamp() AND i.expires_at>clock_timestamp()`,[w,r,d.version,hash(claim.lease)]);
    const decision=tenantReadinessDecision(step,probe.rowCount===1&&probe.rows[0].ready===true);
    if(decision==='denied')return {status:'denied'};
    if(!await authorized(c,w,p,i))return stop(c,w,r,d,'revoked');
    if(decision==='passed')return settleOutcome(c,w,r,i,d,claim,'passed');
    // A stored provider receipt is not evidence of live provider readiness
    // or consent. No scoped worker evidence capability is activated yet.
    const ended=await settleOutcome(c,w,r,i,d,claim,'failed');
    return ended.status==='failed'?{...ended,reason:'tenant_evidence_unavailable'}:ended;
   });
  },
  cancel:(identity,r)=>tx(identity,r,async(c,w,_p,r)=>{const d=await state(c,w,r);if(!d)return {status:'unavailable'};return terminal(d.state)?summary(d):stop(c,w,r,d,'cancelled');})
 };
}
