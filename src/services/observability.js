import {activeWorkspaceNamespace} from './workspace-preferences.js';
// Bounded process-local instrumentation. No request/command payload or identity
// enters this module; only fixed route/operation classes, outcome and monotonic
// elapsed milliseconds. No log, exporter, timer, persistent data or provider.
export const METRIC_LABELS=Object.freeze([
 ['integration_check','Owner integration-check request'],['proposal_review','Owner plan decision request'],['workflow_execution','Owner workflow execution request'],
 ['slack_triage','Slack triage'],['slack_release','Slack release'],['slack_knowledge','Slack knowledge'],['slack_guide','Slack guide'],['slack_docs','Slack docs'],['slack_ask','Slack ask']
]);
const keys=new Set(METRIC_LABELS.map(([key])=>key)),outcomes=new Set(['handled','not_completed','error','aborted']);
const MINUTE=60000,WINDOW=60,MAX_COUNT=10000,MAX_LATENCY=120000;
const empty=()=>({handled:0,not_completed:0,error:0,aborted:0,count:0,sum:0,max:0,saturated:false,clamped:false});
const trackers=new WeakMap(),scopedTrackers=new WeakMap();
function add(a,b){
 for(const key of ['handled','not_completed','error','aborted','count','sum'])a[key]+=b[key];
 a.max=Math.max(a.max,b.max);a.saturated||=b.saturated;a.clamped||=b.clamped;
}
function display(a){return {handled:a.handled,notCompleted:a.not_completed,error:a.error,aborted:a.aborted,count:a.count,meanMs:a.count?Math.round(a.sum/a.count):null,maxMs:a.count?a.max:null,saturated:a.saturated,clamped:a.clamped};}
export function createObservability({clock=()=>performance.now()}={}){
 const started=clock(),slots=Array.from({length:WINDOW},()=>null);
 const minute=()=>Math.max(0,Math.floor((clock()-started)/MINUTE));
 function record(label,outcome,elapsed){
  if(!keys.has(label)||!outcomes.has(outcome)||typeof elapsed!=='number'||!Number.isFinite(elapsed)||elapsed<0)return false;
  const epoch=minute(),index=epoch%WINDOW;
  if(slots[index]?.epoch!==epoch)slots[index]={epoch,records:new Map()};
  const r=slots[index].records.get(label)??empty();slots[index].records.set(label,r);
  if(r.count>=MAX_COUNT){r.saturated=true;return false;}
  const ms=Math.min(MAX_LATENCY,Math.round(elapsed));r.clamped||=elapsed>MAX_LATENCY;
  r[outcome]++;r.count++;r.sum+=ms;r.max=Math.max(r.max,ms);return true;
 }
 function snapshot(){
  const end=minute();
  const build=length=>{
   const start=Math.max(0,end-length+1),totals=new Map(METRIC_LABELS.map(([label])=>[label,empty()])),all=empty(),series=[];
   // Fixed three-minute or twelve-minute chart groups; partial newest group
   // includes current minute. Pre-start bins are omitted, never fake zeros.
   const step=length===15?3:12;
   for(let groupStart=end-length+1;groupStart<=end;groupStart+=step){
    const groupEnd=Math.min(end,groupStart+step-1);if(groupEnd<0)continue;
    const aggregate=empty();
    for(let epoch=Math.max(0,groupStart);epoch<=groupEnd;epoch++){
     const slot=slots[epoch%WINDOW];if(slot?.epoch!==epoch)continue;
     for(const [label,r] of slot.records){add(totals.get(label),r);add(all,r);add(aggregate,r);}
    }
    series.push({fromMinute:end-Math.max(start,groupStart),toMinute:end-groupEnd,count:aggregate.count,saturated:aggregate.saturated});
   }
   return {minutes:length,observedMinutes:end-start+1,total:display(all),rows:METRIC_LABELS.map(([label])=>({label,...display(totals.get(label))})),series};
  };
  return {uptimeSeconds:Math.max(0,Math.floor((clock()-started)/1000)),windows:[build(15),build(60)]};
 }
 return {record,snapshot};
}
export function observabilityFor(agent){
 let tracker=trackers.get(agent);if(!tracker){tracker=createObservability();trackers.set(agent,tracker);}return tracker;
}
// A separate tracker is bound to the currently verified deployment namespace.
// Never copy old process-wide measurements into another scope. Only record
// operations whose start and completion share the same verified namespace.
export function scopedObservabilityFor(agent,scope,env=process.env){
 if(!scope||activeWorkspaceNamespace(agent,env)!==scope)return null;
 let scoped=scopedTrackers.get(agent);
 if(scoped?.scope!==scope){scoped={scope,tracker:createObservability()};scopedTrackers.set(agent,scoped);}
 return scoped.tracker;
}
export function recordScopedObservation(agent,scope,label,outcome,elapsed,env=process.env){
 const tracker=scopedObservabilityFor(agent,scope,env);
 return tracker?tracker.record(label,outcome,elapsed):false;
}
// No session/authorization failures are recorded. Only invoked AFTER existing
// owner auth and exact mutation gate; HTTP status class describes response, not
// whether a provider worked or a workflow executed.
export function observeOwnerMutation(agent,label){
 return (req,res,next)=>{
  if(req.dashboardRole!=='owner'||req.dashboardSession!==true||!keys.has(label))return next();
  const tracker=observabilityFor(agent),started=performance.now(),scope=activeWorkspaceNamespace(agent);let settled=false;
  if(scope)scopedObservabilityFor(agent,scope);
  const complete=aborted=>{
   if(settled)return;settled=true;
   const outcome=aborted?'aborted':res.statusCode>=500?'error':res.statusCode>=400?'not_completed':'handled';
   const elapsed=performance.now()-started;tracker.record(label,outcome,elapsed);
   if(scope)recordScopedObservation(agent,scope,label,outcome,elapsed);
  };
  res.once('finish',()=>complete(false));res.once('close',()=>complete(!res.writableFinished));next();
 };
}
const handled=new Set(['found','help','ranked']);
const notCompleted=new Set(['unsupported','invalid','cooldown','missing','stale','rate_limited','fallback','empty']);
const failed=new Set(['unavailable']);
// Never record denied channel/operator results. Unknown states abstain. The
// caller supplies only a status enum, never the result object or response text.
export function observeCommandResult(agent,label,status,started,{replyFailed=false,scope=null}={}){
 const outcome=handled.has(status)?'handled':notCompleted.has(status)?'not_completed':failed.has(status)?'error':null;
 if(!outcome)return false;
 const elapsed=performance.now()-started,finalOutcome=replyFailed?'error':outcome;
 if(scope)recordScopedObservation(agent,scope,label,finalOutcome,elapsed);
 return observabilityFor(agent).record(label,finalOutcome,elapsed);
}
