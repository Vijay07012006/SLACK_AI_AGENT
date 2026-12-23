import {observeOwnerMutation} from './observability.js';
import {randomUUID} from 'node:crypto';
import {activeWorkspaceNamespace} from './workspace-preferences.js';
import {githubReleaseScope,releaseEventConfig,readGithubReleaseEvidence} from './github-release-events.js';
import {runReadOnlyDiagnostic} from './operations-executions.js';
import {exactOrigin,privateHeaders} from './dashboard-http-auth.js';
import {hasDuplicateHeader} from './safety.service.js';

export const WORKFLOW_STEPS=Object.freeze(['database','release_evidence','recorded_diagnostics']);
export const WORKFLOW_VERSION='readiness.v1';
const statuses=Object.freeze({database:['passed'],release_evidence:['success','failure','review','stale','missing','not_configured'],recorded_diagnostics:['none','recent','stale','pending','review']});
const STATES=new Set(['proposed','approved','queued','running','recoverable','completed','failed','expired','cancelled']);
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,SCOPE=/^[a-f0-9]{64}$/;
const exact=(v,re,n)=>typeof v==='string'&&v.length===n&&re.test(v);
const idValid=v=>exact(v,UUID,36),scopeValid=v=>exact(v,SCOPE,64);
const versionValid=v=>Number.isInteger(v)&&v>=0&&v<=50;
const dateValid=v=>typeof v==='string'&&v.length===24&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const validStatus=(step,value)=>Object.hasOwn(statuses,step)&&statuses[step].includes(value);
export function validWorkflowDefinition(steps){return Array.isArray(steps)&&steps.length>=1&&steps.length<=3&&steps[0]==='database'&&Array.from(steps).every(x=>WORKFLOW_STEPS.includes(x))&&new Set(steps).size===steps.length;}
const exactKeys=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
const validProposal=x=>exactKeys(x,['id','steps','dueAt'])&&idValid(x.id)&&validWorkflowDefinition(x.steps)&&(x.dueAt===null||dateValid(x.dueAt));

