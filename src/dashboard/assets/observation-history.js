(() => {
 const capture=document.getElementById('observation-capture'),load=document.getElementById('observation-load'),status=document.getElementById('observation-history-status'),list=document.getElementById('observation-history-list'),chart=document.getElementById('observation-history-chart');
 if(!capture||!load||!status||!list||!chart)return;
 let busy=false,epoch=0;
 const node=(tag,text,klass)=>{const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(klass)n.className=klass;return n;};
 const integer=(n,max=5400000)=>Number.isInteger(n)&&n>=0&&n<=max;
 const count=new Intl.NumberFormat();
 function valid(x){
  return x&&typeof x.recordedAt==='string'&&x.recordedAt.length===24&&Number.isFinite(Date.parse(x.recordedAt))&&integer(x.observedMinutes,60)&&x.observedMinutes>0&&['count','handled','notCompleted','error','aborted'].every(k=>integer(x[k]))&&x.count===x.handled+x.notCompleted+x.error+x.aborted&&typeof x.saturated==='boolean'&&typeof x.clamped==='boolean'&&(x.count===0?x.meanMs===null&&x.maxMs===null&&!x.saturated&&!x.clamped:integer(x.meanMs,120000)&&integer(x.maxMs,120000)&&x.meanMs<=x.maxMs);
 }
 function draw(items){
  list.replaceChildren();chart.replaceChildren();if(!Array.isArray(items))return;
  const records=items.slice(0,24).filter(valid);
  if(!records.length)return;
  chart.append(node('h3','Observed samples per capture'),node('p','Separate snapshots, not cumulative totals. Shorter windows and capped samples are labeled.','muted'));
  const bars=node('div',undefined,'observation-bars'),max=Math.max(1,...records.map(x=>x.count));
  for(const item of records.slice(0,12).reverse()){
   const bar=node('div',undefined,'observation-bar'),meter=node('meter'),label=new Date(item.recordedAt).toLocaleString()+' · '+item.observedMinutes+' min';
   meter.min=0;meter.max=max;meter.value=item.count;meter.setAttribute('aria-label',count.format(item.count)+' samples, '+label);
   bar.append(node('span',label),meter,node('strong',count.format(item.count)+(item.saturated?' +':'')));bars.append(bar);
  }
  chart.append(bars);
  for(const item of records){
   const card=node('article',undefined,'knowledge-result'),label=new Date(item.recordedAt).toLocaleString();
   card.append(node('span',item.observedMinutes+' observed minute bucket(s)','tag'),node('h3',count.format(item.count)+(item.saturated?' +':'')+' samples · '+label),node('p','Handled '+count.format(item.handled)+' · Not completed '+count.format(item.notCompleted)+' · Errors '+count.format(item.error)+' · Interrupted '+count.format(item.aborted),'muted'),node('p',item.count?'Mean '+count.format(item.meanMs)+' ms · Max '+count.format(item.maxMs)+' ms'+(item.clamped?' (latency capped)':''):'No samples. No latency inferred.'));
   list.append(card);
  }
 }
 async function request(record=false){
  if(busy)return;const id=++epoch;busy=true;capture.disabled=load.disabled=true;status.textContent=record?'Capturing scoped aggregate…':'Loading recorded observations…';
  try{
   if(record){
    const r=await fetch('/observations/history',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json','x-agent-workflow':'mutate'},body:JSON.stringify({action:'capture'})});
    if(id!==epoch)return;if(!r.ok)throw Error('Unavailable');const data=await r.json();if(!['recorded','cooldown'].includes(data.status))throw Error('Unavailable');status.textContent=data.status==='recorded'?'Captured authorized process samples. Not service uptime.':'Snapshot already recorded within the last hour.';
   }
   const r=await fetch('/observations/history',{credentials:'same-origin',cache:'no-store',headers:{'x-agent-workflow':'read'}});
   if(id!==epoch)return;if(!r.ok)throw Error('Unavailable');const data=await r.json();if(id!==epoch)return;draw(data.history);
   if(!record)status.textContent=list.childElementCount?'Recorded snapshots only; do not sum windows.':'No captured observations yet. No historical activity inferred.';
  }catch{if(id===epoch){list.replaceChildren();chart.replaceChildren();status.textContent='Observation history unavailable. No outcome inferred.';}}
  finally{if(id===epoch){busy=false;capture.disabled=load.disabled=false;}}
 }
 const clear=()=>{epoch++;busy=false;list.replaceChildren();chart.replaceChildren();capture.disabled=load.disabled=false;status.textContent='Load observation history to review recorded snapshots.';};
 capture.addEventListener('click',()=>request(true));load.addEventListener('click',()=>request());document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});window.addEventListener('pageshow',e=>{if(e.persisted)clear();});capture.disabled=load.disabled=false;
})();
