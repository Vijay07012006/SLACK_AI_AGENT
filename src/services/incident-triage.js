import {isOperator} from './safety.service.js';
import {isVerifiedPrivateChannel} from './private-channel.js';
import {INTEGRATION_HISTORY_LIMIT,PROVIDERS,readIntegrationHistory,normalizeHistory,latestCompleted,providerState} from '../dashboard/integration-history.js';

const FRESH_MS=24*60*60*1000;
const SOURCE='https://github.com/Vijay07012006/SLACK_AI_AGENT/blob/20aa50a93c634656dc85c638d0afb229f839c28b/docs/operations-runbook.md';
const guidance={
 database:'Review read-only database readiness and redacted hosting logs; do not change production data.',
 groq:'Review configured inference access and limits; use only fictional test inputs in a separately authorized check.',
 sheets:'Review configured service-account access and spreadsheet metadata; do not edit production CRM.',
 privateChannel:'Review exact private-channel membership and operator authorization; never broaden access.',
 slack:'Inspect the actual authorized Slack receipt and existing claim before considering another explicitly approved check.',
 email:'Inspect the authorized inbox and provider receipt before considering another explicitly approved check.'
};
const priorities={uncertain:1,failed:2,not_verified:3,not_configured:4,not_attempted:5,unknown:6};
const labels={uncertain:'uncertain',failed:'failed',not_verified:'not verified',not_configured:'not configured',not_attempted:'not attempted',unknown:'unreported',passed:'passed',verified:'verified',accepted:'accepted (receipt unverified)'};

// Only fixed enum/status data leaves this reducer. Older unresolved delivery
// evidence cannot be overwritten by a newer successful check.
export function summarizeTriage(raw,now=Date.now()){
 if(!Array.isArray(raw)||raw.length>INTEGRATION_HISTORY_LIMIT||!Number.isFinite(now))return {status:'unavailable'};
 if(!raw.length)return {status:'empty'};
 const rows=normalizeHistory(raw,now),pending=rows.filter(r=>r.stage==='pending').length;
 const invalid=rows.filter(r=>r.stage==='review'&&!r.finished).length;
 const latest=latestCompleted(rows);
 const unresolvedDelivery=['slack','email'].filter(key=>rows.some(r=>r.finished&&providerState(key,r.results[key])==='uncertain'));
 const providers=latest?PROVIDERS.map(([key])=>({key,state:providerState(key,latest.results[key])})):null;
 return {status:'found',pending,invalid,unresolvedDelivery,providers,freshness:latest?(now-latest.finished.getTime()>FRESH_MS?'stale':'recent'):'unknown'};
}

function bounded(promise,ms,onLate){
 let timer,expired=false;
 return Promise.race([Promise.resolve(promise).then(value=>{if(expired)onLate?.(value);return value;}),new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(new Error('deadline'));},ms);})]).finally(()=>clearTimeout(timer));
}
async function readOnlyHistory(pool,remaining){
 let client,committed=false;
 const timeLeft=()=>{const ms=remaining();if(ms<=0)throw Error('deadline');return ms;};
 try{
  const acquireMs=timeLeft();
  client=await bounded(pool.connect(),acquireMs,late=>late.release(true));
  const query=async text=>{
   const ms=timeLeft();
   return bounded(client.query({text,query_timeout:ms}),ms);
  };
  await query('BEGIN READ ONLY');
  await query("SET LOCAL statement_timeout = '2s'");
  const rows=await readIntegrationHistory({query:async text=>{
   const result=await query(text);
   if(!Array.isArray(result?.rows)||result.rows.length>INTEGRATION_HISTORY_LIMIT)throw Error('invalid history');
   return result;
  }});
  await query('COMMIT');committed=true;return rows;
 }finally{
  // A failed or timed-out connection is discarded, never returned in an open
  // transaction. A late pool acquisition is discarded by the separate guard.
  client?.release(!committed);
 }
}

