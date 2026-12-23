import {createHmac,timingSafeEqual} from 'node:crypto';
import {activeWorkspaceNamespace} from './workspace-preferences.js';
import {hasDuplicateHeader} from './safety.service.js';
import {privateHeaders} from './dashboard-http-auth.js';

export const RELEASE_REPOSITORY='Vijay07012006/SLACK_AI_AGENT';
const REPO_ID=1286910164,WORKFLOW_ID=464368925,MAX_AGE=24*60*60*1000,FUTURE_SKEW=5*60*1000;
const SHA=/^[a-f0-9]{40}$/,SCOPE=/^[a-f0-9]{64}$/,DELIVERY=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const conclusions=new Set(['success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure']);
const exact=(value,pattern,length)=>typeof value==='string'&&value.length===length&&pattern.test(value);
const integer=(v,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>0&&v<=max;
const date=v=>typeof v==='string'&&v.length===20&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v.slice(0,-1)+'.000Z'?Date.parse(v):NaN;
export const releaseEventConfig=env=>{
 if(env.GITHUB_WEBHOOK_ENABLED!=='true')return null;
 const secret=env.GITHUB_WEBHOOK_SECRET;
 if(typeof secret!=='string'||secret.length<43||secret.length>128||! /^[A-Za-z0-9_-]+$/.test(secret)||secret.trim()!==secret||
   Buffer.from(secret,'base64url').toString('base64url')!==secret||
   [env.DASHBOARD_TOKEN,env.DASHBOARD_VIEWER_TOKEN,env.SLACK_SIGNING_SECRET,env.SLACK_BOT_TOKEN,env.SLACK_APP_TOKEN,env.GROQ_API_KEY].includes(secret))return null;
 return {secret};
};
export function validReleaseSignature(raw,secret,signature){
 if(!Buffer.isBuffer(raw)||raw.length===0||raw.length>262144||typeof secret!=='string'||!exact(signature,/^sha256=[a-f0-9]{64}$/,71))return false;
 return timingSafeEqual(createHmac('sha256',secret).update(raw).digest(),Buffer.from(signature.slice(7),'hex'));
}
function repository(value){return value?.id===REPO_ID&&value.full_name===RELEASE_REPOSITORY&&value.private===false;}
function validRecord(x,now){
 const at=date(x?.updatedAt);
 return exact(x?.deliveryId,DELIVERY,36)&&integer(x.runId)&&integer(x.attempt,1000)&&exact(x.sha,SHA,40)&&conclusions.has(x.conclusion)&&Number.isFinite(at)&&at>=now-MAX_AGE&&at<=now+FUTURE_SKEW;
}
// The event header and delivery ID are not signed. Only the authenticated
// body can establish the event type/identity; the run/attempt fence is durable.
export function parseReleaseDelivery(raw,event,deliveryId,now=Date.now()){
 if(!Buffer.isBuffer(raw)||raw.length>262144||!exact(deliveryId,DELIVERY,36))return {status:'invalid'};
 let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}catch{return {status:'invalid'};}
 if(!repository(payload?.repository))return {status:'ignored'};
 if(event==='ping'&&typeof payload.zen==='string'&&integer(payload.hook_id)&&!Object.hasOwn(payload,'workflow_run'))return {status:'ignored'};
 if(event!=='workflow_run'||payload.action!=='completed')return {status:'ignored'};
 const r=payload.workflow_run;
 if(!r||r.workflow_id!==WORKFLOW_ID||r.name!=='Engineering verification'||r.head_branch!=='main'||r.event!=='push'||r.status!=='completed'||!repository(r.repository)||!repository(r.head_repository))return {status:'ignored'};
 // Top-level workflow metadata, when present, must agree with the run.
 if(payload.workflow!==undefined&&(payload.workflow?.id!==WORKFLOW_ID||payload.workflow?.path!=='.github/workflows/ci.yml'))return {status:'invalid'};
 const created=date(r.created_at),updated=date(r.updated_at);
 const record={deliveryId,runId:r.id,attempt:r.run_attempt,sha:r.head_sha,conclusion:r.conclusion,updatedAt:r.updated_at};
 if(!Number.isFinite(created)||!Number.isFinite(updated)||created>updated||!validRecord(record,now))return {status:'invalid'};
 return {status:'accepted',record};
}

