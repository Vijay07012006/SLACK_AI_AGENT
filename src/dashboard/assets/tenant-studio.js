(() => {
 'use strict';
 const $=id=>document.getElementById(id);
 if(!$('tenant-work-status'))return;
 const allowed=['database','release_evidence','recorded_diagnostics'];
 const labels={database:['Database readiness','Check the isolated database is ready.'],release_evidence:['Release evidence','Review verified recorded release status.'],recorded_diagnostics:['Recorded diagnostics','Use stored diagnostic evidence only.']};
 const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
 const stepsValid=x=>Array.isArray(x)&&x.length>=1&&x.length<=3&&x[0]==='database'&&x.every(v=>allowed.includes(v))&&new Set(x).size===x.length;
 const revision=x=>Number.isInteger(x)&&x>=1&&x<=50;
 const validPreference=x=>x&&[15,60].includes(x.observationMinutes)&&['comfortable','compact'].includes(x.density)&&(x.version===null||(Number.isInteger(x.version)&&x.version>=0&&x.version<2147483647));
 const templateValid=x=>x&&uuid(x.template_id)&&revision(x.revision)&&x.definition_version==='readiness.v1'&&stepsValid(x.steps);
 const proposalValid=x=>x&&uuid(x.run_id)&&uuid(x.template_id)&&revision(x.revision)&&x.definition_version==='readiness.v1'&&stepsValid(x.steps)&&['proposed','expired','approval_recorded'].includes(x.state);
 const labelState={proposed:'Proposed',expired:'Expired',approval_recorded:'Approval recorded'};
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const short=id=>id.slice(0,8)+'…'+id.slice(-4);
 const el=(tag,text,cls)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;};
 let ended=false,pref=null,working=null,providerAvailable=false;
 let prefBusy=false,workBusy=false,providerBusy=false,selected='',draft=['database'];
 const status=(id,text,kind='')=>{const node=$(id);node.textContent=text;node.dataset.state=kind;};
 const selectedTemplate=()=>working?.templates.find(t=>t.template_id===selected);
 const dirty=()=>{const t=selectedTemplate();return t?!same(draft,t.steps):true;};
 const request=async(path,body)=>{
  if(ended)return {code:401};
  try{
   const options={method:body===undefined?'GET':'POST',credentials:'same-origin',cache:'no-store',redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.timeout(12000)};
   if(body!==undefined){options.headers['Content-Type']='application/json';options.body=JSON.stringify(body);}
   const res=await fetch(path,options);
   if(res.status===401){ended=true;renderQuality();$('tenant-session-notice').hidden=false;$('tenant-session-label').textContent='Session unavailable';$('tenant-guard').dataset.state='expired';controls();return {code:401};}
   if(!res.headers.get('content-type')?.includes('application/json'))return {code:res.status};
   return {code:res.status,data:await res.json()};
  }catch{return {code:0};}
 };
 const message=code=>code===401?'Session expired. Pair again.':code===409?'The record changed. Refresh and review before retrying.':code===429?'Workspace is busy. Refresh and try again.':code===400||code===403?'Request rejected. Review the selected values.':'Data unavailable. Refresh to try again.';
 function controls(){
  const p=!!pref&&!prefBusy&&!ended,w=!!working&&!workBusy&&!ended,t=selectedTemplate();
  for(const id of ['tenant-window','tenant-density'])$(id).disabled=!p;
  $('tenant-save-pref').disabled=!p||(pref.version!==null&&Number($('tenant-window').value)===pref.observationMinutes&&$('tenant-density').value===pref.density);
  $('tenant-pref-refresh').disabled=prefBusy||ended;
  $('tenant-work-refresh').disabled=workBusy||ended;
  $('tenant-template').disabled=!w;
  $('tenant-add-release').disabled=!w||draft.includes('release_evidence')||draft.length>=3;
  $('tenant-add-recorded').disabled=!w||draft.includes('recorded_diagnostics')||draft.length>=3;
  $('tenant-save-workflow').disabled=!w||!stepsValid(draft)||!dirty()||(t?t.revision>=50:working.templates.length>=10);
  $('tenant-reset-workflow').disabled=!w;
  $('tenant-propose').disabled=!w||!t||dirty()||working.proposals.length>=50;
  $('tenant-provider-refresh').disabled=providerBusy||ended;
  for(const b of $('tenant-steps').querySelectorAll('button'))b.disabled=!w||b.dataset.locked==='true';
  $('tenant-save-workflow').textContent=t?'Save new revision':'Create template';
  $('tenant-template-detail').textContent=t?'Current immutable revision '+t.revision+' of 50.':working&&working.templates.length>=10?'Template limit reached (10). Select a saved template.':'New definitions start at revision 1.';
  $('tenant-proposal-detail').textContent=t?(dirty()?'Save the draft as a new revision before proposing.':working?.proposals.length>=50?'Proposal limit reached (50).':'Propose the saved revision '+t.revision+' for human review. No execution.'):'Select a saved template to propose an exact revision.';
 }
 function renderSteps(){
  const list=$('tenant-steps');list.replaceChildren();
  draft.forEach((step,i)=>{
   const li=el('li'),num=el('span',String(i+1),'tenant-step-no'),copy=el('div',undefined,'tenant-step-copy');
   copy.append(el('strong',labels[step][0]),el('small',labels[step][1]));li.append(num,copy);
   if(i>0){
    const actions=el('div',undefined,'tenant-step-actions');
    const button=(text,aria,locked,fn)=>{const b=el('button',text,'tenant-secondary');b.type='button';b.setAttribute('aria-label',aria);b.dataset.locked=String(locked);b.addEventListener('click',()=>{if(b.disabled)return;fn();renderSteps();});return b;};
    actions.append(button('Up','Move '+labels[step][0]+' up',i===1,()=>{[draft[i-1],draft[i]]=[draft[i],draft[i-1]];}),
     button('Down','Move '+labels[step][0]+' down',i===draft.length-1,()=>{[draft[i],draft[i+1]]=[draft[i+1],draft[i]];}),
     button('Remove','Remove '+labels[step][0],false,()=>{draft.splice(i,1);}));
    li.append(actions);
   }else li.append(el('span','Required','tag'));
   list.append(li);
  });controls();
 }
 function renderQuality(){
  const rows=working&&!ended?working.proposals:null;
  for(const [id,state] of [['tenant-quality-proposed','proposed'],['tenant-quality-approved','approval_recorded'],['tenant-quality-expired','expired']])$(id).textContent=rows?String(rows.filter(p=>p.state===state).length):'—';
  $('tenant-quality-slots').textContent=rows?String(rows.length)+' / 50':'—';
 }
 function renderWork(preferred=selected){
  const select=$('tenant-template');select.replaceChildren(el('option','New template'));
  select.firstChild.value='';
  for(const t of working?.templates??[]){const option=el('option','Workflow '+short(t.template_id)+' · r'+t.revision);option.value=t.template_id;select.append(option);}
  selected=working?.templates.some(t=>t.template_id===preferred)?preferred:'';
  select.value=selected;draft=selectedTemplate()?[...selectedTemplate().steps]:['database'];
  $('tenant-metric-templates').textContent=working?String(working.templates.length):'—';
  $('tenant-metric-proposals').textContent=working?String(working.proposals.length):'—';
  const list=$('tenant-proposal-list');list.replaceChildren();
  if(!working)list.append(el('li','Workflow data unavailable.'));
  else if(!working.proposals.length)list.append(el('li','No proposals yet. Create a template, then propose its saved revision.'));
  else for(const p of working.proposals){const item=el('li');item.append(el('strong',labelState[p.state]+' · r'+p.revision),el('div','Workflow '+short(p.template_id)+' · '+p.steps.map(s=>labels[s][0]).join(' → ')));list.append(item);}
  renderQuality();renderSteps();
 }
 function renderPref(){
  $('tenant-metric-pref').textContent=pref?pref.observationMinutes+' min':'—';
  if(pref){$('tenant-window').value=String(pref.observationMinutes);$('tenant-density').value=pref.density;document.body.dataset.density=pref.density;}else delete document.body.dataset.density;
  $('tenant-pref-version').textContent=pref?(pref.version===null?'Not saved yet · workspace default':'Saved revision '+pref.version):'Preference data unavailable.';
  controls();
 }
 async function readPref(afterMessage){
  if(prefBusy||ended)return;prefBusy=true;controls();status('tenant-pref-status','Loading scoped preferences…','busy');
  const r=await request('/tenant/data/preferences');
  pref=r.code===200&&r.data?.status==='ok'&&validPreference(r.data.preferences)?r.data.preferences:null;
  prefBusy=false;renderPref();status('tenant-pref-status',pref?(afterMessage||'Preferences ready.'):message(r.code),pref?(afterMessage?'error':'ok'):'error');
 }
 function validWorkflowList(x){
  return x?.status==='ok'&&Array.isArray(x.templates)&&x.templates.length<=10&&x.templates.every(templateValid)&&new Set(x.templates.map(t=>t.template_id)).size===x.templates.length&&Array.isArray(x.proposals)&&x.proposals.length<=50&&x.proposals.every(proposalValid);
 }
 async function readWork(preferred=selected,afterMessage,success=false){
  if(workBusy||ended)return;workBusy=true;controls();status('tenant-work-status','Loading scoped workflows…','busy');
  const r=await request('/tenant/data/workflows');
  working=r.code===200&&validWorkflowList(r.data)?r.data:null;
  workBusy=false;renderWork(preferred);status('tenant-work-status',working?(afterMessage||'Workflow registry ready.'):message(r.code),working?(afterMessage&&!success?'error':'ok'):'error');
 }
 async function readProviders(){
  if(providerBusy||ended)return;providerBusy=true;controls();status('tenant-provider-status','Loading scoped provider metadata…','busy');
  const r=await request('/tenant/data/providers');const v=r.data;
  providerAvailable=r.code===200&&v?.status==='ok'&&Array.isArray(v.bindings)&&v.bindings.length<=8&&Array.isArray(v.evidence)&&v.evidence.length<=800;
  const list=$('tenant-provider-list');list.replaceChildren();
  $('tenant-metric-providers').textContent=providerAvailable?String(v.bindings.length):'—';
  if(!providerAvailable)list.append(el('li','Provider metadata unavailable.'));
  else{
   for(const b of v.bindings){const name=['slack','github'].includes(b?.provider)?b.provider==='slack'?'Slack':'GitHub':'Provider';const state=['quarantined','revoked'].includes(b?.state)?b.state:'unavailable';list.append(el('li',name+' · '+state));}
   if(!v.bindings.length)list.append(el('li','No provider bindings yet.'));
   list.append(el('li',String(v.evidence.length)+' signed evidence receipts · read-only'));
  }
  providerBusy=false;controls();status('tenant-provider-status',providerAvailable?'Read-only evidence ready.':message(r.code),providerAvailable?'ok':'error');
 }
 $('tenant-pref-refresh').addEventListener('click',()=>readPref());
 $('tenant-window').addEventListener('change',controls);$('tenant-density').addEventListener('change',controls);
 $('tenant-work-refresh').addEventListener('click',()=>readWork());
 $('tenant-provider-refresh').addEventListener('click',()=>readProviders());
 $('tenant-pref-form').addEventListener('submit',async e=>{
  e.preventDefault();if(!pref||prefBusy||ended||$('tenant-save-pref').disabled)return;
  const body={observationMinutes:Number($('tenant-window').value),density:$('tenant-density').value,expectedVersion:pref.version};
  if(!validPreference({observationMinutes:body.observationMinutes,density:body.density,version:body.expectedVersion}))return;
  prefBusy=true;controls();status('tenant-pref-status','Saving preferences…','busy');
  const r=await request('/tenant/data/preferences',body);prefBusy=false;
  if(r.code===200&&r.data?.status==='saved'&&validPreference(r.data.preferences)){pref=r.data.preferences;renderPref();status('tenant-pref-status','Preferences saved.','ok');return;}
  // Do not retry a mutation automatically. Reload after conflict or uncertain result.
  if(r.code===409||r.code===0){await readPref(r.code===0?'Save result uncertain. Review refreshed values before retrying.':message(r.code));return;}
  controls();status('tenant-pref-status',message(r.code),'error');
 });
 $('tenant-template').addEventListener('change',()=>{if(!working||workBusy||ended)return;selected=$('tenant-template').value;draft=selectedTemplate()?[...selectedTemplate().steps]:['database'];renderSteps();});
 $('tenant-add-release').addEventListener('click',()=>{if(!$('tenant-add-release').disabled){draft.push('release_evidence');renderSteps();}});
 $('tenant-add-recorded').addEventListener('click',()=>{if(!$('tenant-add-recorded').disabled){draft.push('recorded_diagnostics');renderSteps();}});
 $('tenant-reset-workflow').addEventListener('click',()=>{if(!$('tenant-reset-workflow').disabled){draft=selectedTemplate()?[...selectedTemplate().steps]:['database'];renderSteps();}});
 $('tenant-save-workflow').addEventListener('click',async()=>{
  if($('tenant-save-workflow').disabled||!stepsValid(draft))return;
  const t=selectedTemplate(),id=t?t.template_id:crypto.randomUUID(),body=t?{templateId:id,expectedRevision:t.revision,steps:[...draft]}:{templateId:id,steps:[...draft]};
  workBusy=true;controls();status('tenant-work-status',t?'Saving new immutable revision…':'Creating workflow template…','busy');
  const r=await request(t?'/tenant/data/workflows/revisions':'/tenant/data/workflows/templates',body);workBusy=false;
  if(r.code===201&&r.data?.status==='created'&&revision(r.data.revision)){await readWork(id,t?'New revision saved.':'Template created.',true);return;}
  if(r.code===409||r.code===0){await readWork(id,r.code===0?'Save result uncertain. Review the registry before retrying.':message(r.code));return;}
  controls();status('tenant-work-status',message(r.code),'error');
 });
 $('tenant-propose').addEventListener('click',async()=>{
  const t=selectedTemplate();if(!t||$('tenant-propose').disabled)return;
  workBusy=true;controls();status('tenant-work-status','Recording proposal for human review…','busy');
  const r=await request('/tenant/data/workflows/proposals',{runId:crypto.randomUUID(),templateId:t.template_id,revision:t.revision});workBusy=false;
  if(r.code===201&&r.data?.status==='proposed'){await readWork(t.template_id,'Proposal recorded. Execution remains disabled.',true);return;}
  if(r.code===409||r.code===0){await readWork(t.template_id,r.code===0?'Proposal result uncertain. Review the registry before retrying.':message(r.code));return;}
  controls();status('tenant-work-status',message(r.code),'error');
 });
 // Serialize initial loads to respect bounded backend concurrency.
 (async()=>{await readPref();await readWork();await readProviders();})();
})();
