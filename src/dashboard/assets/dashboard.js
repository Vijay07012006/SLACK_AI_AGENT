'use strict';
(function(){
 const c=document.getElementById('controls'),b=document.getElementById('member-rows'),root=document.getElementById('main');if(!root)return;const hasMemberUI=!!(c&&b);
 const q=document.getElementById('member-search'),f=document.getElementById('score-filter'),status=document.getElementById('status-filter'),sort=document.getElementById('member-sort'),reset=document.getElementById('reset-filter'),empty=document.getElementById('empty-row'),count=document.getElementById('result-count');
 const buttons=Array.from(document.querySelectorAll('.bucket[data-filter]')), collator=new Intl.Collator('en',{sensitivity:'base',numeric:true});
 const getRows=()=>hasMemberUI?Array.from(b.querySelectorAll('.member-row')).map((row,i)=>({row,i,name:row.querySelector('.member-name').textContent,role:row.querySelector('.member-role').textContent,score:Number(row.dataset.score),date:Number(row.dataset.date),review:row.dataset.review,crm:row.dataset.crm})):[];
 let rows=getRows();
 const threshold=Number(root.dataset.threshold);
 function inRange(v,s){if(s==='all')return true;if(s==='high')return v>=threshold;const m=/^(\d+)-(\d+)$/.exec(s);return !!m&&v>=Number(m[1])&&v<=Number(m[2]);}
 function apply(){const term=q.value.trim().toLocaleLowerCase(),s=status.value;let visible=0;const compare={recent:(a,z)=>z.date-a.date,desc:(a,z)=>z.score-a.score,asc:(a,z)=>a.score-z.score,name:(a,z)=>collator.compare(a.name,z.name)}[sort.value]??((a,z)=>a.i-z.i);
 for(const x of rows.slice().sort((a,z)=>compare(a,z)||a.i-z.i)){const match=(!term||(x.name+' '+x.role).toLocaleLowerCase().includes(term))&&inRange(x.score,f.value)&&(s==='all'||s===x.review||s==='crm-'+x.crm);x.row.hidden=!match;visible+=Number(match);b.insertBefore(x.row,empty);}
 empty.hidden=visible>0;count.textContent=visible+' of '+rows.length+' shown';for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.filter===f.value));}
 if(hasMemberUI){c.disabled=false;for(const button of buttons){button.disabled=false;button.addEventListener('click',()=>{f.value=f.value===button.dataset.filter?'all':button.dataset.filter;apply();});}
 q.addEventListener('input',apply);for(const x of [f,status,sort])x.addEventListener('change',apply);
 reset.addEventListener('click',()=>{q.value='';f.value='all';status.value='all';sort.value='recent';apply();q.focus();});apply();}
 if(root.dataset.live!=='true')return;
 const refreshButton=document.getElementById('refresh-now'), refreshStatus=document.getElementById('refresh-status');
 const checkButton=document.getElementById('provider-check'),checkResults=document.getElementById('check-results');let refreshing=false,sessionEnding=false,visibilityEpoch=0;
 // Never follow a server-provided redirect destination. In a cookie-authenticated
 // dashboard all expired auth paths go to one fixed same-origin sign-in route.
 function lockSession(destination='/login'){
  if(root.dataset.session!=='true')return false;
  if(sessionEnding)return true;
  sessionEnding=true;root.hidden=true;refreshButton.disabled=true;checkButton.disabled=true;
  // Only fixed local destinations. Never use a Location response header.
  location.replace(destination==='/dashboard'?'/dashboard':'/login');return true;
 }
 function authExpired(response){return response.status===401||response.type==='opaqueredirect'||[301,302,303,307,308].includes(response.status);}
 // Defense in depth for DOMParser/importNode: all updated fragments must be
 // inert, known HTML. Forbid event attributes, URLs, styles, SVG, frames,
 // forms and scripts even if server output unexpectedly contains them.
 const tags=new Set(['SECTION','ARTICLE','DIV','P','SPAN','STRONG','SMALL','H2','H3','BUTTON','METER','UL','LI','TABLE','CAPTION','THEAD','TBODY','TR','TH','TD','TIME']);
 const attributes=new Set(['id','class','role','tabindex','hidden','min','max','value','disabled','type','scope','colspan','datetime']);
 const safeIds=new Set(['updated-at','ops-evidence','provider-evidence','audit-history-data','history-no-match','empty-row','security-center','history-selection']);
 function safeRefreshFragment(node){
  if(!node||node.nodeType!==1)return false;
  return [node,...node.querySelectorAll('*')].every(element=>{
   if(element.namespaceURI!=='http://www.w3.org/1999/xhtml'||!tags.has(element.tagName))return false;
   return Array.from(element.attributes).every(attr=>{
    if(attr.namespaceURI!==null)return false;
    const name=attr.name;
    if(name==='id'&&!safeIds.has(attr.value))return false;
    if(name==='type'&&element.tagName==='BUTTON'&&attr.value!=='button')return false;
    return attributes.has(name)||/^(?:aria|data)-[a-z0-9-]+$/.test(name);
   });
  });
 }
 const historyFilter=document.getElementById('history-filter');
 const historyCount=document.getElementById('history-count');
 let chosenClaim=null;
 function applyHistoryFilter(){
  const history=document.getElementById('audit-history-data');if(!historyFilter||!historyCount||!history)return;
  const rows=Array.from(history.querySelectorAll('.audit-history-row'));
  historyFilter.disabled=history.dataset.historyAvailable!=='true'||rows.length===0;
  const selected=['all','pending','completed','review'].includes(historyFilter.value)?historyFilter.value:'all';
  let visible=0;for(const row of rows){const match=selected==='all'||row.dataset.historyState===selected;row.hidden=!match;if(match)visible++;}
  const noMatch=history.querySelector('#history-no-match');if(noMatch)noMatch.hidden=visible>0;
  historyCount.textContent=visible+' of '+rows.length+' shown';
  if(history.dataset.timeline!=='true')return;
  const stats=Array.from(history.querySelectorAll('.history-stat')),claims=Array.from(history.querySelectorAll('.timeline-claim'));
  const current=rows.find(row=>!row.hidden&&row.dataset.historyIndex===chosenClaim);
  if(!current)chosenClaim=null;
  for(const button of stats){button.disabled=historyFilter.disabled;button.setAttribute('aria-pressed',String(button.dataset.historyFilter===selected));}
  for(const button of claims){const match=selected==='all'||button.dataset.historyState===selected;button.hidden=!match;button.disabled=!match;button.setAttribute('aria-pressed',String(match&&button.dataset.historyIndex===chosenClaim));}
  for(const row of rows)row.dataset.selected=String(!row.hidden&&row.dataset.historyIndex===chosenClaim);
  const detail=history.querySelector('#history-selection');
  if(detail){
   const cells=current?Array.from(current.cells??[]).map(cell=>cell.textContent.trim()):[];
   const providerNames=['PostgreSQL','Groq','Sheets metadata','Slack privacy','Slack message','Email'];
   detail.textContent=cells.length===9?'Selected claim · '+cells.slice(0,3).join(' · ')+' · '+providerNames.map((name,i)=>name+': '+cells[i+3]).join('; '):'Select a visible claim to inspect its recorded timestamp and outcomes below. No action is taken.';
  }

 }
 function bindHistoryControls(){
  const history=document.getElementById('audit-history-data');if(!historyFilter||!history||history.dataset.timeline!=='true')return;
  for(const button of history.querySelectorAll('.history-stat'))button.addEventListener('click',()=>{const state=button.dataset.historyFilter;if(['all','pending','completed','review'].includes(state)){historyFilter.value=state;applyHistoryFilter();}});
  for(const button of history.querySelectorAll('.timeline-claim'))button.addEventListener('click',()=>{const index=button.dataset.historyIndex;if(!button.hidden&&!button.disabled&&/^\d{1,2}$/.test(index)&&Number(index)<20){chosenClaim=chosenClaim===index?null:index;applyHistoryFilter();}});
 }
 if(historyFilter){historyFilter.addEventListener('change',applyHistoryFilter);bindHistoryControls();applyHistoryFilter();}
 async function refresh(){
  if(refreshing||document.hidden||sessionEnding)return;refreshing=true;refreshButton.disabled=true;const epoch=visibilityEpoch;
  try{
   const response=await fetch('/dashboard',{cache:'no-store',credentials:'same-origin',redirect:'manual',headers:{Accept:'text/html'},signal:AbortSignal.timeout(12000)});
   if(epoch!==visibilityEpoch||sessionEnding)return;
   if(authExpired(response)&&lockSession())return;
   if((response.status===403||response.status===503)&&lockSession('/dashboard'))return;
   if(!response.ok||response.redirected||response.url!==location.origin+'/dashboard'||!/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type')??''))throw Error('Refresh failed');
   const html=await response.text();if(epoch!==visibilityEpoch||sessionEnding)return;if(html.length>512*1024)throw Error('Unexpected data');
   const next=new DOMParser().parseFromString(html,'text/html'),nextMain=next.getElementById('main');
   // A different tab may sign in as viewer using the same browser cookie.
   // Never preserve old owner evidence after the server reports a lower role.
   if(root.dataset.session==='true'&&nextMain?.dataset.session==='true'&&nextMain.dataset.dashboardRole==='viewer'){
    lockSession('/dashboard');return;
   }
   if(nextMain?.dataset.live!=='true'||(nextMain.dataset.session==='true')!==(root.dataset.session==='true')||(root.dataset.session==='true'&&nextMain.dataset.dashboardRole!=='owner'))throw Error('Unexpected data');
   const selectors=['.metrics','#updated-at','#ops-evidence','#provider-evidence','#audit-history-data','#security-center'];if(hasMemberUI)selectors.push('.trend');
   for(const sel of selectors)if(!safeRefreshFragment(next.querySelector(sel))||!document.querySelector(sel))throw Error('Unexpected data');
   const newRows=next.getElementById('member-rows');if(hasMemberUI&&(!newRows||!newRows.querySelector('#empty-row')||Array.from(newRows.querySelectorAll('.member-row')).some(row=>!safeRefreshFragment(row))))throw Error('Unexpected data');
   const newBuckets=Array.from(next.querySelectorAll('.bucket[data-filter]'));if(newBuckets.length!==buttons.length||newBuckets.some(node=>!safeRefreshFragment(node)))throw Error('Unexpected data');
   // A row ordinal can change after a live refresh. Clear selection rather
   // than silently selecting another claim; preserve filter and focus safely.
   const oldHistory=document.getElementById('audit-history-data');
   const focusWasInHistory=oldHistory?.contains?.(document.activeElement)===true;
   chosenClaim=null;
   for(const sel of selectors)document.querySelector(sel).replaceWith(document.importNode(next.querySelector(sel),true));
   for(const button of buttons){const match=newBuckets.find(x=>x.dataset.filter===button.dataset.filter);if(match)button.replaceChildren(...Array.from(match.childNodes).map(x=>document.importNode(x,true)));}
   if(hasMemberUI){for(const old of b.querySelectorAll('.member-row'))old.remove();for(const row of newRows.querySelectorAll('.member-row'))b.insertBefore(document.importNode(row,true),empty);
   rows=getRows();apply();}bindHistoryControls();applyHistoryFilter();if(focusWasInHistory&&!historyFilter?.disabled)historyFilter.focus();refreshStatus.textContent='Live data refreshed successfully.';if(root.dataset.session==='true')root.hidden=false;
  }catch{
   if(epoch!==visibilityEpoch||sessionEnding)return;
   // A cookie session must not retain the protected view if the refreshing
   // request cannot verify its authority again, even on transport failure.
   if(!lockSession('/dashboard'))refreshStatus.textContent='Refresh unsuccessful. Showing last successful data; retry or sign in again.';
  }
  finally{refreshing=false;if(!sessionEnding){refreshButton.disabled=false;if(epoch!==visibilityEpoch&&!document.hidden)void refresh();}}
 }
 refreshButton.addEventListener('click',refresh);setInterval(refresh,30000);
 if(root.dataset.session==='true'){
  // Hide before another tab can change the shared cookie. A foreground
  // revalidation must be newer than any request pending when the tab hid.
  document.addEventListener?.('visibilitychange',()=>{visibilityEpoch++;root.hidden=true;if(!document.hidden)void refresh();});
  if(typeof window!=='undefined')window.addEventListener('pageshow',event=>{if(event.persisted){visibilityEpoch++;root.hidden=true;void refresh();}});
 }
 const dialog=document.getElementById('check-dialog'),cancel=document.getElementById('check-cancel'),confirm=document.getElementById('check-confirm');
 const summary=document.getElementById('check-summary'),providerList=document.getElementById('check-providers');
 const keys=['database','groq','sheets','privateChannel','slack','email'];
 const labels={passed:'Passed',verified:'Verified',accepted:'Accepted · receipt unverified',failed:'Failed',uncertain:'Delivery uncertain',not_configured:'Not configured',not_attempted:'Not attempted',not_verified:'Not verified',unknown:'Not reported'};
 const tones={passed:'success',verified:'success',accepted:'caution',uncertain:'caution',not_configured:'neutral',not_attempted:'neutral',not_verified:'caution',unknown:'caution',failed:'danger'};
 let checking=false;
 function stateFor(value){return typeof value==='string'&&Object.hasOwn(labels,value)?value:'unknown';}
 function showResult(state,description,checks){
  checkResults.dataset.state=state;summary.textContent=description;providerList.hidden=!checks;
  if(checks)for(const key of keys){const value=stateFor(checks[key]),badge=document.getElementById('check-state-'+key);badge.textContent=labels[value];badge.dataset.tone=tones[value];}
 }
 if(!dialog||typeof dialog.showModal!=='function'||typeof dialog.close!=='function'||!cancel||!confirm||!summary||!providerList){return;}
 checkButton.disabled=false;
 checkButton.addEventListener('click',()=>{if(checking||dialog.open)return;try{dialog.showModal();cancel.focus();}catch{showResult('caution','The confirmation dialog could not open. No integration request was sent.');}});
 function dismiss(){if(dialog.open&&!checking)dialog.close();}
 cancel.addEventListener('click',dismiss);
 dialog.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
 dialog.addEventListener('close',()=>{if(!checking)checkButton.focus();});
 confirm.addEventListener('click',async()=>{
  if(checking||sessionEnding||!dialog.open)return;
  checking=true;checkButton.disabled=true;confirm.disabled=true;
  dialog.close();showResult('running','Running live integration checks. Please wait; do not refresh or retry.');summary.focus();
  try{
   const res=await fetch('/ops/self-test',{method:'POST',headers:{'X-Agent-Check':'run'},credentials:'same-origin',redirect:'manual',signal:AbortSignal.timeout(60000)});
   if(res.status===429){showResult('caution','Cooldown active. A check is recent or in progress; wait at least five minutes before trying again. No additional check was started by this request.');return;}
   if(authExpired(res)&&lockSession())return;
   if((res.status===403||res.status===503)&&lockSession('/dashboard'))return;
   if(res.status===401||res.status===403){showResult('danger','Permission denied. Sign in again to run a new check.');return;}
   if(res.status===503){showResult('caution','The service is not ready. No new check was started; verify service status before retrying.');return;}
   if(!res.ok)throw Error('Check unavailable');
   const result=await res.json(),checks=result?.checks;
   if(!checks||typeof checks!=='object'||Array.isArray(checks))throw Error('Unexpected response');
   const allSkipped=['groq','sheets','slack','email'].every(key=>checks[key]==='not_attempted');
   if(allSkipped){
    if(checks.skipReason==='daily_budget')showResult('caution','Daily integration-check budget reached. No provider requests were attempted. Wait until the rolling 24-hour window clears; repeated retries will not start another check.',checks);
    else if(checks.skipReason==='claim_unavailable')showResult('caution','The check could not acquire a database claim. No provider requests were attempted. Inspect service status and configuration before retrying.',checks);
    else showResult('caution',checks.database==='passed'?'No new provider check was started. A durable claim is active or recent; wait at least five minutes and inspect the previous delivery.':'The check could not acquire a database claim. No provider requests were attempted. Inspect service status before retrying.',checks);
    return;
   }
   const states=keys.map(key=>stateFor(checks[key]));
   if(states.includes('uncertain')||states.includes('unknown'))showResult('caution','Some results are uncertain or unreported. Inspect Slack and your configured inbox before retrying; do not assume delivery.',checks);
   else if(states.includes('failed'))showResult('danger','Check complete — one or more integrations failed. Review the provider outcomes before retrying.',checks);
   else if(states.some(v=>['not_configured','not_verified','not_attempted'].includes(v)))showResult('caution','Check complete — some integrations are unconfigured or unverified. Review the provider outcomes.',checks);
   else showResult('success','Check complete. Providers returned successful or accepted results; Slack or email acceptance does not prove recipient receipt.',checks);
  }catch{showResult('caution','Check not confirmed. The request may have started; inspect Slack and your configured inbox, then wait at least five minutes before retrying.');}
  finally{checking=false;if(!sessionEnding){checkButton.disabled=false;confirm.disabled=false;if(document.activeElement===summary)checkButton.focus();}}
 });
})();
