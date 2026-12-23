import {scopedObservabilityFor,METRIC_LABELS} from './observability.js';
import {workflowRequestGuards} from './workflow-engine.js';
const MAX=METRIC_LABELS.length*60*10000;
const scopeValid=x=>typeof x==='string'&&x.length===64&&/^[a-f0-9]{64}$/.test(x);
const integer=(v,max=MAX)=>Number.isInteger(v)&&v>=0&&v<=max;
const date=x=>x instanceof Date&&Number.isFinite(x.getTime())?x.toISOString():null;
const keys=['count','handled','notCompleted','error','aborted'];
export function projectObservation(snapshot){
 const w=Array.isArray(snapshot?.windows)?snapshot.windows.find(x=>x?.minutes===60):null,t=w?.total;
 if(!w||!t||!integer(w.observedMinutes,60)||w.observedMinutes<1||!keys.every(k=>integer(t[k]))||t.count!==t.handled+t.notCompleted+t.error+t.aborted||
  typeof t.saturated!=='boolean'||typeof t.clamped!=='boolean'||(t.count===0?(t.meanMs!==null||t.maxMs!==null||t.saturated||t.clamped):(!integer(t.meanMs,120000)||!integer(t.maxMs,120000)||t.meanMs>t.maxMs)))return null;
 return {observedMinutes:w.observedMinutes,count:t.count,handled:t.handled,notCompleted:t.notCompleted,error:t.error,aborted:t.aborted,meanMs:t.meanMs,maxMs:t.maxMs,saturated:t.saturated,clamped:t.clamped};
}
export async function initObservationHistory(c){
 await c.query(`CREATE TABLE IF NOT EXISTS public.workspace_observation_history(
 slot SMALLINT PRIMARY KEY CHECK(slot BETWEEN 1 AND 200),
 namespace CHAR(64) NOT NULL CHECK(namespace ~ '^[a-f0-9]{64}$'),
 bucket BIGINT NOT NULL,recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
 observed_minutes SMALLINT NOT NULL CHECK(observed_minutes BETWEEN 1 AND 60),
 sample_count INTEGER NOT NULL CHECK(sample_count BETWEEN 0 AND 5400000),
 handled INTEGER NOT NULL CHECK(handled BETWEEN 0 AND 5400000),
 not_completed INTEGER NOT NULL CHECK(not_completed BETWEEN 0 AND 5400000),
 errors INTEGER NOT NULL CHECK(errors BETWEEN 0 AND 5400000),
 aborted INTEGER NOT NULL CHECK(aborted BETWEEN 0 AND 5400000),
 mean_ms INTEGER,max_ms INTEGER,saturated BOOLEAN NOT NULL,clamped BOOLEAN NOT NULL,
 CHECK(sample_count=handled+not_completed+errors+aborted),
 CHECK((sample_count=0 AND mean_ms IS NULL AND max_ms IS NULL AND NOT saturated AND NOT clamped)
  OR (sample_count>0 AND mean_ms IS NOT NULL AND max_ms IS NOT NULL AND mean_ms BETWEEN 0 AND 120000 AND max_ms BETWEEN mean_ms AND 120000)),
 UNIQUE(namespace,bucket)
 )`);
 await c.query('REVOKE ALL ON public.workspace_observation_history FROM PUBLIC');
 await c.query('ALTER TABLE public.workspace_observation_history ENABLE ROW LEVEL SECURITY');
 await c.query('ALTER TABLE public.workspace_observation_history FORCE ROW LEVEL SECURITY');
 await c.query(`DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='workspace_observation_history' AND policyname='observation_allow_v1') THEN
 CREATE POLICY observation_allow_v1 ON public.workspace_observation_history USING(true) WITH CHECK(true);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='workspace_observation_history' AND policyname='observation_scope_v1') THEN
 CREATE POLICY observation_scope_v1 ON public.workspace_observation_history AS RESTRICTIVE USING(namespace=current_setting('slack_agent.observation_namespace',true)) WITH CHECK(namespace=current_setting('slack_agent.observation_namespace',true));
 END IF;
 END $$`);
}
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const fields='recorded_at,observed_minutes,sample_count,handled,not_completed,errors,aborted,mean_ms,max_ms,saturated,clamped';
function normalize(r){
 const at=date(r.recorded_at),summary=projectObservation({windows:[{minutes:60,observedMinutes:r.observed_minutes,total:{count:r.sample_count,handled:r.handled,notCompleted:r.not_completed,error:r.errors,aborted:r.aborted,meanMs:r.mean_ms,maxMs:r.max_ms,saturated:r.saturated,clamped:r.clamped}}]});
 if(!at||!summary)throw Error('Observation unavailable');
 return {recordedAt:at,...summary};
}
export function createObservationStore(pool){
 async function tx(scope,work){
  if(!scopeValid(scope))throw Error('Observation scope unavailable');
  const c=await pool.connect();let committed=false;
  try{
   await q(c,'BEGIN');await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await q(c,"SELECT set_config('slack_agent.observation_namespace',$1,true)",[scope]);const result=await work(c);await q(c,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 return {
  list:scope=>tx(scope,async c=>(await q(c,`SELECT ${fields} FROM public.workspace_observation_history WHERE namespace=$1 AND recorded_at>=clock_timestamp()-INTERVAL '7 days' ORDER BY recorded_at DESC,slot DESC LIMIT 24`,[scope])).rows.map(normalize)),
  capture:async(scope,snapshotNow)=>tx(scope,async c=>{
   await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-observation-v1'))");
   const prior=(await q(c,`SELECT ${fields} FROM public.workspace_observation_history WHERE namespace=$1 AND recorded_at>clock_timestamp()-INTERVAL '60 minutes' ORDER BY recorded_at DESC LIMIT 1`,[scope])).rows[0];
   if(prior)return {status:'cooldown',summary:normalize(prior)};
   // Snapshot is server-derived immediately after the durable cooldown fence.
   const m=projectObservation(snapshotNow());if(!m)return {status:'unavailable'};
   await q(c,"DELETE FROM public.workspace_observation_history WHERE namespace=$1 AND recorded_at<clock_timestamp()-INTERVAL '7 days'",[scope]);
   await q(c,"DELETE FROM public.workspace_observation_history WHERE namespace=$1 AND slot IN (SELECT slot FROM public.workspace_observation_history WHERE namespace=$1 ORDER BY recorded_at DESC,slot DESC OFFSET 23)",[scope]);
   const r=await q(c,`INSERT INTO public.workspace_observation_history(slot,namespace,bucket,observed_minutes,sample_count,handled,not_completed,errors,aborted,mean_ms,max_ms,saturated,clamped)
    SELECT n,$1,floor(extract(epoch from clock_timestamp())/3600)::bigint,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11
    FROM generate_series(1,200) n WHERE NOT EXISTS(SELECT 1 FROM public.workspace_observation_history h WHERE h.slot=n) ORDER BY n LIMIT 1
    ON CONFLICT DO NOTHING RETURNING ${fields}`,[scope,m.observedMinutes,m.count,m.handled,m.notCompleted,m.error,m.aborted,m.meanMs,m.maxMs,m.saturated,m.clamped]);
   if(r.rowCount!==1)throw Error('Observation capacity');
   return {status:'recorded',summary:normalize(r.rows[0])};
  })
 };
}
export function registerObservationHistory(app,agent,auth,jsonParser,env=process.env){
 const store=agent.observationStore??createObservationStore(agent.pool),{scope,fail,gate,readGate,mutation}=workflowRequestGuards(agent,jsonParser,env);let active=false;
 app.get('/observations/history',readGate,auth,gate,async(req,res)=>{
  try{const history=await store.list(req.workflowScope);return scope()===req.workflowScope?res.json({history}):fail(res,503);}catch{return fail(res,503);}
 });
 app.post('/observations/history',mutation,auth,gate,async(req,res)=>{
  if(!req.body||Array.isArray(req.body)||Object.keys(req.body).length!==1||req.body.action!=='capture')return fail(res,400);
  if(active)return fail(res,429);if(scope()!==req.workflowScope)return fail(res,503);active=true;
  try{
   const r=await store.capture(req.workflowScope,()=>scope()===req.workflowScope?scopedObservabilityFor(agent,req.workflowScope,env)?.snapshot():null);
   if(scope()!==req.workflowScope)return fail(res,503);
   return res.status(r.status==='recorded'?201:r.status==='cooldown'?200:503).json(r);
  }catch{return fail(res,503);}finally{active=false;}
 });
}