export function createIncidentTriage({now=Date.now,monotonic=()=>performance.now()}={}){
 let inFlight=false,lastStart=-Infinity;
 return async (agent,{userId,channelId,text},env=process.env)=>{
  if(env.OPERATIONS_QA_ENABLED!=='true'||!isOperator(userId,channelId,env)||! /^[CG][A-Z0-9]+$/.test(channelId??''))return {status:'denied'};
  if(text!=='triage')return {status:'invalid'};
  if(agent?.ready!==true||agent.stopping||agent.readOnly!==false)return {status:'unavailable'};
  const start=monotonic();
  if(inFlight||start-lastStart<60_000)return {status:'cooldown'};
  inFlight=true;lastStart=start;
  try{
   const remaining=()=>Math.max(0,Math.ceil(8_000-(monotonic()-start)));
   const info=await bounded(agent.webClient.conversations.info({channel:channelId}),remaining());
   if(!isVerifiedPrivateChannel(info,channelId)||info.channel.name!=='agent-operations')return {status:'denied'};
   if(agent.ready!==true||agent.stopping||agent.readOnly!==false)return {status:'unavailable'};
   return summarizeTriage(await readOnlyHistory(agent.pool,remaining),now());
  }catch{return {status:'unavailable'};}
  finally{inFlight=false;}
 };
}
export const incidentTriage=createIncidentTriage();

export function incidentTriageResponse(result){
 const common={unfurl_links:false,unfurl_media:false};
 const messages={
 denied:'Incident triage is disabled or not authorized in this channel.',
 invalid:'Use /analyze triage with no arguments.',
 unavailable:'Diagnostic history is unavailable or not verified in this rollout. No diagnosis or action; review service readiness privately.',
 cooldown:'Incident triage cooldown: try again in one minute.',
 empty:'No durable integration-check claims recorded. Current provider state is unknown.'
 };
 const intro='Read-only incident triage · recorded status evidence, not a live diagnosis. ';
 const close='\nNo automatic retry, provider check or record change. Provider acceptance does not prove actual delivery.\n<'+SOURCE+'#incident-response|Reviewed incident runbook> · <'+SOURCE+'#durable-operator-provider-checks|Manual reconciliation>';
 if(result?.status==='empty')return {...common,text:intro+messages.empty+close};
 if(result?.status!=='found')return {...common,text:Object.hasOwn(messages,result?.status)?messages[result.status]:messages.unavailable};
 const advice=[];
 if(Number.isInteger(result.pending)&&result.pending>0&&result.pending<=INTEGRATION_HISTORY_LIMIT)advice.push('Pending claim(s): preserve uncertainty; inspect receipt/provider history before any repeat.');
 if(Array.isArray(result.unresolvedDelivery)&&result.unresolvedDelivery.some(key=>key==='slack'||key==='email'))advice.push('Uncertain delivery exists in recent history: '+['slack','email'].filter(key=>result.unresolvedDelivery.includes(key)).map(key=>guidance[key]).join(' '));
 if(Number.isInteger(result.invalid)&&result.invalid>0&&result.invalid<=INTEGRATION_HISTORY_LIMIT)advice.push('Malformed or unfinished evidence needs manual review; no provider outcome is inferred.');
 if(result.freshness==='stale')advice.push('Latest finished evidence is older than 24 hours; it cannot establish current health.');
 else if(result.freshness!=='recent')advice.push('No valid finished evidence; current provider status is unknown.');
 const providers=Array.isArray(result.providers)?PROVIDERS.map(([key,name])=>({key,name,state:providerState(key,result.providers.find(p=>p?.key===key)?.state)})):null;
 for(const p of (providers??[]).filter(p=>Object.hasOwn(priorities,p.state)).sort((a,b)=>priorities[a.state]-priorities[b.state])){
  advice.push(p.name+' — '+labels[p.state]+': '+guidance[p.key]);
 }
 const outcome=providers?'\nLatest finished claim (recorded only): '+providers.map(p=>p.name+': '+(p.key==='slack'&&p.state==='passed'?'accepted (receipt unverified)':labels[p.state])).join('; '):'';
 return {...common,text:intro+'At most 20 recent claims; not a complete audit or health monitor.'+outcome+'\nRecommended review order:\n'+
 (advice.length?advice.map((value,i)=>(i+1)+'. '+value).join('\n'):'No issue reported in the latest finished claim; verify actual receipts and current readiness independently.')+close};
}
