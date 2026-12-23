(() => {
 const load=document.getElementById('connector-load'),search=document.getElementById('connector-search'),filter=document.getElementById('connector-filter'),status=document.getElementById('connector-status'),list=document.getElementById('connector-list');
 if(!load||!search||!filter||!status||!list)return;
 const ids=['postgres','slack','groq','sheets','email','github_public','github_signed','render','workspace_install'];
 const configs={configured:'Configured',incomplete:'Needs configuration',not_configured:'Not configured',disabled:'Disabled',unsupported:'Not supported',unknown:'Unknown'};
 const evidence={process_observed:'Local connection/channel observed',local_client_initialized:'Local client initialized',process_reported_ready:'Process reports ready',recorded_success:'Recorded success',recorded_failure:'Recorded failure',recorded_review:'Recorded result needs review',recorded_none:'No record in last seven days',recorded_unavailable:'Recorded evidence unavailable',not_verified:'Not verified',not_applicable:'Not applicable'};
 const categories={storage:'Storage',messaging:'Messaging',ai:'AI',engineering:'Engineering'};
 const anchors={postgres:'#workflow-engine',slack:'#security-center',groq:'#knowledge-search',sheets:'#security-center',email:'#security-center',github_public:'#github-release',github_signed:'#github-release',render:'#overview',workspace_install:'#slack-installation'};
 const node=(tag,text,klass)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(klass)n.className=klass;return n;};
 const safeText=x=>typeof x==='string'&&x.length>0&&x.length<=400;
 const valid=x=>x&&ids.includes(x.id)&&Object.hasOwn(configs,x.configuration)&&Object.hasOwn(evidence,x.processEvidence)&&Object.hasOwn(evidence,x.recordedEvidence)&&Object.hasOwn(categories,x.category)&&x.anchor===anchors[x.id]&&[x.name,x.capability,x.boundary].every(safeText);
 let records=[],epoch=0,busy=false;
 function draw(){
  list.replaceChildren();const term=search.value.trim().toLowerCase(),chosen=filter.value;
  const matches=records.filter(x=>(chosen==='all'||x.configuration===chosen)&&[x.name,x.capability,categories[x.category]].join(' ').toLowerCase().includes(term));
  for(const item of matches){
   const card=node('article',undefined,'knowledge-result');
   card.append(node('span',categories[item.category]+' · '+configs[item.configuration],'tag'),node('h3',item.name),node('p',item.capability));
   const details=node('details');details.append(node('summary','Inspect evidence and boundary'),node('p','Configuration: '+configs[item.configuration]),node('p','Local state: '+evidence[item.processEvidence]),node('p','Scoped history: '+evidence[item.recordedEvidence]),node('p',item.boundary,'muted'));
   if(document.getElementById(item.anchor.slice(1))){const a=node('a','Open related console section');a.href=item.anchor;details.append(a);}
   card.append(details);list.append(card);
  }
  status.textContent=matches.length+' of '+records.length+' supported or explicitly disabled catalog entries shown. Configuration is not provider health.';
 }
 async function request(){
  if(busy)return;const id=++epoch;busy=true;load.disabled=search.disabled=filter.disabled=true;records=[];list.replaceChildren();status.textContent='Loading safe connector projection…';
  try{
   const r=await fetch('/connectors/catalog',{credentials:'same-origin',cache:'no-store',headers:{'x-agent-workflow':'read'}});
   if(id!==epoch)return;if(!r.ok)throw Error('Unavailable');const data=await r.json();if(id!==epoch)return;
   if(!Array.isArray(data.catalog)||data.catalog.length!==ids.length||!data.catalog.every(valid)||new Set(data.catalog.map(x=>x.id)).size!==ids.length)throw Error('Invalid catalog');
   records=data.catalog;draw();search.disabled=filter.disabled=false;
  }catch{if(id===epoch){records=[];list.replaceChildren();status.textContent='Catalog unavailable. No provider state inferred.';}}
  finally{if(id===epoch){busy=false;load.disabled=false;}}
 }
 function clear(){epoch++;records=[];list.replaceChildren();search.value='';filter.value='all';search.disabled=filter.disabled=true;busy=false;load.disabled=false;status.textContent='Load catalog to inspect recorded configuration status.';}
 load.addEventListener('click',request);search.addEventListener('input',draw);filter.addEventListener('change',draw);
 document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});window.addEventListener('pageshow',e=>{if(e.persisted)clear();});load.disabled=false;
})();
