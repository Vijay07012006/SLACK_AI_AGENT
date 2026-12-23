(() => {
 const form=document.getElementById('knowledge-search-form'),input=document.getElementById('knowledge-search-query'),mode=document.getElementById('knowledge-search-mode'),submit=document.getElementById('knowledge-search-submit'),status=document.getElementById('knowledge-search-status'),results=document.getElementById('knowledge-search-results');
 if(!form||!input||!mode||!submit||!status||!results)return;
 let epoch=0,busy=false;const node=(tag,value,klass)=>{const element=document.createElement(tag);if(value!==undefined)element.textContent=value;if(klass)element.className=klass;return element;};
 const sourcePattern=/^https:\/\/github\.com\/Vijay07012006\/SLACK_AI_AGENT\/blob\/[a-f0-9]{40}\/docs\/[a-z0-9-]+\.md#L\d+(?:-L\d+)?$/;
 function clear(){epoch++;results.replaceChildren();input.value='';status.textContent='Enter a short technical question.';busy=false;submit.disabled=false;}
 function draw(data,selectedMode){
  results.replaceChildren();
  if(data?.status!=='found'||!Array.isArray(data.results)){status.textContent=data?.status==='invalid'?'Enter a supported technical question without sensitive details.':data?.status==='unsupported'?'No matching evidence. No conclusion inferred.':'Evidence unavailable. No conclusion inferred.';return;}
  let count=0;
  for(const item of data.results.slice(0,4)){
   if(!item||typeof item.title!=='string'||item.title.length>180||typeof item.heading!=='string'||item.heading.length>180||typeof item.excerpt!=='string'||item.excerpt.length>1500)continue;
   if(selectedMode==='public'&&(item.kind!=='public-reviewed'||typeof item.source!=='string'||!sourcePattern.test(item.source)))continue;
   if(selectedMode==='workspace'&&(item.kind!=='workspace-owner'||item.source!==null))continue;
   const card=node('article',undefined,'knowledge-result'),tag=node('span',item.kind==='public-reviewed'?'Pinned public excerpt':'Recorded workspace evidence','tag');
   card.append(tag,node('h3',item.title),node('p',item.heading,'muted'),node('p',item.excerpt,'knowledge-excerpt'));
   if(item.kind==='public-reviewed'){const a=node('a','Read pinned source lines');a.href=item.source;a.target='_blank';a.rel='noopener noreferrer';card.append(a);}
   results.append(card);count++;
  }
  status.textContent=count?count+' matching evidence item'+(count===1?'':'s')+'.':'No matching evidence. No conclusion inferred.';
 }
 form.addEventListener('submit',async e=>{
  e.preventDefault();if(busy)return;
  const q=input.value.trim(),selectedMode=mode.value;
  if(!q||!['public','workspace'].includes(selectedMode))return;
  const request=++epoch;busy=true;submit.disabled=true;results.replaceChildren();status.textContent='Searching locally…';
  try{
   const r=await fetch('/knowledge/search',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json','x-agent-knowledge':'search'},body:JSON.stringify({query:q,mode:selectedMode}),cache:'no-store'});
   if(request!==epoch)return;
   if(r.status===401||r.status===403){clear();return;}
   const data=await r.json();if(request!==epoch)return;draw(data,selectedMode);
  }catch{if(request===epoch){results.replaceChildren();status.textContent='Search unavailable. No result inferred.';}}
  finally{if(request===epoch){busy=false;submit.disabled=false;}}
 });
 mode.addEventListener('change',clear);
 document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});
 window.addEventListener('pageshow',event=>{if(event.persisted)clear();});
 submit.disabled=false;
})();

(() => {
 const run=document.getElementById('evaluation-run'),refresh=document.getElementById('evaluation-refresh'),status=document.getElementById('evaluation-status'),history=document.getElementById('evaluation-history');
 if(!run||!refresh||!status||!history)return;
 const labels=['Retrieval hit@4','Unsupported abstention','Input screening','Scope isolation','Model-output contract'];
 const keys=['relevance','abstention','denial','visibility','parser'];let busy=false,epoch=0;
 const node=(tag,text,klass)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(klass)n.className=klass;return n;};
 function draw(items){
  history.replaceChildren();if(!Array.isArray(items))return;
  for(const item of items.slice(0,10)){
   if(!item||!/^contracts[.]v[0-9]{1,4}$/.test(item.version)||!/^([a-f0-9]{64})$/.test(item.datasetHash)||!/^([a-f0-9]{40})$/.test(item.catalogRevision)||!Array.isArray(item.categories)||item.categories.length!==5||typeof item.recordedAt!=='string'||!Number.isFinite(Date.parse(item.recordedAt)))continue;
   if(!item.categories.every((c,i)=>c&&c.category===keys[i]&&Number.isInteger(c.total)&&c.total>0&&c.total<=100&&Number.isInteger(c.passed)&&c.passed>=0&&c.passed<=c.total))continue;
   const card=node('article',undefined,'knowledge-result'),passed=item.categories.reduce((a,c)=>a+c.passed,0),total=item.categories.reduce((a,c)=>a+c.total,0);
   card.append(node('span',item.version,'tag'),node('h3',passed+' / '+total+' fictional checks passed'),node('p',new Date(item.recordedAt).toLocaleString(),'muted'));
   for(const [i,c] of item.categories.entries())card.append(node('p',labels[i]+': '+c.passed+' / '+c.total));
   card.append(node('p','Dataset '+item.datasetHash.slice(0,12)+' · Catalog '+item.catalogRevision.slice(0,12),'muted'));history.append(card);
  }
 }
 async function request(record=false){
  if(busy)return;const request=++epoch;busy=true;run.disabled=refresh.disabled=true;
  status.textContent=record?'Evaluating fixed fictional contracts…':'Loading recorded evaluation summaries…';
  try{
   if(record){
    const r=await fetch('/knowledge/evaluations',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json','x-agent-workflow':'mutate'},body:JSON.stringify({action:'run'})});
    if(request!==epoch)return;
    if(!r.ok)throw Error('Unavailable');const result=await r.json();
    if(!['recorded','cooldown'].includes(result.status))throw Error('Unavailable');
    status.textContent=result.status==='recorded'?'Offline evaluation recorded. This is not live model accuracy.':'An evaluation was recorded within the last hour.';
   }
   const r=await fetch('/knowledge/evaluations',{credentials:'same-origin',cache:'no-store',headers:{'x-agent-workflow':'read'}});
   if(request!==epoch)return;if(!r.ok)throw Error('Unavailable');const result=await r.json();if(request!==epoch)return;draw(result.history);
   if(!record)status.textContent=history.childElementCount?'Recorded offline contract summaries. Not live model accuracy.':'No recorded evaluations. Run the offline suite to create a summary.';
  }catch{if(request===epoch){history.replaceChildren();status.textContent='Evaluation history unavailable. No outcome inferred.';}}
  finally{if(request===epoch){busy=false;run.disabled=refresh.disabled=false;}}
 }
 const clear=()=>{epoch++;busy=false;history.replaceChildren();run.disabled=refresh.disabled=false;status.textContent='Refresh history to see recorded summaries.';};
 run.addEventListener('click',()=>request(true));refresh.addEventListener('click',()=>request());document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});window.addEventListener('pageshow',e=>{if(e.persisted)clear();});
 run.disabled=refresh.disabled=false;
})();
