import {evaluateAgent,CATEGORY_NAMES,CATEGORY_TOTALS,SUITE_VERSION,DATASET_HASH} from './agent-evaluation.js';
import {CATALOG_REVISION} from './grounded-search.js';
import {workflowRequestGuards} from './workflow-engine.js';

const scopeValid=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)&&x.length===64;
const hashValid=(x,n)=>typeof x==='string'&&x.length===n&&/^[a-f0-9]+$/.test(x);
const validCounts=(totals,passes)=>Array.isArray(totals)&&Array.isArray(passes)&&totals.length===5&&passes.length===5&&totals.every((n,i)=>Number.isInteger(n)&&n>0&&n<=100&&Number.isInteger(passes[i])&&passes[i]>=0&&passes[i]<=n);
export async function initEvaluationHistory(c){
 await c.query(`CREATE TABLE IF NOT EXISTS public.workspace_evaluations (
  slot SMALLINT PRIMARY KEY CHECK(slot BETWEEN 1 AND 100),
  namespace CHAR(64) NOT NULL CHECK(namespace ~ '^[a-f0-9]{64}$'),
  bucket BIGINT NOT NULL,
  suite TEXT NOT NULL CHECK(suite ~ '^contracts[.]v[0-9]{1,4}$'),
  dataset_hash CHAR(64) NOT NULL CHECK(dataset_hash ~ '^[a-f0-9]{64}$'),
  catalog_revision CHAR(40) NOT NULL CHECK(catalog_revision ~ '^[a-f0-9]{40}$'),
  totals SMALLINT[] NOT NULL CHECK(array_ndims(totals)=1 AND array_lower(totals,1)=1 AND cardinality(totals)=5 AND array_position(totals,NULL) IS NULL AND 0<ALL(totals) AND 100>=ALL(totals)),
  passes SMALLINT[] NOT NULL CHECK(array_ndims(passes)=1 AND array_lower(passes,1)=1 AND cardinality(passes)=5 AND array_position(passes,NULL) IS NULL AND 0<=ALL(passes) AND passes[1]<=totals[1] AND passes[2]<=totals[2] AND passes[3]<=totals[3] AND passes[4]<=totals[4] AND passes[5]<=totals[5]),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(namespace,bucket)
 )`);
 await c.query('REVOKE ALL ON public.workspace_evaluations FROM PUBLIC');
 await c.query('ALTER TABLE public.workspace_evaluations ENABLE ROW LEVEL SECURITY');
 await c.query('ALTER TABLE public.workspace_evaluations FORCE ROW LEVEL SECURITY');
 await c.query(`DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='workspace_evaluations' AND policyname='evaluation_allow_v1') THEN
 CREATE POLICY evaluation_allow_v1 ON public.workspace_evaluations USING(true) WITH CHECK(true);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='workspace_evaluations' AND policyname='evaluation_scope_v1') THEN
 CREATE POLICY evaluation_scope_v1 ON public.workspace_evaluations AS RESTRICTIVE USING(namespace=current_setting('slack_agent.evaluation_namespace',true)) WITH CHECK(namespace=current_setting('slack_agent.evaluation_namespace',true));
 END IF;
 END $$`);
}
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const projection='suite,dataset_hash,catalog_revision,totals,passes,recorded_at';
function normalized(r){
 if(!r||typeof r.suite!=='string'||!/^contracts[.]v[0-9]{1,4}$/.test(r.suite)||!hashValid(r.dataset_hash,64)||!hashValid(r.catalog_revision,40)||!validCounts(r.totals,r.passes)||!(r.recorded_at instanceof Date)||!Number.isFinite(r.recorded_at.getTime()))throw Error('Evaluation evidence unavailable');
 return {version:r.suite,datasetHash:r.dataset_hash,catalogRevision:r.catalog_revision,recordedAt:r.recorded_at.toISOString(),categories:CATEGORY_NAMES.map((category,i)=>({category,total:r.totals[i],passed:r.passes[i]}))};
}
export function createEvaluationStore(pool){
 async function transaction(scope,work){
  if(!scopeValid(scope))throw Error('Evaluation scope unavailable');
  const c=await pool.connect();let committed=false;
  try{
   await q(c,'BEGIN');await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await q(c,"SELECT set_config('slack_agent.evaluation_namespace',$1,true)",[scope]);
   const result=await work(c);await q(c,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 return {
  list:scope=>transaction(scope,async c=>(await q(c,`SELECT ${projection} FROM public.workspace_evaluations WHERE namespace=$1 AND recorded_at>=clock_timestamp()-INTERVAL '30 days' ORDER BY recorded_at DESC LIMIT 10`,[scope])).rows.map(normalized)),
  record:scope=>transaction(scope,async c=>{
   await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-evaluation-v1'))");
   const prior=(await q(c,`SELECT ${projection} FROM public.workspace_evaluations WHERE namespace=$1 AND recorded_at>clock_timestamp()-INTERVAL '60 minutes' ORDER BY recorded_at DESC LIMIT 1`,[scope])).rows[0];
   if(prior)return {status:'cooldown',summary:normalized(prior)};
   // Remove only this scope's expired/excess summaries, never other records.
   await q(c,"DELETE FROM public.workspace_evaluations WHERE namespace=$1 AND recorded_at<clock_timestamp()-INTERVAL '30 days'",[scope]);
   await q(c,"DELETE FROM public.workspace_evaluations WHERE namespace=$1 AND slot IN (SELECT slot FROM public.workspace_evaluations WHERE namespace=$1 ORDER BY recorded_at DESC,slot DESC OFFSET 9)",[scope]);
   const report=evaluateAgent(),passes=report.categories.map(x=>x.passed);
   if(!validCounts(CATEGORY_TOTALS,passes))throw Error('Invalid suite result');
   const r=await q(c,`INSERT INTO public.workspace_evaluations(slot,namespace,bucket,suite,dataset_hash,catalog_revision,totals,passes)
    SELECT n,$1,floor(extract(epoch from clock_timestamp())/3600)::bigint,$2,$3,$4,$5,$6
    FROM generate_series(1,100) n WHERE NOT EXISTS(SELECT 1 FROM public.workspace_evaluations x WHERE x.slot=n)
    ORDER BY n LIMIT 1 ON CONFLICT DO NOTHING RETURNING ${projection}`,[scope,SUITE_VERSION,DATASET_HASH,CATALOG_REVISION,CATEGORY_TOTALS,passes]);
   return r.rowCount===1?{status:'recorded',summary:normalized(r.rows[0])}:{status:'capacity'};
  })
 };
}
export function registerEvaluationRoutes(app,agent,auth,jsonParser,env=process.env){
 const store=agent.evaluationStore??createEvaluationStore(agent.pool),{scope,fail,gate,readGate,mutation}=workflowRequestGuards(agent,jsonParser,env);
 let active=false;
 app.get('/knowledge/evaluations',readGate,auth,gate,async(req,res)=>{
  try{const history=await store.list(req.workflowScope);return scope()===req.workflowScope?res.json({history}):fail(res,503);}catch{return fail(res,503);}
 });
 app.post('/knowledge/evaluations',mutation,auth,gate,async(req,res)=>{
  if(!req.body||Array.isArray(req.body)||Object.keys(req.body).length!==1||req.body.action!=='run')return fail(res,400);
  if(active)return fail(res,429);if(scope()!==req.workflowScope)return fail(res,503);active=true;
  try{const result=await store.record(req.workflowScope);if(scope()!==req.workflowScope)return fail(res,503);return res.status(result.status==='recorded'?201:result.status==='cooldown'?200:409).json(result);}catch{return fail(res,503);}finally{active=false;}
 });
}
