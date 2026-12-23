'use strict';
(function(){
 const c=document.getElementById('controls'),b=document.getElementById('member-rows'),root=document.getElementById('main');if(!c||!b||!root)return;
 const q=document.getElementById('member-search'),f=document.getElementById('score-filter'),status=document.getElementById('status-filter'),sort=document.getElementById('member-sort'),reset=document.getElementById('reset-filter'),empty=document.getElementById('empty-row'),count=document.getElementById('result-count');
 const buttons=Array.from(document.querySelectorAll('.bucket[data-filter]')), collator=new Intl.Collator('en',{sensitivity:'base',numeric:true});
 const getRows=()=>Array.from(b.querySelectorAll('.member-row')).map((row,i)=>({row,i,name:row.querySelector('.member-name').textContent,role:row.querySelector('.member-role').textContent,score:Number(row.dataset.score),date:Number(row.dataset.date),review:row.dataset.review,crm:row.dataset.crm}));
 let rows=getRows();
 const threshold=Number(root.dataset.threshold);
 function inRange(v,s){if(s==='all')return true;if(s==='high')return v>=threshold;const m=/^(\d+)-(\d+)$/.exec(s);return !!m&&v>=Number(m[1])&&v<=Number(m[2]);}
 function apply(){const term=q.value.trim().toLocaleLowerCase(),s=status.value;let visible=0;const compare={recent:(a,z)=>z.date-a.date,desc:(a,z)=>z.score-a.score,asc:(a,z)=>a.score-z.score,name:(a,z)=>collator.compare(a.name,z.name)}[sort.value]??((a,z)=>a.i-z.i);
 for(const x of rows.slice().sort((a,z)=>compare(a,z)||a.i-z.i)){const match=(!term||(x.name+' '+x.role).toLocaleLowerCase().includes(term))&&inRange(x.score,f.value)&&(s==='all'||s===x.review||s==='crm-'+x.crm);x.row.hidden=!match;visible+=Number(match);b.insertBefore(x.row,empty);}
 empty.hidden=visible>0;count.textContent=visible+' of '+rows.length+' shown';for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.filter===f.value));}
 c.disabled=false;for(const button of buttons){button.disabled=false;button.addEventListener('click',()=>{f.value=f.value===button.dataset.filter?'all':button.dataset.filter;apply();});}
 q.addEventListener('input',apply);for(const x of [f,status,sort])x.addEventListener('change',apply);
 reset.addEventListener('click',()=>{q.value='';f.value='all';status.value='all';sort.value='recent';apply();q.focus();});apply();
 if(root.dataset.live!=='true')return;
 const refreshButton=document.getElementById('refresh-now'), refreshStatus=document.getElementById('refresh-status');
 const checkButton=document.getElementById('provider-check'),checkResults=document.getElementById('check-results');let refreshing=false;
 async function refresh(){
  if(refreshing||document.hidden)return;refreshing=true;refreshButton.disabled=true;
  try{
   const response=await fetch('/dashboard',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(12000)});
   if(!response.ok)throw Error('Refresh failed');
   const next=new DOMParser().parseFromString(await response.text(),'text/html');
   if(next.getElementById('main')?.dataset.live!=='true')throw Error('Unexpected data');
   for(const sel of ['.metrics','.trend','#updated-at','#ops-evidence'])if(!next.querySelector(sel)||!document.querySelector(sel))throw Error('Unexpected data');
   const newRows=next.getElementById('member-rows');if(!newRows||!newRows.querySelector('#empty-row'))throw Error('Unexpected data');
   const newBuckets=Array.from(next.querySelectorAll('.bucket[data-filter]'));if(newBuckets.length!==buttons.length)throw Error('Unexpected data');
   for(const sel of ['.metrics','.trend','#updated-at','#ops-evidence'])document.querySelector(sel).replaceWith(document.importNode(next.querySelector(sel),true));
   for(const button of buttons){const match=newBuckets.find(x=>x.dataset.filter===button.dataset.filter);if(match)button.replaceChildren(...Array.from(match.childNodes).map(x=>document.importNode(x,true)));}
   for(const old of b.querySelectorAll('.member-row'))old.remove();for(const row of newRows.querySelectorAll('.member-row'))b.insertBefore(document.importNode(row,true),empty);
   rows=getRows();apply();refreshStatus.textContent='Live data refreshed successfully.';
  }catch{refreshStatus.textContent='Refresh unsuccessful. Showing last successful data; retry or sign in again.';}
  finally{refreshing=false;refreshButton.disabled=false;}
 }
 refreshButton.addEventListener('click',refresh);setInterval(refresh,30000);
 checkButton.addEventListener('click',async()=>{
  if(!window.confirm('Run the live provider check and send one labeled test message to the verified owner or private Slack operations channel?'))return;
  checkButton.disabled=true;checkResults.textContent='Running live integration checks…';
  try{const res=await fetch('/ops/self-test',{method:'POST',headers:{'X-Agent-Check':'run'},credentials:'same-origin',signal:AbortSignal.timeout(60000)});if(!res.ok)throw Error('Check unavailable');const result=await res.json();const names={database:'Database',slack:'Slack message',privateChannel:'Private operations channel',groq:'Groq',sheets:'Sheets read',email:'Email delivery request'};checkResults.textContent=Object.entries(names).map(([k,name])=>name+': '+String(result.checks?.[k]??'unknown').replaceAll('_',' ')).join(' · ');}
  catch{checkResults.textContent='Check not confirmed. Wait at least five minutes before retrying; inspect Slack first.';}
  finally{checkButton.disabled=false;}
 });
})();
