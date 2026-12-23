'use strict';
(function(){
 const panel=document.getElementById('workspace-preferences');if(!panel)return;
 const controls=document.getElementById('workspace-preferences-controls'),obs=document.getElementById('workspace-observation-default'),density=document.getElementById('workspace-density'),save=document.getElementById('workspace-preferences-save'),status=document.getElementById('workspace-preferences-status');
 if(!controls||!obs||!density||!save||!status)return;
 let pending=false,manualWindow=false;
 for(const button of document.querySelectorAll('[data-observation-filter]'))button.addEventListener('click',event=>{if(event.isTrusted)manualWindow=true;});
 function validate(result){
  return result&&Object.keys(result).length===3&&[15,60].includes(result.observationMinutes)&&['comfortable','compact'].includes(result.density)&&typeof result.saved==='boolean';
 }
 function apply(value,initial=false){
  obs.value=String(value.observationMinutes);density.value=value.density;document.body.dataset.workspaceDensity=value.density;
  if(!initial||!manualWindow){const windowButton=Array.from(document.querySelectorAll('[data-observation-filter]')).find(button=>button.dataset.observationFilter===String(value.observationMinutes));if(windowButton&&!windowButton.disabled)windowButton.click();}
 }
 async function request(body){
  const response=await fetch('/workspace/preferences',{method:body?'POST':'GET',...(body?{headers:{'Content-Type':'application/json','X-Agent-Workspace-Preferences':'save'},body:JSON.stringify(body)}:{headers:{'X-Agent-Workspace-Preferences':'read'}}),cache:'no-store',credentials:'same-origin',redirect:'manual',signal:AbortSignal.timeout(10000)});
  if(response.status===401||response.status===403||response.type==='opaqueredirect'){location.replace('/login');throw Error('Unavailable');}
  if(!response.ok||response.redirected||response.url!==location.origin+'/workspace/preferences'||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))throw Error('Unavailable');
  const text=await response.text();if(text.length>256)throw Error('Unavailable');const result=JSON.parse(text);if(!validate(result))throw Error('Unavailable');return result;
 }
 async function load(){
  controls.disabled=true;
  try{const value=await request();apply(value,true);status.textContent=value.saved?'Saved workspace preferences applied.':'Default display preferences; nothing has been saved.';controls.disabled=false;}
  catch{status.textContent='Workspace preferences unavailable. Existing dashboard remains unchanged.';}
 }
 save.addEventListener('click',async()=>{
  if(pending||controls.disabled)return;
  const observationMinutes=Number(obs.value),selectedDensity=density.value;
  if(![15,60].includes(observationMinutes)||!['comfortable','compact'].includes(selectedDensity))return;
  pending=true;controls.disabled=true;status.textContent='Saving display preferences…';
  try{const value=await request({observationMinutes,density:selectedDensity});if(!value.saved)throw Error('Unavailable');apply(value);status.textContent='Workspace preferences saved and applied.';}
  catch{status.textContent='Save was not confirmed. Reload before trying again.';return;}
  finally{pending=false;}
  controls.disabled=false;
 });
 void load();
})();
