import {escapeHTML as h} from '../services/safety.service.js';
import {RELEASE_REPOSITORY} from '../services/github-release-events.js';
const states=new Set(['success','failure','cancelled','timed_out','action_required','neutral','skipped','stale','startup_failure']);
const cf=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'});
export function renderGithubReleasePanel(data){
 const status=data?.status;
 if(!['available','disabled','unavailable'].includes(status))return '';
 const events=status==='available'&&Array.isArray(data.events)?data.events.slice(0,10):[];
 const rows=events.flatMap(e=>{
   const date=new Date(e?.updatedAt);
   if(!Number.isSafeInteger(e?.runId)||e.runId<=0||!Number.isSafeInteger(e.attempt)||e.attempt<1||e.attempt>1000||
      typeof e.sha!=='string'||e.sha.length!==40||! /^[a-f0-9]{40}$/.test(e.sha)||!states.has(e.conclusion)||!Number.isFinite(date.getTime()))return [];
   const tone=e.conclusion==='success'?'success':e.conclusion==='failure'||e.conclusion==='timed_out'?'danger':'caution';
   return [`<tr><th scope="row"><a href="https://github.com/${RELEASE_REPOSITORY}/actions/runs/${e.runId}" target="_blank" rel="noopener noreferrer">Run ${e.runId}</a><span class="muted"> · Attempt ${e.attempt}</span></th><td><span class="check-badge" data-tone="${tone}">${h(e.conclusion.replaceAll('_',' '))}</span></td><td><code>${h(e.sha.slice(0,12))}</code></td><td><time datetime="${h(date.toISOString())}">${h(cf.format(date))}</time></td></tr>`];
 });
 const message=status==='disabled'?'Not configured. Signed webhook ingestion is disabled.':status==='unavailable'?'Evidence unavailable. No result is inferred.':'No verified main-push workflow completions recorded in the last seven days.';
 return `<section class="panel" id="github-release"><div class="panel-head"><div><p class="eyebrow">RELEASE INTELLIGENCE</p><h2>GitHub CI event history</h2><p class="muted">Signed main-branch workflow completion evidence · last seven days</p></div><span class="tag">${status==='available'?'Listening':status==='disabled'?'Disabled':'Unavailable'}</span></div>${rows.length?`<div class="table-scroll" role="region" aria-label="GitHub CI completion history" tabindex="0"><table><caption class="sr-only">Latest verified CI workflow completions</caption><thead><tr><th scope="col">Workflow run</th><th scope="col">Conclusion</th><th scope="col">Commit</th><th scope="col">Updated (IST)</th></tr></thead><tbody>${rows.join('')}</tbody></table></div>`:`<p class="muted">${message}</p>`}<p class="chart-note">Refresh to see new recorded deliveries. CI completion is not proof of deployment or provider health. No automatic actions or notifications are sent.</p></section>`;
}
