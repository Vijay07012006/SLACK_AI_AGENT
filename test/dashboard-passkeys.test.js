import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {randomBytes} from 'node:crypto';
import {SlackAIAgent} from '../index.js';
import {SESSION_COOKIE} from '../src/services/dashboard-http-auth.js';
import {passkeyConfiguration,validCounterTransition} from '../src/services/dashboard-passkeys.js';
import {renderLoginPage,loginHeaders} from '../src/dashboard/login.js';
import {renderDashboard,renderViewerDashboard,demoDashboardView} from '../src/dashboard/render.js';

test('exact HTTPS RP host, no forwarded origin/IP, strict counter monotonicity including synchronized zero counters',()=>{
 const token='a'.repeat(43),origin='https://agent.example.invalid';
 const cfg=passkeyConfiguration({DASHBOARD_TOKEN:token,DASHBOARD_ORIGIN:origin});assert.equal(cfg.origin,origin);assert.equal(cfg.rpID,'agent.example.invalid');
 assert.equal(passkeyConfiguration({DASHBOARD_TOKEN:token,DASHBOARD_ORIGIN:'https://localhost:4321'}).rpID,'localhost');
 for(const v of ['http://agent.example.invalid','https://127.0.0.1','https://agent.example.invalid/path','https://user@agent.example.invalid','https://other.invalid/?x=1','null'])assert.equal(passkeyConfiguration({DASHBOARD_TOKEN:token,DASHBOARD_ORIGIN:v}),null);
 assert.notEqual(cfg.credentialVersion,passkeyConfiguration({DASHBOARD_TOKEN:'b'.repeat(43),DASHBOARD_ORIGIN:origin}).credentialVersion);
 for(const [prev,next] of [[0,0],[0,1],[1,2],[4294967294,4294967295]])assert.equal(validCounterTransition(prev,next),true);
 for(const [prev,next] of [[1,1],[2,1],[1,0],[0,-1],[0,4294967296],[NaN,1],[1,1.5],['1',2]])assert.equal(validCounterTransition(prev,next),false);
});
test('optional same-origin script only with explicit passkey view, no token reflection or viewer/demo passkey controls',()=>{
 const page=renderLoginPage({passkeyEnabled:true,error:'<script>evil</script>'});
 assert.match(page,/id="passkey-login" disabled/);assert.match(page,/src="\/dashboard-assets\/passkeys\.js"/);assert.match(page,/name="password" type="password"/);assert.doesNotMatch(page,/evil|https?:\/\/|style=/);
 assert.doesNotMatch(renderLoginPage(),/passkeys\.js|passkey-login/);
 const headers={};loginHeaders({set(k,v){headers[k]=v;}},{passkeyEnabled:true});assert.match(headers['Content-Security-Policy'],/script-src 'self'; connect-src 'self'/);assert.doesNotMatch(headers['Content-Security-Policy'],/unsafe-inline|unsafe-eval|\*/);
 assert.match(renderDashboard({sessionAuthenticated:true,passkeyEnabled:true}),/id="passkey-security"/);
 assert.doesNotMatch(renderDashboard({passkeyEnabled:true}),/id="passkey-security"/);
 assert.doesNotMatch(renderViewerDashboard(5,{sessionAuthenticated:true}),/id="passkey-security|passkeys.js/);
 assert.doesNotMatch(renderDashboard({...demoDashboardView(),passkeyEnabled:true,sessionAuthenticated:true}),/id="passkey-security|passkeys.js/);
});
test('actual HTTPS-origin constrained routes reject viewer/API/wrong proof/forged origin and separate ceremony budgets; no raw credentials returned',async()=>{
 const old=Object.fromEntries(['DASHBOARD_TOKEN','DASHBOARD_VIEWER_TOKEN','DASHBOARD_ORIGIN'].map(k=>[k,process.env[k]]));
 const origin='https://agent.example.invalid',token='a'.repeat(43),viewerToken='b'.repeat(43),ownerRaw=randomBytes(32).toString('base64url'),viewerRaw=randomBytes(32).toString('base64url'),ceremonyRaw=randomBytes(32).toString('base64url');
 Object.assign(process.env,{DASHBOARD_TOKEN:token,DASHBOARD_VIEWER_TOKEN:viewerToken,DASHBOARD_ORIGIN:origin});
 const a=Object.assign(Object.create(SlackAIAgent.prototype),{app:express(),ready:true,readOnly:false,stopping:false});
 const calls=[];let limited=false;
 a.dashboardSessionStore={resolve:async raw=>raw===ownerRaw?'owner':raw===viewerRaw?'viewer':null};
 a.pool={connect(){throw Error('Unexpected DB');}};
 a.dashboardPasskeyStore={
  reserve:async kind=>{calls.push(['reserve',kind]);return !limited;},
  count:async()=>0,
  registrationOptions:async(_cfg,session)=>{calls.push(['registerOptions',session===ownerRaw]);return {raw:ceremonyRaw,options:{challenge:'synthetic-public-challenge'}};},
  authenticationOptions:async(_cfg,session)=>{calls.push(['loginOptions',session===null]);return {raw:ceremonyRaw,options:{challenge:'synthetic-public-challenge'}};},
  consume:async(kind,_cfg,session,raw)=>{calls.push(['consume',kind,session===ownerRaw,raw===ceremonyRaw]);return null;},
  revokeAll:async()=>({currentRevoked:false})
 };
 a.setupExpress();const server=a.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port,owner={cookie:SESSION_COOKIE+'='+ownerRaw,'sec-fetch-site':'same-origin'},viewer={cookie:SESSION_COOKIE+'='+viewerRaw,'sec-fetch-site':'same-origin'},gate={origin,'x-agent-passkey':'ceremony','content-type':'application/json'};
 const post=(path,headers={},body={})=>fetch(base+path,{method:'POST',headers,body:JSON.stringify(body),redirect:'manual'});
 try{
  assert.equal((await post('/passkeys/register/options',{...gate,...viewer},{token})).status,403);
  assert.equal((await post('/passkeys/register/options',{...gate,authorization:'Bearer '+token},{token})).status,403);
  assert.equal((await post('/passkeys/register/options',{...gate,...owner,origin:'https://forged.invalid'},{token})).status,403);
  assert.equal((await post('/passkeys/register/options',{...owner,origin,'content-type':'application/json'},{token})).status,403);
  assert.deepEqual(calls,[]);
  assert.equal((await post('/passkeys/register/options',{...gate,...owner},{token:viewerToken})).status,401);
  assert.deepEqual(calls,[['reserve','register']]);
  const options=await post('/passkeys/register/options',{...gate,...owner},{token});assert.equal(options.status,200);
  const c=options.headers.get('set-cookie');assert.match(c,/__Host-slack-agent-passkey-ceremony=.*; Path=\/; Max-Age=120; HttpOnly; Secure; SameSite=Strict/);
  assert.doesNotMatch(await options.text(),new RegExp(token));
  const cookie=owner.cookie+'; '+c.split(';')[0];
  assert.equal((await post('/passkeys/register/verify',{...gate,...owner,cookie},{response:{}})).status,401);
  assert.deepEqual(calls.at(-1),['consume','register',true,true]);
  limited=true;assert.equal((await post('/passkeys/login/options',gate,{})).status,429);assert.deepEqual(calls.at(-1),['reserve','login']);
  limited=false;const login=await post('/passkeys/login/options',gate,{});assert.equal(login.status,200);assert.deepEqual(calls.at(-1),['loginOptions',true]);
  assert.equal((await post('/passkeys/revoke',{...gate,...owner},{token:'wrong'})).status,401);
  assert.equal((await post('/passkeys/revoke',{...gate,...owner},{token})).status,200);
  a.readOnly=true;assert.equal((await post('/passkeys/login/options',gate,{})).status,503);
  const page=await fetch(base+'/login');assert.equal(page.status,200);assert.doesNotMatch(await page.text(),/passkeys\.js/);
 }finally{await new Promise(r=>server.close(r));for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
