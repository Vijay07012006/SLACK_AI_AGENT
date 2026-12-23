(() => {
 const load=document.getElementById('installation-status-load'),begin=document.getElementById('installation-begin'),finalize=document.getElementById('installation-finalize'),status=document.getElementById('installation-status');
 if(!load||!begin||!finalize||!status)return;
 const labels={available:'Ready for explicit Slack approval. This does not activate another workspace.',awaiting_callback:'Authorization started; return from Slack in this browser before finalizing.',awaiting_finalize:'Authorization staged. Finalize only if the separate app and workspace approval are correct.',quarantined:'Encrypted grant quarantined. No additional workspace is activated.',configuration_changed:'Configuration changed. Review the existing quarantined grant privately.',pending_other_session:'Another browser/session has a pending attempt. Wait for expiry.',review_required:'Previous exchange is uncertain or claimed. Inspect the separate app installation in Slack; do not retry automatically.',unavailable:'Installation readiness unavailable.'};
 let busy=false,epoch=0;
 function state(value){begin.disabled=value!=='available';finalize.disabled=value!=='awaiting_finalize';status.textContent=Object.hasOwn(labels,value)?labels[value]:labels.unavailable;}
 function safeAuthorizationUrl(value){
  if(typeof value!=='string'||value.length>2048)return null;
  try{const u=new URL(value),p=u.searchParams;
   if(u.origin!=='https://slack.com'||u.pathname!=='/oauth/v2/authorize'||u.username||u.password||u.hash||[...p.keys()].length!==5||!/^\d{1,30}[.]\d{1,30}$/.test(p.get('client_id')??'')||p.get('scope')!=='team:read'||p.get('redirect_uri')!==location.origin+'/slack/oauth/callback'||! /^[A-Za-z0-9_-]{43}$/.test(p.get('state')??'')||! /^T[A-Z0-9]{1,79}$/.test(p.get('team')??''))return null;
   return u.href;
  }catch{return null;}
 }
 async function request(action){
  if(busy)return;const id=++epoch;busy=true;load.disabled=begin.disabled=finalize.disabled=true;status.textContent='Checking installation state…';
  try{
   const options=action==='status'?{credentials:'same-origin',cache:'no-store',headers:{'x-agent-workflow':'read'}}:{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json','x-agent-workflow':'mutate'},body:JSON.stringify({action})};
   const r=await fetch('/slack/oauth/'+action,options);if(id!==epoch)return;
   if(r.status===404){status.textContent='OAuth installation is disabled or not configured. No provider request made.';return;}
   if(!r.ok)throw Error('Unavailable');const data=await r.json();if(id!==epoch)return;
   if(action==='begin'){const target=data.status==='authorization_required'?safeAuthorizationUrl(data.authorizeUrl):null;if(!target)throw Error('Unavailable');status.textContent='Opening Slack approval…';location.assign(target);return;}
   state(data.status);
  }catch{if(id===epoch){status.textContent='Installation status unavailable. Check status before attempting another action.';}}
  finally{if(id===epoch){busy=false;load.disabled=false;}}
 }
 const clear=()=>{epoch++;busy=false;load.disabled=false;begin.disabled=finalize.disabled=true;status.textContent='Check installation status before taking an action.';};
 load.addEventListener('click',()=>request('status'));begin.addEventListener('click',()=>request('begin'));finalize.addEventListener('click',()=>request('finalize'));
 document.addEventListener('visibilitychange',()=>{if(document.hidden)clear();});window.addEventListener('pageshow',e=>{if(e.persisted)clear();});load.disabled=false;
})();
