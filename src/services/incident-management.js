import {workflowRequestGuards} from './workflow-engine.js';
export const INCIDENT_GROUPS=Object.freeze({
 workflow_failed:{severity:'high',label:'Workflow execution failed',playbook:'Inspect the recorded run and redacted logs. Review the exact failed step; create a new explicitly approved run only if appropriate.'},
 workflow_recovery:{severity:'medium',label:'Workflow lease recovery needed',playbook:'Inspect the scoped workflow ledger. If still eligible, use its existing resume control; expired or exhausted runs cannot be resumed.'},
 ci_failure:{severity:'high',label:'Signed CI failure recorded',playbook:'Review the recorded GitHub CI run in the release evidence panel, inspect failed checks, and validate a fix in a new pull request.'},
 evaluation_failure:{severity:'medium',label:'Offline evaluation mismatch',playbook:'Run the fixed evaluation suite locally and inspect failed case IDs. Preserve labels; correct the implementation before another review.'}
});
const keys=Object.keys(INCIDENT_GROUPS),states=['open','acknowledged','resolved'],events=['created','observed','reopened','acknowledged','resolved','manual_reopened'];
const validScope=x=>typeof x==='string'&&x.length===64&&/^[a-f0-9]{64}$/.test(x);
const isGroup=x=>typeof x==='string'&&Object.hasOwn(INCIDENT_GROUPS,x);
const iso=x=>x instanceof Date&&Number.isFinite(x.getTime())?x.toISOString():null;
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
export function validIncidentAction(body){
 return body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===3&&isGroup(body.group)&&Number.isInteger(body.version)&&body.version>=0&&body.version<100&&['acknowledge','resolve','reopen'].includes(body.action);
}
export async function initIncidentManagement(c){
 await c.query(`CREATE TABLE IF NOT EXISTS public.workspace_incidents(
 slot SMALLINT PRIMARY KEY CHECK(slot BETWEEN 1 AND 100),
 namespace CHAR(64) NOT NULL CHECK(namespace ~ '^[a-f0-9]{64}$'),
 incident_group TEXT NOT NULL CHECK(incident_group IN ('workflow_failed','workflow_recovery','ci_failure','evaluation_failure')),
 state TEXT NOT NULL CHECK(state IN ('open','acknowledged','resolved')),
 version SMALLINT NOT NULL CHECK(version BETWEEN 0 AND 99),
 evidence_at TIMESTAMPTZ NOT NULL,
 evidence_count SMALLINT NOT NULL CHECK(evidence_count BETWEEN 1 AND 500),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 changed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(namespace,incident_group),UNIQUE(slot,namespace),
 CHECK(changed_at>=created_at)
 )`);
 await c.query(`CREATE TABLE IF NOT EXISTS public.workspace_incident_timeline(
 slot SMALLINT NOT NULL,namespace CHAR(64) NOT NULL,
 version SMALLINT NOT NULL CHECK(version BETWEEN 0 AND 99),
 event TEXT NOT NULL CHECK(event IN ('created','observed','reopened','acknowledged','resolved','manual_reopened')),
 recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(slot,version),FOREIGN KEY(slot,namespace) REFERENCES public.workspace_incidents(slot,namespace) ON DELETE CASCADE
 )`);
 for(const table of ['workspace_incidents','workspace_incident_timeline']){
  await c.query('REVOKE ALL ON public.'+table+' FROM PUBLIC');
  await c.query('ALTER TABLE public.'+table+' ENABLE ROW LEVEL SECURITY');
  await c.query('ALTER TABLE public.'+table+' FORCE ROW LEVEL SECURITY');
  await c.query(`DO $$ BEGIN
   IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='${table}' AND policyname='incident_allow_v1') THEN
    CREATE POLICY incident_allow_v1 ON public.${table} USING(true) WITH CHECK(true);
   END IF;
   IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='${table}' AND policyname='incident_scope_v1') THEN
    CREATE POLICY incident_scope_v1 ON public.${table} AS RESTRICTIVE USING(namespace=current_setting('slack_agent.incident_namespace',true)) WITH CHECK(namespace=current_setting('slack_agent.incident_namespace',true));
   END IF;
  END $$`);
 }
}
// Fixed, scoped aggregate reads only; no unscoped legacy integration claims,
// user profiles, raw provider responses, or external calls enter this ledger.
async function collectEvidence(c,scope){
 await q(c,"SELECT set_config('slack_agent.workflow_namespace',$1,true),set_config('slack_agent.github_release_namespace',$1,true),set_config('slack_agent.evaluation_namespace',$1,true)",[scope]);
 const rows=(await q(c,`WITH observed_clock AS (SELECT clock_timestamp() AS now),
 workflow AS (SELECT CASE WHEN state='failed' OR (state='running' AND step_attempts>=2) THEN 'workflow_failed' ELSE 'workflow_recovery' END AS incident_group,
 CASE WHEN state='failed' THEN finished_at ELSE lease_until END AS evidence_at
 FROM public.workspace_workflow_runs,observed_clock
 WHERE namespace=$1 AND (state='failed' OR (state='running' AND lease_until<=now AND expires_at>now))),
 ci AS (SELECT 'ci_failure' AS incident_group,updated_at AS evidence_at FROM public.github_release_events WHERE namespace=$1 AND conclusion IN ('failure','timed_out','startup_failure','action_required')),
 evaluation AS (SELECT 'evaluation_failure' AS incident_group,recorded_at AS evidence_at FROM public.workspace_evaluations e WHERE namespace=$1 AND EXISTS(SELECT 1 FROM generate_subscripts(e.totals,1) i WHERE e.passes[i]<e.totals[i])),
 all_evidence AS (SELECT * FROM workflow UNION ALL SELECT * FROM ci UNION ALL SELECT * FROM evaluation)
 SELECT incident_group,max(evidence_at) AS evidence_at,count(*)::int AS evidence_count FROM all_evidence,observed_clock
 WHERE evidence_at BETWEEN now-INTERVAL '7 days' AND now GROUP BY incident_group`,[scope])).rows;
 if(rows.length>keys.length||rows.some(r=>!isGroup(r.incident_group)||!iso(r.evidence_at)||!Number.isInteger(r.evidence_count)||r.evidence_count<1||r.evidence_count>500))throw Error('Incident evidence unavailable');
 return rows;
}
function normalize(row,timeline){
 if(!row||!isGroup(row.incident_group)||!states.includes(row.state)||!Number.isInteger(row.version)||row.version<0||row.version>99||!iso(row.evidence_at)||!iso(row.created_at)||!iso(row.changed_at)||!Number.isInteger(row.evidence_count)||row.evidence_count<1||row.evidence_count>500||timeline.length!==row.version+1||timeline.some((x,i)=>x.version!==i||!events.includes(x.event)||!iso(x.recorded_at)))throw Error('Incident history unavailable');
 return {group:row.incident_group,state:row.state,version:row.version,evidenceAt:iso(row.evidence_at),evidenceCount:row.evidence_count,createdAt:iso(row.created_at),changedAt:iso(row.changed_at),...INCIDENT_GROUPS[row.incident_group],timeline:timeline.map(x=>({event:x.event,at:iso(x.recorded_at),version:x.version}))};
}
export function createIncidentStore(pool){
 async function tx(scope,work){
  if(!validScope(scope))throw Error('Incident scope unavailable');
  const c=await pool.connect();let committed=false;
  try{
   await q(c,'BEGIN');await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await q(c,"SELECT set_config('slack_agent.incident_namespace',$1,true)",[scope]);
   const result=await work(c);await q(c,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 const lock=c=>q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-incident-v1'))");
 const append=(c,scope,slot,version,event)=>q(c,'INSERT INTO public.workspace_incident_timeline(slot,namespace,version,event) VALUES($1,$2,$3,$4)',[slot,scope,version,event]);
 const list=async(c,scope)=>{
  const rows=(await q(c,'SELECT * FROM public.workspace_incidents WHERE namespace=$1 ORDER BY incident_group LIMIT 4',[scope])).rows;
  const timeline=(await q(c,'SELECT slot,version,event,recorded_at FROM public.workspace_incident_timeline WHERE namespace=$1 ORDER BY slot,version LIMIT 400',[scope])).rows;
  return rows.map(r=>normalize(r,timeline.filter(t=>t.slot===r.slot)));
 };
 return {
  list:scope=>tx(scope,c=>list(c,scope)),
  refresh:scope=>tx(scope,async c=>{
   await lock(c);
   // Only resolved owned groups older than every source evidence window may expire.
   await q(c,"DELETE FROM public.workspace_incidents WHERE namespace=$1 AND state='resolved' AND changed_at<clock_timestamp()-INTERVAL '30 days' AND evidence_at<clock_timestamp()-INTERVAL '30 days'",[scope]);
   const evidence=await collectEvidence(c,scope);let changed=0;
   for(const e of evidence){
    const r=(await q(c,'SELECT slot,state,version,evidence_at,evidence_count FROM public.workspace_incidents WHERE namespace=$1 AND incident_group=$2',[scope,e.incident_group])).rows[0];
    if(!r){
     const inserted=await q(c,`INSERT INTO public.workspace_incidents(slot,namespace,incident_group,state,version,evidence_at,evidence_count)
      SELECT n,$1,$2,'open',0,$3,$4 FROM generate_series(1,100) n WHERE NOT EXISTS(SELECT 1 FROM public.workspace_incidents i WHERE i.slot=n) ORDER BY n LIMIT 1 ON CONFLICT DO NOTHING RETURNING slot`,[scope,e.incident_group,e.evidence_at,e.evidence_count]);
     if(inserted.rowCount!==1)throw Error('Incident capacity');
     await append(c,scope,inserted.rows[0].slot,0,'created');changed++;
    }else if(e.evidence_at>r.evidence_at||(e.evidence_at.getTime()===r.evidence_at.getTime()&&e.evidence_count>r.evidence_count)){
     if(r.version>=99)throw Error('Incident timeline capacity');
     const event=r.state==='resolved'?'reopened':'observed';
     const update=await q(c,`UPDATE public.workspace_incidents SET state=CASE WHEN state='resolved' THEN 'open' ELSE state END,version=version+1,evidence_at=$4,evidence_count=$5,changed_at=clock_timestamp()
      WHERE namespace=$1 AND incident_group=$2 AND version=$3 RETURNING slot,version`,[scope,e.incident_group,r.version,e.evidence_at,e.evidence_count]);
     if(update.rowCount!==1)throw Error('Incident conflict');
     await append(c,scope,r.slot,update.rows[0].version,event);changed++;
    }
   }
   return {status:'recorded',changed,incidents:await list(c,scope)};
  }),
  transition:async(scope,body)=>{
   if(!validIncidentAction(body))return {status:'invalid'};
   return tx(scope,async c=>{
    await lock(c);
    const changes={acknowledge:['open','acknowledged','acknowledged'],resolve:['acknowledged','resolved','resolved'],reopen:['resolved','open','manual_reopened']};
    const [from,to,event]=changes[body.action];
    const r=await q(c,`UPDATE public.workspace_incidents SET state=$5,version=version+1,changed_at=clock_timestamp() WHERE namespace=$1 AND incident_group=$2 AND version=$3 AND state=$4 AND version<99 RETURNING slot,version`,[scope,body.group,body.version,from,to]);
    if(r.rowCount!==1)return {status:'conflict'};
    await append(c,scope,r.rows[0].slot,r.rows[0].version,event);
    return {status:'changed',incidents:await list(c,scope)};
   });
  }
 };
}
export function registerIncidentRoutes(app,agent,auth,jsonParser,env=process.env){
 const store=agent.incidentStore??createIncidentStore(agent.pool),{scope,fail,gate,readGate,mutation}=workflowRequestGuards(agent,jsonParser,env);let active=false;
 app.get('/incidents',readGate,auth,gate,async(req,res)=>{
  try{const incidents=await store.list(req.workflowScope);return scope()===req.workflowScope?res.json({incidents}):fail(res,503);}catch{return fail(res,503);}
 });
 app.post('/incidents',mutation,auth,gate,async(req,res)=>{
  const refresh=req.body&&typeof req.body==='object'&&!Array.isArray(req.body)&&Object.keys(req.body).length===1&&req.body.action==='refresh';
  if(!refresh&&!validIncidentAction(req.body))return fail(res,400);
  if(active)return fail(res,429);if(scope()!==req.workflowScope)return fail(res,503);active=true;
  try{const r=refresh?await store.refresh(req.workflowScope):await store.transition(req.workflowScope,req.body);if(scope()!==req.workflowScope)return fail(res,503);return res.status(['recorded','changed'].includes(r.status)?200:409).json(r);}catch{return fail(res,503);}finally{active=false;}
 });
}
