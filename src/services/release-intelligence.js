import { isOperator } from './safety.service.js';
import { isVerifiedPrivateChannel } from './private-channel.js';

const REPO='Vijay07012006/SLACK_AI_AGENT';
const API='https://api.github.com/repos/'+REPO;
const PUBLIC='https://github.com/'+REPO;
const SHA=/^[a-f0-9]{40}$/;
const MAX_BYTES=256*1024;
const COOLDOWN=300_000;
const TIMEOUT=8_000;
const MAX_AGE=24*60*60*1000;
const statuses=new Set(['queued','in_progress','completed','requested','waiting','pending']);
const conclusions=new Set(['success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure']);
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)?Date.parse(value):NaN;

async function readJson(fetcher,url,signal){
  const response=await fetcher(url,{method:'GET',redirect:'error',signal,
    headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2026-03-10','User-Agent':'SLACK_AI_AGENT-release-intelligence'}});
  if(response.status===403||response.status===429){await response.body?.cancel();return {status:'rate_limited'};}
  if(response.status!==200||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??'')){
    await response.body?.cancel();return {status:'unavailable'};
  }
  const reader=response.body?.getReader();
  if(!reader)return {status:'unavailable'};
  let size=0;const parts=[];
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>MAX_BYTES){await reader.cancel();return {status:'unavailable'};}
      parts.push(Buffer.from(value));
    }
    return {status:'ok',data:JSON.parse(Buffer.concat(parts).toString('utf8'))};
  } finally {reader.releaseLock();}
}

function matchRun(data,sha,now){
  if(!Array.isArray(data?.workflow_runs)||data.workflow_runs.length>5||data.total_count!==data.workflow_runs.length)return {status:'unavailable'};
  const candidates=data.workflow_runs.filter(run=>run?.name==='Engineering verification'&&run.event==='push'&&
    run.head_branch==='main'&&run.head_sha===sha&&run.repository?.full_name===REPO&&run.head_repository?.full_name===REPO);
  if(!candidates.length)return {status:'missing'};
  if(candidates.some(r=>!Number.isSafeInteger(r.id)||r.id<=0||!Number.isFinite(date(r.created_at))||!Number.isFinite(date(r.updated_at))))return {status:'unavailable'};
  candidates.sort((a,b)=>date(b.created_at)-date(a.created_at)||b.id-a.id);
  const run=candidates[0],created=date(run.created_at),updated=date(run.updated_at);
  if(created>now||updated>now||updated<created||!statuses.has(run.status))return {status:'unavailable'};
  if(now-updated>MAX_AGE||run.conclusion==='stale')return {status:'stale'};
  if(run.status==='completed'&&!conclusions.has(run.conclusion)||run.status!=='completed'&&run.conclusion!==null)return {status:'unavailable'};
  return {status:'found',sha,runId:run.id,runStatus:run.status,conclusion:run.conclusion};
}

// A single production instance owns a process-wide flight/cooldown. Injectable
// dependencies exist solely for deterministic offline tests.
export function createReleaseIntelligence({fetcher=(...args)=>globalThis.fetch(...args),now=Date.now,monotonic=()=>performance.now()}={}){
  let inFlight=false,lastStart=-Infinity;
  return async (client,{userId,channelId,text,ready,stopping},env=process.env)=>{
    if(env.OPERATIONS_QA_ENABLED!=='true'||!isOperator(userId,channelId,env)||! /^[CG][A-Z0-9]+$/.test(channelId??''))return {status:'denied'};
    if(text!=='release')return {status:'invalid'};
    if(ready!==true||stopping)return {status:'unavailable'};
    const start=monotonic();
    if(inFlight||start-lastStart<COOLDOWN)return {status:'cooldown'};
    // Reserve before metadata lookup, including denied/failing lookups; never retry.
    inFlight=true;lastStart=start;
    try{
      const info=await client.conversations.info({channel:channelId});
      if(!isVerifiedPrivateChannel(info,channelId)||info.channel.name!=='agent-operations')return {status:'denied'};
      const signal=AbortSignal.timeout(TIMEOUT);
      const ref=await readJson(fetcher,API+'/git/ref/heads/main',signal);
      if(ref.status!=='ok')return {status:ref.status};
      const sha=ref.data?.object?.sha;
      if(ref.data?.ref!=='refs/heads/main'||ref.data?.object?.type!=='commit'||typeof sha!=='string'||!SHA.test(sha))return {status:'unavailable'};
      const runs=await readJson(fetcher,API+'/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha='+sha+'&per_page=5',signal);
      if(runs.status!=='ok')return {status:runs.status};
      const result=matchRun(runs.data,sha,now());
      if(result.status!=='found')return result;
      const configured=env.RENDER_GIT_COMMIT;
      return {...result,processRevision:typeof configured==='string'&&SHA.test(configured)?configured===sha?'matches':'differs':'unknown'};
    }catch{return {status:'unavailable'};}
    finally{inFlight=false;}
  };
}
export const releaseIntelligence=createReleaseIntelligence();

export function releaseIntelligenceResponse(result){
  const common={unfurl_links:false,unfurl_media:false};
  const messages={
    denied:'Release intelligence is disabled or not authorized in this channel.',
    invalid:'Use /analyze release with no arguments.',
    unavailable:'Release evidence unavailable or invalid. No conclusion was drawn.',
    rate_limited:'GitHub availability or public API rate limit prevented verification. No conclusion was drawn; no automatic retry.',
    cooldown:'Release intelligence cooldown: try again in five minutes.',
    missing:'No matching Engineering verification main-push run was found for the observed main revision. Release evidence is unknown.',
    stale:'Matching CI evidence is stale (older than 24 hours or marked stale). No current release conclusion was drawn.'
  };
  if(result?.status==='found'&&typeof result.sha==='string'&&SHA.test(result.sha)&&Number.isSafeInteger(result.runId)&&result.runId>0&&
    statuses.has(result.runStatus)&&(result.runStatus==='completed'?conclusions.has(result.conclusion):result.conclusion===null)){
    const revisions={matches:'matches observed main',differs:'differs from observed main',unknown:'unknown'};
    const revision=Object.hasOwn(revisions,result.processRevision)?revisions[result.processRevision]:'unknown';
    const ci=result.runStatus==='completed'?result.conclusion:result.runStatus;
    return {...common,text:'Public GitHub release evidence (point-in-time).\n'+
      'Observed main revision: '+result.sha+'\nEngineering verification: '+ci+'\n'+
      'Process revision configuration: '+(revision??'unknown')+'\n'+
      'CI is not proof of a live deployment, health, provider delivery or successful production checks. No actions performed.\n'+
      '<'+PUBLIC+'/commit/'+result.sha+'|Observed commit> · <'+PUBLIC+'/actions/runs/'+result.runId+'|Matching CI run>'};
  }
  return {...common,text:Object.hasOwn(messages,result?.status)?messages[result.status]:messages.unavailable};
}