export async function initGithubReleaseEvents(client){
 await client.query(`CREATE TABLE IF NOT EXISTS public.github_release_events (
  slot SMALLINT PRIMARY KEY CHECK(slot BETWEEN 1 AND 500),
  namespace CHAR(64) NOT NULL CHECK(namespace ~ '^[a-f0-9]{64}$'),
  delivery_id UUID NOT NULL UNIQUE,
  run_id BIGINT NOT NULL CHECK(run_id BETWEEN 1 AND 9007199254740991),
  attempt SMALLINT NOT NULL CHECK(attempt BETWEEN 1 AND 1000),
  head_sha CHAR(40) NOT NULL CHECK(head_sha ~ '^[a-f0-9]{40}$'),
  conclusion TEXT NOT NULL CHECK(conclusion IN ('success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure')),
  updated_at TIMESTAMPTZ NOT NULL, received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(run_id,attempt)
 )`);
 await client.query('REVOKE ALL ON public.github_release_events FROM PUBLIC');
 await client.query('ALTER TABLE public.github_release_events ENABLE ROW LEVEL SECURITY');
 await client.query('ALTER TABLE public.github_release_events FORCE ROW LEVEL SECURITY');
 await client.query(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='github_release_events' AND policyname='github_release_allow_v1') THEN
   CREATE POLICY github_release_allow_v1 ON public.github_release_events USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='github_release_events' AND policyname='github_release_scope_v1') THEN
   CREATE POLICY github_release_scope_v1 ON public.github_release_events AS RESTRICTIVE
   USING(namespace=current_setting('slack_agent.github_release_namespace',true))
   WITH CHECK(namespace=current_setting('slack_agent.github_release_namespace',true));
  END IF;
 END $$`);
}
const query=(client,text,values=[])=>client.query({text,values,query_timeout:3000});
export function createGithubReleaseStore(pool){
 async function transaction(scope,work){
  if(!exact(scope,SCOPE,64))throw Error('Release evidence unavailable');
  const c=await pool.connect();let committed=false;
  try{
   await query(c,'BEGIN');await query(c,"SET LOCAL statement_timeout='3s'");await query(c,"SET LOCAL lock_timeout='2s'");
   await query(c,"SELECT set_config('slack_agent.github_release_namespace',$1,true)",[scope]);
   const result=await work(c);await query(c,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await query(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 return {async record(scope,record){
  if(!validRecord(record,Date.now()))return 'invalid';
  return transaction(scope,async c=>{
   // Fixed global lock and fixed slots bound all namespaces collectively,
   // even when RLS hides an occupied slot. Never evict a still-fresh fence.
   await query(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-github-release-v1'))");
   const fresh=await query(c,"SELECT $1::timestamptz BETWEEN clock_timestamp()-INTERVAL '24 hours' AND clock_timestamp()+INTERVAL '5 minutes' AS fresh",[record.updatedAt]);
   if(fresh.rows[0]?.fresh!==true)return 'invalid';
   await query(c,"DELETE FROM public.github_release_events WHERE updated_at<clock_timestamp()-INTERVAL '7 days'");
   const existing=await query(c,"SELECT delivery_id,run_id,attempt,head_sha,conclusion,updated_at FROM public.github_release_events WHERE namespace=$1 AND (delivery_id=$2 OR (run_id=$3 AND attempt=$4))",[scope,record.deliveryId,record.runId,record.attempt]);
   if(existing.rows.length){
    const match=existing.rows.length===1&&Number(existing.rows[0].run_id)===record.runId&&existing.rows[0].attempt===record.attempt&&existing.rows[0].head_sha===record.sha&&existing.rows[0].conclusion===record.conclusion;
    // Run/attempt is immutable; a different signed completion for the same
    // attempt is not silently overwritten. Timestamp may differ on redelivery.
    return match?'duplicate':'conflict';
   }
   const r=await query(c,`INSERT INTO public.github_release_events(slot,namespace,delivery_id,run_id,attempt,head_sha,conclusion,updated_at)
     SELECT n,$1,$2,$3,$4,$5,$6,$7 FROM generate_series(1,500) n
     WHERE NOT EXISTS(SELECT 1 FROM public.github_release_events e WHERE e.slot=n)
     ORDER BY n LIMIT 1 ON CONFLICT DO NOTHING RETURNING slot`,[scope,record.deliveryId,record.runId,record.attempt,record.sha,record.conclusion,record.updatedAt]);
   return r.rowCount===1?'stored':'capacity_or_conflict';
  });
 }};
}
export async function readGithubReleaseEvidence(client,scope){
 if(!exact(scope,SCOPE,64))return [];
 // Called only within the authenticated dashboard's read-only transaction.
 await query(client,"SELECT set_config('slack_agent.github_release_namespace',$1,true)",[scope]);
 const r=await query(client,`SELECT run_id,attempt,head_sha,conclusion,updated_at,received_at FROM public.github_release_events
  WHERE namespace=$1 AND updated_at>=clock_timestamp()-INTERVAL '7 days' ORDER BY updated_at DESC,run_id DESC,attempt DESC LIMIT 10`,[scope]);
 return r.rows.flatMap(x=>{
  const runId=Number(x.run_id),updated=x.updated_at instanceof Date?x.updated_at.toISOString():null,received=x.received_at instanceof Date?x.received_at.toISOString():null;
  return integer(runId)&&integer(x.attempt,1000)&&exact(x.head_sha,SHA,40)&&conclusions.has(x.conclusion)&&updated&&received?
   [{runId,attempt:x.attempt,sha:x.head_sha,conclusion:x.conclusion,updatedAt:updated,receivedAt:received}]:[];
 });
}
export function githubReleaseScope(agent,env=process.env){return releaseEventConfig(env)?activeWorkspaceNamespace(agent,env):null;}
export function registerGithubReleaseWebhook(app,agent,rawParser,env=process.env){
 const store=agent.githubReleaseStore??createGithubReleaseStore(agent.pool);
 let inFlight=0;
 const fail=(res,status)=>privateHeaders(res).status(status).end();
 app.post('/webhooks/github-release',(req,res,next)=>{
  privateHeaders(res);
  const scope=githubReleaseScope(agent,env),config=releaseEventConfig(env);
  if(!scope||!config)return fail(res,404);
  if(Object.keys(req.query??{}).length||['x-hub-signature-256','x-github-event','x-github-delivery','content-type','content-encoding'].some(h=>hasDuplicateHeader(req,h))||
    req.get('content-encoding')!==undefined&&!/^identity$/i.test(req.get('content-encoding'))||!req.is('application/json'))return fail(res,400);
  const signature=req.get('x-hub-signature-256'),event=req.get('x-github-event'),deliveryId=req.get('x-github-delivery');
  if(!exact(signature,/^sha256=[a-f0-9]{64}$/,71)||!exact(deliveryId,DELIVERY,36)||!['ping','workflow_run'].includes(event))return fail(res,400);
  req.releaseScope=scope;req.releaseConfig=config;
  return rawParser(req,res,error=>error?fail(res,error.status===413?413:400):next());
 },async(req,res)=>{
  if(!validReleaseSignature(req.body,req.releaseConfig.secret,req.get('x-hub-signature-256')))return fail(res,401);
  const parsed=parseReleaseDelivery(req.body,req.get('x-github-event'),req.get('x-github-delivery'));
  if(parsed.status==='ignored')return fail(res,204);
  if(parsed.status!=='accepted')return fail(res,400);
  if(githubReleaseScope(agent,env)!==req.releaseScope||releaseEventConfig(env)?.secret!==req.releaseConfig.secret)return fail(res,503);
  if(inFlight>=4)return fail(res,503);
  inFlight++;
  try{
   const status=await store.record(req.releaseScope,parsed.record);
   return fail(res,status==='stored'?202:status==='duplicate'?200:status==='conflict'?409:status==='invalid'?400:503);
  }catch{return fail(res,503);}
  finally{inFlight--;}
 });
}
