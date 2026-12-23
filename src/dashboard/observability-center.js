import {escapeHTML as h} from '../services/safety.service.js';
import {METRIC_LABELS} from '../services/observability.js';
import {INTEGRATION_HISTORY_LIMIT,latestCompleted,PROVIDERS,providerState} from './integration-history.js';

const nf=new Intl.NumberFormat('en-IN'),df=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'});
const n=(value,max=6000000)=>Number.isSafeInteger(value)&&value>=0&&value<=max?value:null;
const fmt=value=>value===null?'Unavailable':nf.format(value);
const ms=value=>value===null?'—':value<1000?nf.format(value)+' ms':(value/1000).toFixed(2)+' s';
function safeMetric(raw){
 const result={count:n(raw?.count),handled:n(raw?.handled),notCompleted:n(raw?.notCompleted),error:n(raw?.error),aborted:n(raw?.aborted),meanMs:n(raw?.meanMs,120000),maxMs:n(raw?.maxMs,120000),saturated:raw?.saturated===true,clamped:raw?.clamped===true};
 if([result.count,result.handled,result.notCompleted,result.error,result.aborted].some(v=>v===null)||result.handled+result.notCompleted+result.error+result.aborted!==result.count||
    (result.count>0&&(result.meanMs===null||result.maxMs===null||result.meanMs>result.maxMs)))return null;
 if(!result.count){result.meanMs=null;result.maxMs=null;}return result;
}
const safeDate=(d,now)=>d instanceof Date&&Number.isFinite(d.getTime())&&d.getTime()<=now;
function windowView(snapshot,minutes){
 const raw=Array.isArray(snapshot?.windows)?snapshot.windows.find(w=>w?.minutes===minutes):null;
 const total=safeMetric(raw?.total),observed=n(raw?.observedMinutes,minutes);
 const rows=METRIC_LABELS.map(([key,label])=>({label,metric:safeMetric(Array.isArray(raw?.rows)?raw.rows.find(row=>row?.label===key):undefined)}));
 const series=Array.isArray(raw?.series)?raw.series.slice(0,5).map(b=>({from:n(b?.fromMinute,minutes-1),to:n(b?.toMinute,minutes-1),count:n(b?.count),saturated:b?.saturated===true})).filter(b=>b.from!==null&&b.to!==null&&b.from>=b.to&&b.count!==null):[];
 const valid=total&&observed!==null&&observed>0&&rows.every(r=>r.metric)&&rows.reduce((sum,r)=>sum+r.metric.count,0)===total.count&&series.reduce((sum,b)=>sum+b.count,0)===total.count;
 const prefix=`<div class="observation-window" data-observation-window="${minutes}"${minutes===15?' hidden':''}>`;
 if(!valid)return prefix+'<p class="history-empty">Process metrics unavailable. No activity is inferred.</p></div>';
 const summary=`<div class="observation-summary"><div><span>Samples</span><strong>${fmt(total.count)}</strong></div><div><span>Handled</span><strong>${fmt(total.handled)}</strong></div><div><span>Not completed</span><strong>${fmt(total.notCompleted)}</strong></div><div><span>Errors / interrupted</span><strong>${fmt(total.error+total.aborted)}</strong></div><div><span>Mean latency</span><strong>${ms(total.meanMs)}</strong></div><div><span>Maximum latency</span><strong>${ms(total.maxMs)}</strong></div></div>`;
 const max=Math.max(1,...series.map(b=>b.count));
 const chart=total.count?`<div class="observation-bars" aria-label="Observed operation counts by relative minute range">${series.map(b=>`<div class="observation-bar"><span>${b.from===b.to?b.from===0?'Current minute':b.from+' min ago':b.from+'–'+b.to+' min ago'}</span><meter min="0" max="${max}" value="${b.count}" aria-label="${b.count} observed samples"></meter><strong>${fmt(b.count)}${b.saturated?' +':''}</strong></div>`).join('')}</div>`:'<p class="history-empty">No authorized operation samples in this window. No latency is inferred.</p>';
 return prefix+`<p class="muted observation-period">Last ${minutes} minute buckets · ${observed} observed since instrumentation started (current minute may be partial). ${total.saturated?'Sample cap reached; counts are lower bounds. ':''}${total.clamped?'Latency above 120 seconds is capped. ':''}</p>${summary}${total.error||total.aborted?'<p class="muted observation-note">Review redacted host logs and the existing workflow/diagnostic ledger for failed or interrupted allowed operations. Do not assume provider failure or retry automatically.</p>':''}
 <article class="observation-card"><h3>Observed request and command volume</h3>${chart}</article>
 <article class="observation-card"><h3>Operation breakdown</h3><p class="muted">Handled means response returned, not a successful provider or diagnosis. No sample = no latency.</p><p class="observation-scroll-hint">Scroll horizontally to inspect all outcome and latency columns.</p><div class="table-scroll observation-table-wrap" role="region" aria-label="Process operation metrics" tabindex="0"><table class="observation-table"><caption class="sr-only">Fixed operation class, sample and outcome counts, mean and maximum latency</caption><thead><tr><th scope="col">Operation</th><th scope="col">Samples</th><th scope="col">Handled</th><th scope="col">Not completed</th><th scope="col">Error</th><th scope="col">Interrupted</th><th scope="col">Mean</th><th scope="col">Max</th></tr></thead><tbody>${rows.map(({label,metric:m})=>`<tr><th scope="row">${h(label)}</th><td>${fmt(m.count)}</td><td>${fmt(m.handled)}</td><td>${fmt(m.notCompleted)}</td><td>${fmt(m.error)}</td><td>${fmt(m.aborted)}</td><td>${ms(m.meanMs)}</td><td>${ms(m.maxMs)}</td></tr>`).join('')}</tbody></table></div></article></div>`;
}
function recordedHistory(history,available,now){
 const rows=available&&Array.isArray(history)?history.slice(0,INTEGRATION_HISTORY_LIMIT):[];
 const pending=rows.filter(r=>r?.stage==='pending').length,review=rows.filter(r=>r?.stage==='review').length;
 const finished=rows.filter(r=>safeDate(r?.started,now)&&safeDate(r?.finished,now)&&r.finished>=r.started);
 const latest=latestCompleted(finished);
 const stale=latest&&now-latest.finished.getTime()>86400000;
 const uncertain=finished.some(r=>['slack','email'].some(key=>providerState(key,r.results?.[key])==='uncertain'));
 const failures=latest?PROVIDERS.filter(([key])=>providerState(key,latest.results?.[key])==='failed').length:0;
 const recent=finished.slice().sort((a,b)=>b.finished-a.finished).slice(0,8).reverse().map(r=>({time:df.format(r.finished)+' IST',elapsed:r.finished-r.started,state:r.stage==='completed'?'Recorded · receipts unchecked':'Needs review'}));
 const max=Math.max(1,...recent.map(r=>r.elapsed));
 const issues=[];
 if(pending)issues.push(['Pending claims',pending+' recent claim'+(pending===1?' is':'s are')+' pending. Preserve uncertainty; inspect receipts/provider history before another separately confirmed check.']);
 if(uncertain)issues.push(['Uncertain delivery','Recent recorded Slack/email delivery remains uncertain. Inspect actual authorized receipt; never retry automatically.']);
 if(failures)issues.push(['Reported provider failures',failures+' failures in the latest finished claim. Review redacted logs and relevant configuration.']);
 if(review)issues.push(['Needs review',review+' recent claim'+(review===1?' requires':'s require')+' review; failed, missing or unconfigured evidence is not proof of provider health.']);
 if(!available)issues.push(['History unavailable','Audit history is unavailable in this rollout. Do not claim current provider status.']);
 else if(!latest)issues.push(['No finished evidence','No valid finished claim. Do not infer current provider health.']);
 else if(stale)issues.push(['Stale evidence','Last valid finish older than 24 hours. Review existing evidence manually; this is not a retry instruction.']);
 if(!issues.length)issues.push(['No issue reported in recent claims','Recorded claims do not establish current health or recipient delivery. Inspect actual receipts and readiness separately.']);
 return `<article class="observation-card observation-history"><h3>Durable diagnostic evidence</h3><p class="muted">From existing latest 20 claims: ${available?rows.length+' records · '+pending+' pending · '+review+' need review':'unavailable'}. ${latest?'Latest valid finish '+h(df.format(latest.finished))+' IST'+(stale?' · older than 24 hours':' · within 24 hours'):'No valid finished evidence.'} Historical only, not current provider health.</p>
 <div class="observation-duration"><h3>Recorded elapsed time · latest 8 valid finishes</h3>${available&&recent.length?`<div class="observation-bars" aria-label="Recorded claim elapsed time, chronological order">${recent.map(r=>`<div class="observation-bar observation-duration-row"><span>${h(r.time)}<small>${r.state}</small></span><meter min="0" max="${max}" value="${r.elapsed}" aria-label="${ms(r.elapsed)} recorded elapsed"></meter><strong>${ms(r.elapsed)}</strong></div>`).join('')}</div>`:'<p class="history-empty">No valid finished durations available.</p>'}<p class="muted">Elapsed wall time from stored start to finish; includes orchestration, not a provider latency or uptime metric. Pending/malformed claims excluded.</p></div></article>
 <article class="observation-card observation-incidents"><h3>Manual incident review</h3><p class="muted">Read-only recommendations from recorded status. No incident action or retry is scheduled.</p><ul class="observation-issues">${issues.map(([label,advice])=>`<li><strong>${label}</strong><p>${advice}</p></li>`).join('')}</ul></article>`;
}
export function renderObservabilityCenter({snapshot,history,historyAvailable=false,now=Date.now()}={}){
 const uptime=n(snapshot?.uptimeSeconds,Number.MAX_SAFE_INTEGER);
 const uptimeText=uptime===null?'Unavailable':nf.format(Math.floor(uptime/60))+'m '+(uptime%60)+'s';
 return `<section class="panel observability-center" id="observability-center" aria-labelledby="observability-title"><div class="panel-head"><div><p class="eyebrow">OWNER · OBSERVABILITY</p><h2 id="observability-title">Observability &amp; incident center</h2><p class="muted">Fixed process-local activity aggregates and previously recorded diagnostic evidence. No new probe, provider call or data write.</p></div><span class="tag">Private · read-only</span></div>
 <div class="observation-toolbar"><strong>Process-local performance</strong><div class="observation-switch" aria-label="Observation window"><button type="button" class="reset" data-observation-filter="15" aria-pressed="false" disabled>15 min</button><button type="button" class="reset" data-observation-filter="60" aria-pressed="true" disabled>60 min</button></div></div>
 <div id="observability-data"><p class="muted observation-uptime">Instrumentation uptime: ${uptimeText}. Resets on service restart; no cross-process or durable activity history. Dashboard refresh, public health probes and unauthorized traffic excluded.</p>${windowView(snapshot,15)}${windowView(snapshot,60)}<div class="observation-durable-grid">${recordedHistory(history,historyAvailable===true,Number.isFinite(now)?now:Date.now())}</div></div></section>`;
}
