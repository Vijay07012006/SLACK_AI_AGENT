(() => {
 const collect=document.getElementById('incident-collect'),load=document.getElementById('incident-load'),status=document.getElementById('incident-status'),list=document.getElementById('incident-list');
 if(!collect||!load||!status||!list)return;
 const groupKeys=['workflow_failed','workflow_recovery','ci_failure','evaluation_failure'],eventNames={created:'Opened',observed:'New evidence',reopened:'Reopened by newer evidence',acknowledged:'Acknowledged',resolved:'Resolved manually',manual_reopened:'Reopened manually'};
 const labels={open:'Open',acknowledged:'Acknowledged',resolved:'Resolved'};
 const node=(tag,text,klass)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(klass)n.className=klass;return n;};
 const date=x=>typeof x==='string'&&x.length===24&&Number.isFinite(Date.parse(x));
 const textOk=x=>typeof x==='string'&&x.length>0&&x.length<=400;
 let busy=false,epoch=0;
 function setBusy(v){busy=v;collect.disabled=load.disabled=v;for(const button of list.querySelectorAll('button'))button.disabled=v||button.dataset.capacity==='true';}
 function draw(items){
  list.replaceChildren();if(!Array.isArray(items))return;
  for(const item of items.slice(0,4)){
   if(!item||!groupKeys.includes(item.group)||!Object.hasOwn(labels,item.state)||!['medium','high'].includes(item.severity)||!textOk(item.label)||!textOk(item.playbook)||!Number.isInteger(item.version)||item.version<0||item.version>99||!Number.isInteger(item.evidenceCount)||item.evidenceCount<1||item.evidenceCount>500||!date(item.evidenceAt)||!Array.isArray(item.timeline)||item.timeline.length!==item.version+1||!item.timeline.every((e,i)=>e&&e.version===i&&date(e.at)&&Object.hasOwn(eventNames,e.event)))continue;
   const card=node('article',undefined,'knowledge-result');
   card.append(node('span',item.severity==='high'?'HIGH · '+labels[item.state]:'MEDIUM · '+labels[item.state],'tag'),node('h3',item.label),node('p',item.evidenceCount+' matching recorded evidence item(s) at last observation · '+new Date(item.evidenceAt).toLocaleString(),'muted'),node('p',item.playbook));
   const history=node('details'),summary=node('summary','Review timeline ('+item.timeline.length+' events)'),entries=node('ol');history.append(summary);
   for(const e of item.timeline.slice().reverse())entries.append(node('li',eventNames[e.event]+' · '+new Date(e.at).toLocaleString()));
   history.append(entries);card.append(history);
   const action=item.state==='open'?'acknowledge':item.state==='acknowledged'?'resolve':'reopen',button=node('button',action==='acknowledge'?'Acknowledge':action==='resolve'?'Mark resolved':'Reopen','reset');
   button.type='button';button.dataset.capacity=String(item.version>=99);button.disabled=busy||item.version>=99;button.addEventListener('click',()=>request({action,group:item.group,version:item.version}));card.append(button);if(item.version>=99)card.append(node('p','Timeline capacity reached. History retained; further updates unavailable.','muted'));list.append(card);
  }
 }
 async function request(body){
  if(busy)return;const id=++epoch;setBusy(true);status.textContent=body?'Recording authorized ledger change…':'Loading recorded incidents…';
  try{
   const r=await fetch('/incidents',body?{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json','x-agent-workflow':'mutate'},body:JSON.stringify(body)}:{credentials:'same-origin',cache:'no-store',headers:{'x-agent-workflow':'read'}});
   if(id!==epoch)return;if(!r.ok)throw Error('Unavailable');
   const result=await r.json();if(id!==epoch)return;draw(result.incidents);
   status.textContent=body?(body.action==='refresh'?result.changed+' incident group(s) changed. No live health inferred.':'Incident state recorded. No remediation was executed.'):(list.childElementCount?'Recorded incident review only; not current health.':'No incident groups recorded. Current health is unknown.');
  }catch{if(id===epoch){list.replaceChildren();status.textContent='Ledger unavailable or changed. Load again before retrying. No outcome inferred.';}}
  finally{if(id===epoch)setBusy(false);}
 }
 const clear=()=>{epoch++;list.replaceChildren();setBusy(false);status.textContent='Load incident ledger to review recorded history.';};
 collect.addEventListener('click',()=>request({action:'refresh'}));load.addEventListener('click',()=>request());document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});window.addEventListener('pageshow',e=>{if(e.persisted)clear();});setBusy(false);
})();
