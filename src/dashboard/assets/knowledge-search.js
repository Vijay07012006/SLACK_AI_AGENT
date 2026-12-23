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
