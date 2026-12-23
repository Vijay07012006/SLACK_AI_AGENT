import {escapeHTML as h} from '../services/safety.service.js';

export const INTEGRATION_HISTORY_LIMIT=20;
export const PROVIDERS=[
 ['database','PostgreSQL',['passed','failed','not_attempted']],
 ['groq','Groq',['passed','failed','not_attempted']],
 ['sheets','Sheets metadata',['passed','failed','not_configured','not_attempted']],
 ['privateChannel','Slack privacy',['verified','not_verified']],
 ['slack','Slack message',['passed','failed','uncertain','not_attempted']],
 ['email','Email',['accepted','failed','uncertain','not_configured','not_attempted']]
];
const statusLabels={
 passed:['Passed','success'],verified:['Verified','success'],accepted:['Accepted · receipt unverified','caution'],failed:['Failed','danger'],
 uncertain:['Delivery uncertain','caution'],not_configured:['Not configured','neutral'],not_attempted:['Not attempted','neutral'],not_verified:['Not verified','caution'],unknown:['Not reported','caution']
};
const statesByProvider=new Map(PROVIDERS.map(([key,_,values])=>[key,new Set(values)]));
// Projection deliberately returns only known status values; raw JSON, run IDs,
// response bodies, addresses, provider errors and payloads never enter the view.
const fixedStatusProjection=PROVIDERS.map(([key,_,values])=>`'${key}', CASE WHEN results->>'${key}' IN (${values.map(v=>`'${v}'`).join(',')}) THEN results->>'${key}' ELSE NULL END`).join(', ');
export const INTEGRATION_HISTORY_SQL=`SELECT started_at,finished_at,jsonb_build_object(${fixedStatusProjection}) AS results FROM operations_qa_runs WHERE run_id LIKE 'integration-check-%' ORDER BY started_at DESC, run_id DESC LIMIT ${INTEGRATION_HISTORY_LIMIT}`;
export async function readIntegrationHistory(client){
 const {rows}=await client.query(INTEGRATION_HISTORY_SQL);
 return Array.isArray(rows)?rows.slice(0,INTEGRATION_HISTORY_LIMIT):[];
}
export function providerState(key,value){
 return typeof value==='string'&&statesByProvider.get(key)?.has(value)?value:'unknown';
}
export function providerBadge(key,value){
 const state=providerState(key,value),label=key==='slack'&&state==='passed'?'Accepted · receipt unverified':statusLabels[state][0];
 return `<strong class="check-badge" data-tone="${key==='slack'&&state==='passed'?'caution':statusLabels[state][1]}">${label}</strong>`;
}
const timestampFormat=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'medium'});
function validDate(value){
 if(!(value instanceof Date)&&typeof value!=='string')return null;
 if(typeof value==='string'){
  const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if(!m)return null;
  const [y,mo,d,hh,mm,ss]=m.slice(1).map(Number),calendar=new Date(Date.UTC(y,mo-1,d));
  if(calendar.getUTCFullYear()!==y||calendar.getUTCMonth()!==mo-1||calendar.getUTCDate()!==d||hh>23||mm>59||ss>59)return null;
 }
 const date=new Date(value);return Number.isFinite(date.getTime())?date:null;
}
function duration(ms){
 if(!Number.isFinite(ms)||ms<0)return 'Unavailable';
 const seconds=Math.floor(ms/1000),days=Math.floor(seconds/86400),hours=Math.floor(seconds/3600)%24,minutes=Math.floor(seconds/60)%60,rest=seconds%60;
 if(days)return `${days}d ${hours}h`;if(hours)return `${hours}h ${minutes}m`;if(minutes)return `${minutes}m ${rest}s`;return seconds<1?'<1s':`${rest}s`;
}
export function normalizeHistory(rows,now=Date.now()){
 if(!Array.isArray(rows))return [];
 return rows.slice(0,INTEGRATION_HISTORY_LIMIT).map(raw=>{
  const started=validDate(raw?.started_at),finished=validDate(raw?.finished_at),isPending=raw?.finished_at==null&&started&&started.getTime()<=now;
  const validCompleted=!!(started&&finished&&finished>=started&&finished.getTime()<=now);
  const results=Object.fromEntries(PROVIDERS.map(([key])=>[key,validCompleted?providerState(key,raw?.results?.[key]):'unknown']));
  const complete=validCompleted&&PROVIDERS.every(([key])=>['passed','verified','accepted'].includes(results[key]));
  const stage=isPending?'pending':complete?'completed':'review';
  return {started,finished:validCompleted?finished:null,stage,results,duration:started&&(validCompleted||isPending)?duration((validCompleted?finished.getTime():now)-started.getTime()):'Unavailable'};
 });
}
export function latestCompleted(rows){
 return rows.filter(row=>row.finished).sort((a,b)=>b.finished.getTime()-a.finished.getTime())[0]??null;
}
function timeCell(date){return date?`<time datetime="${date.toISOString()}">${h(timestampFormat.format(date))}</time>`:'Time unavailable';}
export function renderIntegrationHistory(rows,{available=false}={}){
 const count=rows.length,stages={pending:['Claimed · pending','caution'],completed:['Completed · receipts unchecked','success'],review:['Needs review','caution']};
 const content=available&&count?rows.map((row,index)=>{
  const [stage,tone]=stages[row.stage]??stages.review;
  return `<tr class="audit-history-row" data-history-state="${row.stage}" data-history-index="${index}"><td>${timeCell(row.started)}</td><td><span class="check-badge" data-tone="${tone}">${stage}</span></td><td>${h(row.duration)}${row.stage==='pending'?' elapsed':''}</td>${PROVIDERS.map(([key])=>`<td>${providerBadge(key,row.results[key])}</td>`).join('')}</tr>`;
 }).join(''):'';
 const groups=[['all','All claims',count],['completed','Recorded',rows.filter(r=>r.stage==='completed').length],['pending','Pending',rows.filter(r=>r.stage==='pending').length],['review','Needs review',rows.filter(r=>r.stage==='review').length]];
 const summary=available&&count?`<div class="history-summary" aria-label="Filter by recorded claim state">${groups.map(([state,label,total])=>`<button type="button" class="history-stat" data-history-filter="${state}" aria-pressed="${state==='all'}" disabled><span>${label}</span><strong>${total}</strong></button>`).join('')}</div>
 <div class="history-timeline"><div class="timeline-heading"><h3>Claim timeline</h3><span class="muted">Newest first · select a claim</span></div><div class="timeline-track" aria-label="Recent claims in recorded order">${rows.map((row,index)=>{const [stage]=stages[row.stage]??stages.review;return `<button type="button" class="timeline-claim" data-history-index="${index}" data-history-state="${row.stage}" aria-pressed="false" aria-label="${h('Claim '+(index+1)+': '+stage+', '+(row.started?timestampFormat.format(row.started)+' IST':'time unavailable'))}" disabled><span class="timeline-number">${index+1}</span><span class="timeline-glyph" aria-hidden="true">${row.stage==='completed'?'✓':row.stage==='pending'?'…':'!'}</span></button>`;}).join('')}</div><div class="timeline-legend"><span><strong>✓</strong> Recorded</span><span><strong>…</strong> Pending</span><span><strong>!</strong> Needs review</span></div><p id="history-selection" class="timeline-selection" role="status" aria-live="polite">Select a visible claim to inspect its recorded timestamp and outcomes below. No action is taken.</p></div>`:'';
 return `<section class="panel audit-history-panel" id="audit-history" aria-label="Integration check history"><div class="panel-head"><div><p class="eyebrow">AUDIT &amp; RECONCILIATION</p><h2>Owner integration-check history</h2><p class="muted">Latest 20 claims by start time (newest first); not a complete audit export. Synthetic QA remains separate.</p></div><span class="tag">Read-only</span></div><div class="history-toolbar"><label for="history-filter">Show <select id="history-filter" disabled><option value="all">All recent claims</option><option value="pending">Claimed · pending</option><option value="completed">Completed</option><option value="review">Needs review</option></select></label><span class="tag" id="history-count" role="status" aria-live="polite">${count} of ${count} shown</span></div><div id="audit-history-data" data-history-available="${available}" data-timeline="true">${summary}${available&&count?`<p class="history-scroll-hint">Scroll the table horizontally to inspect all provider outcomes.</p><div class="table-scroll audit-table-wrap" role="region" aria-label="Recent owner integration checks" tabindex="0"><table class="audit-table"><caption class="sr-only">Recent check claims, start time in India Standard Time, state, elapsed duration and status-only provider outcomes</caption><thead><tr><th scope="col">Started · IST</th><th scope="col">Recorded state</th><th scope="col">Duration</th>${PROVIDERS.map(([,name])=>`<th scope="col">${name}</th>`).join('')}</tr></thead><tbody>${content}<tr id="history-no-match" hidden><td colspan="9"><div class="empty-state"><strong>No matching claims</strong><span>Choose a different history filter.</span></div></td></tr></tbody></table></div>`:`<div class="history-empty"><strong>${available?'No integration-check claims recorded':'History unavailable in this rollout mode'}</strong><span>${available?'New explicitly triggered checks will appear here.':'Read-only/legacy rollout does not query the audit table.'}</span></div>`}</div><aside class="reconcile-note"><strong>Manual reconciliation only</strong><p>For pending, uncertain or unverified outcomes, compare the recorded start time with actual Slack and email receipts and provider history. A completed row records the check result, not recipient delivery. Do not retry an uncertain send automatically; investigate the existing claim first. This history cannot resend, clear, edit or reconcile records.</p></aside></section>`;
}
