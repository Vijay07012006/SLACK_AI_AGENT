'use strict';
(function(){
 const login=document.getElementById('passkey-login'),panel=document.getElementById('passkey-security');
 if(!login&&!panel)return;
 const compatible=window.isSecureContext&&typeof PublicKeyCredential==='function'&&typeof PublicKeyCredential.parseCreationOptionsFromJSON==='function'&&typeof PublicKeyCredential.parseRequestOptionsFromJSON==='function'&&typeof navigator.credentials?.create==='function'&&typeof navigator.credentials?.get==='function';
 const status=document.getElementById(login?'passkey-login-status':'passkey-status');
 let busy=false;
 function show(message){status.textContent=message;}
 async function request(path,body){
  const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-Agent-Passkey':'ceremony'},body:JSON.stringify(body),credentials:'same-origin',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(15000)});
  if(response.redirected||response.url!==location.origin+path||!response.ok||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''))throw Error('Unavailable');
  const text=await response.text();if(text.length>32768)throw Error('Unavailable');return JSON.parse(text);
 }
 if(login){
  login.disabled=!compatible;
  if(!compatible){show('Passkeys are unavailable in this browser. Use your existing dashboard token.');return;}
  login.addEventListener('click',async()=>{
   if(busy)return;busy=true;login.disabled=true;
   try{
    show('Choose your enrolled owner passkey and verify on your device.');
    const options=await request('/passkeys/login/options',{});
    const result=await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options)});
    if(!result||typeof result.toJSON!=='function')throw Error('Unavailable');
    const response=await request('/passkeys/login/verify',{response:result.toJSON()});
    if(response.status!=='signed_in')throw Error('Unavailable');location.replace('/dashboard');
   }catch{show('Passkey sign-in was not completed. Try again or use your existing dashboard token.');}
   finally{busy=false;login.disabled=false;}
  });return;
 }
 const token=document.getElementById('passkey-token'),enroll=document.getElementById('passkey-enroll'),revoke=document.getElementById('passkey-revoke'),countText=document.getElementById('passkey-count');
 let count=null,epoch=0;
 function buttons(){enroll.disabled=!compatible||busy||count===null||count>=5;revoke.disabled=busy||count===null||count===0;}
 async function refresh(){
  const generation=++epoch;try{
   const r=await fetch('/passkeys/status',{credentials:'same-origin',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(10000)});
   if(r.status===401||r.status===403||r.type==='opaqueredirect'){location.replace('/login');return;}
   if(!r.ok||r.redirected||r.url!==location.origin+'/passkeys/status'||!/^application\/json(?:\s*;|$)/i.test(r.headers.get('content-type')??''))throw Error('Unavailable');
   const text=await r.text();if(text.length>1024)throw Error('Unavailable');const data=JSON.parse(text);if(!Number.isInteger(data.count)||data.count<0||data.count>5||data.limit!==5)throw Error('Unavailable');
   if(generation!==epoch)return;count=data.count;countText.textContent=count+' of 5 active owner passkeys';
  }catch{if(generation!==epoch)return;count=null;countText.textContent='Passkey management unavailable. Token sign-in remains available.';}finally{buttons();}
 }
 document.addEventListener('visibilitychange',()=>{if(document.hidden){epoch++;token.value='';count=null;buttons();}else void refresh();});
 enroll.addEventListener('click',async()=>{
  if(busy||enroll.disabled)return;if(!token.value){show('Enter your current owner token privately to continue.');token.focus();return;}
  busy=true;buttons();let proof=token.value;token.value='';
  try{
   show('Verify on your trusted device to enroll.');
   const options=await request('/passkeys/register/options',{token:proof});proof='';
   const credential=await navigator.credentials.create({publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options)});
   if(!credential||typeof credential.toJSON!=='function')throw Error('Unavailable');
   const result=await request('/passkeys/register/verify',{response:credential.toJSON()});
   if(result.status!=='registered')throw Error('Unavailable');show('Passkey enrolled. Keep your existing token for recovery.');
  }catch{show('Enrollment was not completed. Refresh status or use token recovery.');}
  finally{proof='';busy=false;token.value='';void refresh();}
 });
 revoke.addEventListener('click',async()=>{
  if(busy||revoke.disabled)return;if(!token.value){show('Enter your current owner token privately to revoke passkeys.');token.focus();return;}
  if(!window.confirm('Revoke every enrolled owner passkey and end passkey-backed sessions? Existing token sign-in stays available.')){token.value='';return;}
  busy=true;buttons();let proof=token.value;token.value='';
  try{const result=await request('/passkeys/revoke',{token:proof});proof='';if(result.status!=='revoked')throw Error('Unavailable');
   if(result.currentRevoked===true){location.replace('/login');return;}show('Passkeys revoked and their sessions ended. Your token session is unchanged.');
  }catch{show('Revocation was not confirmed. Refresh status before repeating.');}
  finally{proof='';busy=false;token.value='';void refresh();}
 });
 if(!compatible)show('This browser does not support the required passkey API. Token recovery remains available.');
 void refresh();
})();