export async function initWorkflowRuns(client){
 await client.query(`CREATE TABLE IF NOT EXISTS public.workspace_workflow_runs (
  slot SMALLINT PRIMARY KEY CHECK(slot BETWEEN 1 AND 200),
  namespace CHAR(64) NOT NULL CHECK(namespace ~ '^[a-f0-9]{64}$'),
  run_id UUID UNIQUE NOT NULL,
  definition_version TEXT NOT NULL CHECK(definition_version='readiness.v1'),
  steps TEXT[] NOT NULL CHECK(array_ndims(steps)=1 AND array_lower(steps,1)=1 AND cardinality(steps) BETWEEN 1 AND 3
    AND array_position(steps,NULL) IS NULL AND steps[1]='database' AND steps <@ ARRAY['database','release_evidence','recorded_diagnostics']::text[]
    AND (cardinality(steps)<2 OR steps[2]<>'database') AND (cardinality(steps)<3 OR steps[3] NOT IN ('database',steps[2]))),
  requested_due_at TIMESTAMPTZ, due_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL, approved_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ, finished_at TIMESTAMPTZ,
  state TEXT NOT NULL CHECK(state IN ('proposed','approved','queued','running','completed','failed','expired','cancelled')),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version BETWEEN 0 AND 50),
  current_step SMALLINT NOT NULL DEFAULT 0 CHECK(current_step BETWEEN 0 AND 3),
  step_attempts SMALLINT NOT NULL DEFAULT 0 CHECK(step_attempts BETWEEN 0 AND 2),
  total_attempts SMALLINT NOT NULL DEFAULT 0 CHECK(total_attempts BETWEEN 0 AND 6),
  results TEXT[] NOT NULL DEFAULT '{}' CHECK(array_position(results,NULL) IS NULL AND cardinality(results)=current_step
    AND results <@ ARRAY['passed','success','failure','review','stale','missing','not_configured','none','recent','pending']::text[]),
  claim_token UUID,lease_until TIMESTAMPTZ,last_error TEXT CHECK(last_error IN ('unavailable')),
  CHECK(due_at>=created_at AND due_at<=created_at+INTERVAL '7 days' AND expires_at=due_at+INTERVAL '24 hours'),
  CHECK(requested_due_at IS NULL OR requested_due_at=due_at),
  CHECK(approved_at IS NULL OR (approved_at>=created_at AND approved_at<expires_at)),
  CHECK(confirmed_at IS NULL OR (approved_at IS NOT NULL AND confirmed_at>=approved_at AND confirmed_at<expires_at)),
  CHECK((state='running' AND claim_token IS NOT NULL AND lease_until IS NOT NULL AND lease_until<=expires_at)
     OR (state<>'running' AND claim_token IS NULL AND lease_until IS NULL)),
  CHECK((state IN ('completed','failed','expired','cancelled') AND finished_at IS NOT NULL)
     OR (state IN ('proposed','approved','queued','running') AND finished_at IS NULL)),
  CHECK((state='completed' AND current_step=cardinality(steps)) OR (state<>'completed' AND current_step<cardinality(steps))),
  CHECK(state NOT IN ('approved','queued','running','completed','failed') OR approved_at IS NOT NULL),
  CHECK(state NOT IN ('queued','running','completed','failed') OR confirmed_at IS NOT NULL)
 )`);
 await client.query('REVOKE ALL ON public.workspace_workflow_runs FROM PUBLIC');
 await client.query('ALTER TABLE public.workspace_workflow_runs ENABLE ROW LEVEL SECURITY');
 await client.query('ALTER TABLE public.workspace_workflow_runs FORCE ROW LEVEL SECURITY');
 await client.query(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='workspace_workflow_runs' AND policyname='workflow_runs_allow_v1') THEN
   CREATE POLICY workflow_runs_allow_v1 ON public.workspace_workflow_runs USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='workspace_workflow_runs' AND policyname='workflow_runs_scope_v1') THEN
   CREATE POLICY workflow_runs_scope_v1 ON public.workspace_workflow_runs AS RESTRICTIVE USING (namespace=current_setting('slack_agent.workflow_namespace',true)) WITH CHECK (namespace=current_setting('slack_agent.workflow_namespace',true));
  END IF;
 END $$`);
}
const query=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const effectiveState=`CASE WHEN state IN ('proposed','approved','queued','running') AND expires_at<=clock_timestamp() THEN 'expired'
 WHEN state='running' AND lease_until<=clock_timestamp() AND step_attempts>=2 THEN 'failed'
 WHEN state='running' AND lease_until<=clock_timestamp() THEN 'recoverable' ELSE state END`;
const projection=`run_id,definition_version,steps,requested_due_at,due_at,expires_at,created_at,approved_at,confirmed_at,finished_at,
 ${effectiveState} AS state,version,current_step,step_attempts,total_attempts,results,last_error,(due_at<=clock_timestamp()) AS due`;
function normalize(row){
 if(!row)return null;
 const iso=x=>x===null?null:x instanceof Date&&Number.isFinite(x.getTime())?x.toISOString():undefined;
 if(!idValid(row.run_id)||row.definition_version!==WORKFLOW_VERSION||!validWorkflowDefinition(row.steps)||!STATES.has(row.state)||!versionValid(row.version)||
   !Number.isInteger(row.current_step)||row.current_step<0||row.current_step>row.steps.length||!Array.isArray(row.results)||row.results.length!==row.current_step||
   !row.results.every((result,i)=>validStatus(row.steps[i],result))||!Number.isInteger(row.step_attempts)||row.step_attempts<0||row.step_attempts>2||
   !Number.isInteger(row.total_attempts)||row.total_attempts<0||row.total_attempts>6||![null,'unavailable'].includes(row.last_error)||
   [row.due_at,row.expires_at,row.created_at].some(x=>!dateValid(iso(x))))throw Error('Workflow evidence unavailable');
 return {id:row.run_id,definitionVersion:row.definition_version,steps:row.steps,state:row.state,version:row.version,currentStep:row.current_step,stepAttempts:row.step_attempts,totalAttempts:row.total_attempts,results:row.results,
  dueAt:iso(row.due_at),expiresAt:iso(row.expires_at),createdAt:iso(row.created_at),approvedAt:iso(row.approved_at),confirmedAt:iso(row.confirmed_at),finishedAt:iso(row.finished_at),due:row.due===true,lastError:row.last_error};
}
export function createWorkflowStore(pool){
 async function transaction(scope,work){
  if(!scopeValid(scope))throw Error('Workflow scope unavailable');
  const c=await pool.connect();let commit=false;
  try{
   await query(c,'BEGIN');await query(c,"SET LOCAL statement_timeout='3s'");await query(c,"SET LOCAL lock_timeout='2s'");
   await query(c,"SELECT set_config('slack_agent.workflow_namespace',$1,true)",[scope]);
   const v=await work(c);await query(c,'COMMIT');commit=true;return v;
  }finally{if(!commit)try{await query(c,'ROLLBACK');}catch{}c.release(commit?undefined:true);}
 }
 const find=async(c,scope,id)=>normalize((await query(c,`SELECT ${projection} FROM public.workspace_workflow_runs WHERE namespace=$1 AND run_id=$2`,[scope,id])).rows[0]);
 return {
  list:scope=>transaction(scope,async c=>(await query(c,`SELECT ${projection} FROM public.workspace_workflow_runs WHERE namespace=$1 AND created_at>=clock_timestamp()-INTERVAL '30 days' ORDER BY created_at DESC,run_id DESC LIMIT 20`,[scope])).rows.map(normalize)),
  get:(scope,id)=>idValid(id)?transaction(scope,c=>find(c,scope,id)):Promise.resolve(null),
  propose:async(scope,proposal)=>{
   if(!validProposal(proposal))return {status:'invalid'};
   return transaction(scope,async c=>{
    const {id,steps,dueAt}=proposal;
    await query(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-workflows-v1'))");
    // Dedicated expired evidence only. Old request IDs cannot be replayed
    // with stale explicit schedules; immediate IDs retained for 30 days.
    await query(c,"DELETE FROM public.workspace_workflow_runs WHERE expires_at<clock_timestamp()-INTERVAL '30 days'");
    // Reconcile expired authorization or exhausted leases only in the selected
    // workspace. No fresh claim or result is touched; stale fences stay invalid.
    await query(c,"UPDATE public.workspace_workflow_runs SET state='expired',finished_at=clock_timestamp(),claim_token=NULL,lease_until=NULL,version=version+1 WHERE namespace=$1 AND state IN ('proposed','approved','queued','running') AND expires_at<=clock_timestamp()",[scope]);
    await query(c,"UPDATE public.workspace_workflow_runs SET state='failed',finished_at=clock_timestamp(),claim_token=NULL,lease_until=NULL,last_error='unavailable',version=version+1 WHERE namespace=$1 AND state='running' AND lease_until<=clock_timestamp() AND step_attempts>=2",[scope]);
    const prior=await query(c,`SELECT ${projection} FROM public.workspace_workflow_runs WHERE namespace=$1 AND run_id=$2`,[scope,id]);
    if(prior.rows.length){
     const v=prior.rows[0];
     return JSON.stringify(v.steps)===JSON.stringify(steps)&&(v.requested_due_at===null?dueAt===null:v.requested_due_at.toISOString()===dueAt)?{status:'existing',run:normalize(v)}:{status:'conflict'};
    }
    const eligible=await query(c,`SELECT ($1::timestamptz IS NULL OR $1 BETWEEN clock_timestamp() AND clock_timestamp()+INTERVAL '7 days') AS valid,
     (SELECT count(*)<10 FROM public.workspace_workflow_runs WHERE namespace=$2 AND state IN ('proposed','approved','queued','running') AND expires_at>clock_timestamp()) AS capacity`,[dueAt,scope]);
    if(eligible.rows[0]?.valid!==true)return {status:'invalid'};
    if(eligible.rows[0]?.capacity!==true)return {status:'capacity'};
    const r=await query(c,`WITH t AS (SELECT clock_timestamp() AS now), slot AS (SELECT n FROM generate_series(1,200) n WHERE NOT EXISTS(SELECT 1 FROM public.workspace_workflow_runs w WHERE w.slot=n) ORDER BY n LIMIT 1)
     INSERT INTO public.workspace_workflow_runs(slot,namespace,run_id,definition_version,steps,requested_due_at,due_at,expires_at,created_at,state)
     SELECT slot.n,$1,$2,'readiness.v1',$3,$4,COALESCE($4,t.now),COALESCE($4,t.now)+INTERVAL '24 hours',t.now,'proposed' FROM slot,t
     WHERE $4::timestamptz IS NULL OR ($4>=t.now AND $4<=t.now+INTERVAL '7 days') ON CONFLICT DO NOTHING RETURNING run_id`,[scope,id,steps,dueAt]);
    return r.rowCount===1?{status:'created',run:await find(c,scope,id)}:{status:'capacity_or_conflict'};
   });
  },
  transition:async(scope,id,expected,action)=>{
   if(!idValid(id)||!versionValid(expected)||!['approve','confirm','cancel'].includes(action))return {status:'invalid'};
   return transaction(scope,async c=>{
    const forms={approve:["state='approved',approved_at=t.now","state='proposed'"],confirm:["state='queued',confirmed_at=t.now","state='approved'"],cancel:["state='cancelled',finished_at=t.now","state IN ('proposed','approved','queued')"]};
    const [change,gate]=forms[action];
    const r=await query(c,`WITH t AS (SELECT clock_timestamp() AS now) UPDATE public.workspace_workflow_runs SET ${change},version=version+1 FROM t WHERE namespace=$1 AND run_id=$2 AND version=$3 AND ${gate} AND expires_at>t.now RETURNING run_id`,[scope,id,expected]);
    return {status:r.rowCount===1?'changed':'conflict',run:await find(c,scope,id)};
   });
  },
  claim:async(scope,id,expected)=>{
   if(!idValid(id)||!versionValid(expected))return null;
   return transaction(scope,async c=>{
    const token=randomUUID();
    const r=await query(c,`WITH t AS (SELECT clock_timestamp() AS now)
     UPDATE public.workspace_workflow_runs SET state='running',version=version+1,step_attempts=step_attempts+1,total_attempts=total_attempts+1,
      claim_token=$4,lease_until=LEAST(t.now+INTERVAL '20 seconds',expires_at),last_error=NULL FROM t
     WHERE namespace=$1 AND run_id=$2 AND version=$3 AND due_at<=t.now AND expires_at>t.now+INTERVAL '10 seconds' AND confirmed_at IS NOT NULL
       AND step_attempts<2 AND (state='queued' OR (state='running' AND lease_until<=t.now))
     RETURNING current_step,steps[current_step+1] AS step,step_attempts,version`,[scope,id,expected,token]);
    if(r.rowCount!==1)return null;
    const row=r.rows[0];return {id,token,index:row.current_step,step:row.step,attempt:row.step_attempts,version:row.version};
   });
  },
  settle:async(scope,claim,result)=>{
   if(!idValid(claim?.id)||!idValid(claim?.token)||!versionValid(claim?.version)||!Number.isInteger(claim.index)||claim.index<0||claim.index>2||!WORKFLOW_STEPS.includes(claim.step)||![1,2].includes(claim.attempt)||result!==null&&!validStatus(claim.step,result))return false;
   return transaction(scope,async c=>{
    const r=await query(c,`WITH t AS (SELECT clock_timestamp() AS now)
      UPDATE public.workspace_workflow_runs SET
       state=CASE WHEN $8::text IS NULL AND step_attempts>=2 THEN 'failed' WHEN $8 IS NULL THEN 'queued' WHEN current_step+1=cardinality(steps) THEN 'completed' ELSE 'queued' END,
       finished_at=CASE WHEN ($8 IS NULL AND step_attempts>=2) OR ($8 IS NOT NULL AND current_step+1=cardinality(steps)) THEN t.now ELSE NULL END,
       results=CASE WHEN $8 IS NULL THEN results ELSE array_append(results,$8) END,
       current_step=current_step+CASE WHEN $8 IS NULL THEN 0 ELSE 1 END,step_attempts=CASE WHEN $8 IS NULL THEN step_attempts ELSE 0 END,
       last_error=CASE WHEN $8 IS NULL THEN 'unavailable' ELSE NULL END,claim_token=NULL,lease_until=NULL,version=version+1 FROM t
      WHERE namespace=$1 AND run_id=$2 AND version=$3 AND claim_token=$4 AND state='running' AND current_step=$5 AND steps[current_step+1]=$6 AND step_attempts=$7
       AND lease_until>t.now AND expires_at>t.now RETURNING run_id`,[scope,claim.id,claim.version,claim.token,claim.index,claim.step,claim.attempt,result]);
    return r.rowCount===1;
   });
  }
 };
}
function bounded(promise,ms,onLate){
 let timer,expired=false;
 return Promise.race([Promise.resolve(promise).then(v=>{if(expired)onLate?.(v);return v;}),new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error('deadline'));},ms);})]).finally(()=>clearTimeout(timer));
}
// Fixed, deterministic, read-only steps. No user SQL, tools, provider sends,
// arbitrary URLs, or model invocation are reachable.
export async function evaluateWorkflowStep(agent,scope,step,env=process.env){
 if(!scopeValid(scope)||!WORKFLOW_STEPS.includes(step))return null;
 if(step==='recorded_diagnostics'){
  const d=await runReadOnlyDiagnostic(agent.pool);
  return !d?null:d.reviewCount>0?'review':d.pendingCount>0?'pending':d.historyStatus==='no_finished'?'review':d.historyStatus;
 }
 if(step==='release_evidence'&&!releaseEventConfig(env))return 'not_configured';
 if(step==='release_evidence'&&githubReleaseScope(agent,env)!==scope)return null;
 let c,committed=false;
 try{
  const deadline=performance.now()+6500,remaining=()=>{const t=Math.ceil(deadline-performance.now());if(t<=0)throw Error('deadline');return t;};
  c=await bounded(agent.pool.connect(),remaining(),late=>late.release(true));
  const read=async(text,values=[])=>bounded(c.query({text,values,query_timeout:remaining()}),remaining());
  await read('BEGIN READ ONLY');await read("SET LOCAL statement_timeout='2s'");
  let result;
  if(step==='database'){const r=await read('SELECT 1 AS reachable');result=r.rows?.[0]?.reachable===1?'passed':null;}
  else{
   const evidence=await readGithubReleaseEvidence({query:q=>read(q.text??q,q.values??[])},scope),last=evidence[0];
   result=!last?'missing':Date.now()-Date.parse(last.updatedAt)>86400000?'stale':last.conclusion==='success'?'success':last.conclusion==='failure'||last.conclusion==='timed_out'?'failure':'review';
  }
  await read('COMMIT');committed=true;return result;
 }catch{return null;}
 finally{c?.release(!committed);}
}
export async function executeWorkflow(store,agent,scope,id,expected,{env=process.env,scopeNow=()=>activeWorkspaceNamespace(agent,env),evaluate=(step)=>evaluateWorkflowStep(agent,scope,step,env)}={}){
 // A stale client version cannot claim a later step or retry. A successful
 // step may progress to the next step in this same confirmed run only.
 const deadline=performance.now()+9000;
 let version=expected,advanced=0;
 for(let i=0;i<3&&performance.now()<deadline;i++){
  if(scopeNow()!==scope)break;
  const claim=await store.claim(scope,id,version);
  if(!claim)break;
  let result=null;try{result=scopeNow()===scope?await evaluate(claim.step):null;}catch{}
  if(scopeNow()!==scope)break;
  if(!await store.settle(scope,claim,result))break;
  advanced++;const current=await store.get(scope,id);
  if(result===null||current?.state!=='queued')break;
  version=current.version;
 }
 return {status:advanced?'advanced':'conflict',run:await store.get(scope,id)};
}

export function workflowRequestGuards(agent,jsonParser,env=process.env){
 const scope=()=>activeWorkspaceNamespace(agent,env);
 const fail=(res,status)=>privateHeaders(res).status(status).json({status:'unavailable'});
 const gate=(req,res,next)=>{
  privateHeaders(res);
  if(req.dashboardSession!==true||req.dashboardRole!=='owner')return fail(res,403);
  if(Object.keys(req.query??{}).length||['x-tenant-id','x-workspace-id','x-slack-team-id'].some(h=>req.get(h)!==undefined))return fail(res,400);
  const selected=scope();if(!selected)return fail(res,503);
  req.workflowScope=selected;next();
 };
 const readGate=(req,res,next)=>{
  privateHeaders(res);const site=req.get('sec-fetch-site'),origin=req.get('origin');
  if(req.get('x-agent-workflow')!=='read'||hasDuplicateHeader(req,'x-agent-workflow')||(site!==undefined&&site!=='same-origin')||(origin!==undefined&&!exactOrigin(req,env)))return fail(res,403);
  next();
 };
 const mutation=(req,res,next)=>{
  privateHeaders(res);
  if(!exactOrigin(req,env)||req.get('x-agent-workflow')!=='mutate'||hasDuplicateHeader(req,'x-agent-workflow')||!req.is('application/json'))return fail(res,403);
  jsonParser(req,res,error=>error?fail(res,400):next());
 };
 return {scope,fail,gate,readGate,mutation};
}
export function registerWorkflowRoutes(app,agent,auth,jsonParser,env=process.env){
 const store=agent.workflowStore??createWorkflowStore(agent.pool);
 const {scope,fail,gate,readGate,mutation}=workflowRequestGuards(agent,jsonParser,env);let executing=0;
 app.get('/workflows/runs',readGate,auth,gate,async(req,res)=>{
  try{return res.json({runs:await store.list(req.workflowScope)});}catch{return fail(res,503);}
 });
 app.post('/workflows/propose',mutation,auth,gate,async(req,res)=>{
  if(!validProposal(req.body))return fail(res,400);
  if(scope()!==req.workflowScope)return fail(res,503);
  try{const r=await store.propose(req.workflowScope,req.body);return res.status(r.status==='created'?201:r.status==='existing'?200:r.status==='invalid'?400:409).json(r);}catch{return fail(res,503);}
 });
 for(const action of ['approve','confirm','cancel','execute']){
  app.post('/workflows/'+action,mutation,auth,gate,...(action==='execute'?[observeOwnerMutation(agent,'workflow_execution')]:[]),async(req,res)=>{
   const body=req.body;
   if(!exactKeys(body,['id','version'])||!idValid(body.id)||!versionValid(body.version))return fail(res,400);
   if(scope()!==req.workflowScope)return fail(res,503);
   if(action==='execute'&&executing>=2)return fail(res,429);
   if(action==='execute')executing++;
   try{
    const r=action==='execute'?await executeWorkflow(store,agent,req.workflowScope,body.id,body.version,{env,scopeNow:scope}):await store.transition(req.workflowScope,body.id,body.version,action);
    return res.status(['changed','advanced'].includes(r.status)?200:409).json(r);
   }catch{return fail(res,503);}
   finally{if(action==='execute')executing--;}
  });
 }
 return ()=>scope()!==null;
}
