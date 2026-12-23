(() => {
 const form=document.getElementById('workflow-proposal'),list=document.getElementById('workflow-runs'),status=document.getElementById('workflow-status'),refresh=document.getElementById('workflow-refresh'),due=document.getElementById('workflow-due'),propose=document.getElementById('workflow-propose');
 const root=document.getElementById('workflow-designer'),templateSelect=document.getElementById('workflow-template-select'),templateStatus=document.getElementById('workflow-template-status'),loadTemplate=document.getElementById('workflow-template-load'),saveTemplate=document.getElementById('workflow-template-save'),updateTemplate=document.getElementById('workflow-template-update'),archiveTemplate=document.getElementById('workflow-template-archive');
 if(!form||!list||!status||!refresh||!due||!propose||!root||!templateSelect||!templateStatus||!loadTemplate||!saveTemplate||!updateTemplate||!archiveTemplate||!window.SlackWorkflowDesigner)return;
 const labels={database:'PostgreSQL connectivity',release_evidence:'Signed CI evidence',recorded_diagnostics:'Recorded integration history'};
 const shortLabels={database:'DB',release_evidence:'CI',recorded_diagnostics:'Diagnostics'};
 const resultLabels={passed:'Connectivity passed',success:'CI success recorded',failure:'CI failure recorded',review:'Review needed',stale:'Recorded evidence stale',missing:'No CI evidence recorded',not_configured:'CI receiver disabled',none:'No recorded checks',recent:'Recent recorded checks',pending:'Pending recorded checks'};
 const stateLabels={proposed:'Proposed',approved:'Approved · confirm separately',queued:'Confirmed · due or awaiting execution',running:'Running',recoverable:'Interrupted · resume available',completed:'Completed · review evidence',failed:'Attempt limit reached',expired:'Expired',cancelled:'Cancelled'};
 let busy=false,pendingProposal=null,pendingTemplate=null,templates=[],loaded=null,archiveArmed=false;
 const node=(tag,text,klass)=>{const o=document.createElement(tag);if(text!==undefined)o.textContent=text;if(klass)o.className=klass;return o;};
 const validId=x=>typeof x==='string'&&x.length===36&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x);
 const validSteps=x=>Array.isArray(x)&&x.length>=1&&x.length<=3&&x[0]==='database'&&Array.from(x).every(s=>Object.hasOwn(labels,s))&&new Set(x).size===x.length;
 const equivalent=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 function safeRun(r){return r&&validId(r.id)&&Number.isInteger(r.version)&&r.version>=0&&r.version<=50&&validSteps(r.steps)&&Array.isArray(r.results)&&r.results.every(s=>Object.hasOwn(resultLabels,s))&&r.results.length<=r.steps.length&&Object.hasOwn(stateLabels,r.state)&&Number.isInteger(r.totalAttempts)&&r.totalAttempts>=0&&r.totalAttempts<=6;}
 function safeTemplate(t){return t&&validId(t.id)&&Number.isInteger(t.version)&&t.version>=0&&t.version<=1000&&t.definitionVersion==='readiness.v1'&&validSteps(t.steps);}
 const readableDate=v=>typeof v==='string'&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleString():'Unavailable';
 function selected(){return templates.find(t=>t.id===templateSelect.value)??null;}
 function currentLoaded(){const t=selected();return t&&loaded&&t.id===loaded.id&&t.version===loaded.version?t:null;}
 function templateButtons(){
  const t=selected(),active=currentLoaded();
  templateSelect.disabled=busy||templates.length===0;loadTemplate.disabled=busy||!t;
  saveTemplate.disabled=busy;updateTemplate.disabled=busy||!active;archiveTemplate.disabled=busy||!active;
  archiveTemplate.textContent=archiveArmed?'Confirm archive':'Archive loaded design';
 }
 const editor=window.SlackWorkflowDesigner.mount(root,{onChange:()=>{
  pendingProposal=null;pendingTemplate=null;archiveArmed=false;templateButtons();
  templateStatus.textContent=loaded?'Draft edited or loaded. Save explicitly to change a reusable design.':'Draft edited. Save or propose explicitly.';
 }});
 if(!editor)return;
 function button(title,action,r){const b=node('button',title,'reset');b.type='button';b.disabled=busy;b.addEventListener('click',()=>mutate(action,{id:r.id,version:r.version}));return b;}
 function draw(runs){
  list.replaceChildren();
  if(!Array.isArray(runs)||!runs.length){list.append(node('p','No workflow runs yet.','muted'));return;}
  for(const r of runs.slice(0,20).filter(safeRun)){
   const card=node('article',undefined,'workflow-card'),head=node('div',undefined,'panel-head'),title=node('div');
   title.append(node('h3','Readiness workflow · '+r.id.slice(0,8)),node('p','Due: '+readableDate(r.dueAt)+' · Attempts: '+r.totalAttempts,'muted'));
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
  if(!response.ok)throw Error('unavailable');const data=await response.json();draw(data.runs);
 }
 async function readTemplates(preferred=templateSelect.value){
  const response=await fetch('/workflows/templates',{credentials:'same-origin',headers:{'x-agent-workflow':'read'},cache:'no-store'});
  if(!response.ok)throw Error('unavailable');
  const data=await response.json();
  if(!Array.isArray(data.templates))throw Error('unavailable');
  templates=data.templates.slice(0,10).filter(safeTemplate);
  templateSelect.replaceChildren();const placeholder=node('option',templates.length?'Choose saved design':'No saved designs');placeholder.value='';templateSelect.append(placeholder);
  for(const t of templates){const o=node('option',t.steps.map(s=>shortLabels[s]).join(' → ')+' · '+t.id.slice(0,8)+' · v'+(t.version+1));o.value=t.id;templateSelect.append(o);}
  if(templates.some(t=>t.id===preferred))templateSelect.value=preferred;else templateSelect.value='';
  archiveArmed=false;templateButtons();
 }
 function lock(value){busy=value;propose.disabled=value;refresh.disabled=value;due.disabled=value;editor.setDisabled(value);list.querySelectorAll('button').forEach(b=>b.disabled=value);templateButtons();}
 function focusStatus(target){target.tabIndex=-1;target.focus({preventScroll:true});}
 async function load(){
  if(busy)return;lock(true);
  try{await read();status.textContent='Latest recorded workflow runs.';}catch{status.textContent='Workflow status unavailable. Refresh before acting.';}
  try{await readTemplates();templateStatus.textContent=templates.length?'Saved designs loaded. Choose and load explicitly.':'No saved designs. Save your draft to reuse it.';}catch{templateStatus.textContent='Saved designs unavailable. You can still propose a draft.';}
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
  finally{lock(false);focusStatus(status);}
 }
 async function mutateTemplate(action,body){
  if(busy)return;lock(true);templateStatus.textContent='Submitting explicit '+action+' request…';
  try{
   const response=await fetch('/workflows/templates/'+action,{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json','x-agent-workflow':'mutate'},body:JSON.stringify(body)});
   if(response.ok){
    const data=await response.json();
    if(action==='archive'){loaded=null;await readTemplates('');templateStatus.textContent='Design archived. Existing workflow runs are unchanged.';}
    else{
     if(!safeTemplate(data.template))throw Error('unavailable');
     loaded=data.template;pendingTemplate=null;await readTemplates(loaded.id);templateStatus.textContent='Design saved · version '+(loaded.version+1)+'.';
    }
   }else {if(action==='save'&&response.status!==503)pendingTemplate=null;await readTemplates();templateStatus.textContent='Design not saved or changed by another session. Load current version before updating.';}
  }catch{templateStatus.textContent='Outcome unavailable. Refresh first; do not automatically retry.';}
  finally{archiveArmed=false;lock(false);focusStatus(templateStatus);}
 }
 templateSelect.addEventListener('change',()=>{archiveArmed=false;templateButtons();});
 loadTemplate.addEventListener('click',()=>{if(busy)return;const t=selected();if(t){loaded=t;editor.setSteps(t.steps);archiveArmed=false;templateButtons();templateStatus.textContent='Loaded saved design · version '+(t.version+1)+'.';}});
 saveTemplate.addEventListener('click',()=>{
  if(busy)return;const steps=editor.getSteps();
  if(!pendingTemplate||!equivalent(pendingTemplate.steps,steps)){if(typeof globalThis.crypto?.randomUUID!=='function'){templateStatus.textContent='Secure browser identity unavailable.';return;}pendingTemplate={id:crypto.randomUUID(),expectedVersion:null,steps};}
  mutateTemplate('save',pendingTemplate);
 });
 updateTemplate.addEventListener('click',()=>{const t=currentLoaded();if(!busy&&t)mutateTemplate('save',{id:t.id,expectedVersion:t.version,steps:editor.getSteps()});});
 archiveTemplate.addEventListener('click',()=>{const t=currentLoaded();if(busy||!t)return;if(!archiveArmed){archiveArmed=true;templateButtons();templateStatus.textContent='Confirm archive to remove this reusable design from the list. Existing runs are unchanged.';return;}mutateTemplate('archive',{id:t.id,expectedVersion:t.version});});
 form.addEventListener('submit',event=>{
  event.preventDefault();if(busy)return;
  const parsed=due.value?new Date(due.value):null;
  if(parsed&&!Number.isFinite(parsed.getTime())){status.textContent='Choose a valid date and time.';return;}
  const dueAt=parsed?parsed.toISOString():null,steps=editor.getSteps();
  if(!pendingProposal||pendingProposal.dueAt!==dueAt||!equivalent(pendingProposal.steps,steps)){if(typeof globalThis.crypto?.randomUUID!=='function'){status.textContent='Secure browser identity unavailable.';return;}pendingProposal={id:crypto.randomUUID(),steps,dueAt};}
  mutate('propose',pendingProposal);
 });
 refresh.addEventListener('click',load);load();
})();
