(() => {
 const form=document.getElementById('workflow-proposal'),list=document.getElementById('workflow-runs'),status=document.getElementById('workflow-status'),refresh=document.getElementById('workflow-refresh'),due=document.getElementById('workflow-due'),propose=document.getElementById('workflow-propose');
 if(!form||!list||!status||!refresh||!due||!propose)return;
 const labels={database:'PostgreSQL connectivity',release_evidence:'Signed CI evidence',recorded_diagnostics:'Recorded integration history'};
 const resultLabels={passed:'Connectivity passed',success:'CI success recorded',failure:'CI failure recorded',review:'Review needed',stale:'Recorded evidence stale',missing:'No CI evidence recorded',not_configured:'CI receiver disabled',none:'No recorded checks',recent:'Recent recorded checks',pending:'Pending recorded checks'};
 const stateLabels={proposed:'Proposed',approved:'Approved · confirm separately',queued:'Confirmed · due or awaiting execution',running:'Running',recoverable:'Interrupted · resume available',completed:'Completed · review evidence',failed:'Attempt limit reached',expired:'Expired',cancelled:'Cancelled'};
 let busy=false,pendingProposal=null;
 const node=(tag,text,klass)=>{const o=document.createElement(tag);if(text!==undefined)o.textContent=text;if(klass)o.className=klass;return o;};
 const validId=x=>typeof x==='string'&&x.length===36&&/^[a-f0-9-]{36}$/.test(x);
 function safeRun(r){return r&&validId(r.id)&&Number.isInteger(r.version)&&r.version>=0&&r.version<=50&&Array.isArray(r.steps)&&r.steps.length<=3&&r.steps.every(s=>Object.hasOwn(labels,s))&&Array.isArray(r.results)&&r.results.every(s=>Object.hasOwn(resultLabels,s))&&r.results.length<=r.steps.length&&Object.hasOwn(stateLabels,r.state)&&Number.isInteger(r.totalAttempts)&&r.totalAttempts>=0&&r.totalAttempts<=6;}
 const readableDate=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleString():'Unavailable';
 function button(title,action,r){const b=node('button',title,'reset');b.type='button';b.disabled=busy;b.addEventListener('click',()=>mutate(action,{id:r.id,version:r.version}));return b;}
 function draw(runs){
  list.replaceChildren();
  if(!Array.isArray(runs)||!runs.length){list.append(node('p','No workflow runs yet.','muted'));return;}
  for(const r of runs.slice(0,20).filter(safeRun)){
   const card=node('article',undefined,'workflow-card'),head=node('div',undefined,'panel-head'),title=node('div');
   title.append(node('h3','Release readiness · '+r.id.slice(0,8)),node('p','Due: '+readableDate(r.dueAt)+' · Attempts: '+r.totalAttempts,'muted'));
   head.append(title,node('span',stateLabels[r.state],'tag'));card.append(head);
   const steps=node('ol',undefined,'workflow-step-results');r.steps.forEach((s,i)=>{steps.append(node('li',labels[s]+': '+(r.results[i]?resultLabels[r.results[i]]:'Not executed')));});card.append(steps);
   if(r.lastError==='unavailable')card.append(node('p','A read-only step was unavailable. Review before manually retrying.','muted'));
   const controls=node('div',undefined,'action-toolbar');
   if(r.state==='proposed'){controls.append(button('Approve plan','approve',r),button('Cancel','cancel',r));}
   if(r.state==='approved'){controls.append(button('Confirm execution / due time','confirm',r),button('Cancel','cancel',r));}
   if(r.state==='queued'){if(r.due===true)controls.append(button('Execute / resume','execute',r));else controls.append(node('p','Not due yet.','muted'));controls.append(button('Cancel','cancel',r));}
   if(r.state==='recoverable')controls.append(button('Resume interrupted step','execute',r));
   card.append(controls);list.append(card);
  }
 }
 async function read(){
  const response=await fetch('/workflows/runs',{credentials:'same-origin',headers:{'x-agent-workflow':'read'},cache:'no-store'});
  if(!response.ok)throw Error('unavailable');
  const data=await response.json();draw(data.runs);
 }
 function lock(value){busy=value;propose.disabled=value;refresh.disabled=value;list.querySelectorAll('button').forEach(b=>b.disabled=value);}
 async function load(){
  if(busy)return;lock(true);
  try{await read();status.textContent='Latest recorded workflow runs.';}catch{status.textContent='Workflow status unavailable. Refresh before acting.';}
  finally{lock(false);}
 }
 async function mutate(action,body){
  if(busy)return;lock(true);status.textContent='Submitting explicit '+action+' request…';
  try{
   const response=await fetch('/workflows/'+action,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json','x-agent-workflow':'mutate'},body:JSON.stringify(body)});
   if(response.ok){if(action==='propose')pendingProposal=null;status.textContent='Request recorded. Review the updated workflow state.';}
   else {if(action==='propose'&&response.status!==503)pendingProposal=null;status.textContent='Request not accepted or state changed. Review current status before retrying.';}
   await read();
  }catch{status.textContent='Outcome unavailable. Refresh first; do not automatically retry.';}
  finally{lock(false);}
 }
 form.addEventListener('submit',event=>{
  event.preventDefault();if(busy)return;
  const parsed=due.value?new Date(due.value):null;
  if(parsed&&!Number.isFinite(parsed.getTime())){status.textContent='Choose a valid date and time.';return;}
  const dueAt=parsed?parsed.toISOString():null;
  if(!pendingProposal||pendingProposal.dueAt!==dueAt){if(typeof crypto?.randomUUID!=='function'){status.textContent='Secure browser identity unavailable.';return;}pendingProposal={id:crypto.randomUUID(),steps:['database','release_evidence','recorded_diagnostics'],dueAt};}
  mutate('propose',pendingProposal);
 });
 refresh.addEventListener('click',load);load();
})();
