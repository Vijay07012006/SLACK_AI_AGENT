import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import http from 'node:http';
import {SlackAIAgent} from '../index.js';
import {dashboardOrigin,SESSION_COOKIE} from '../src/services/dashboard-http-auth.js';

const owner='a'.repeat(43),viewer='b'.repeat(43),origin='https://agent.example.invalid';
const basic=(name,value)=>'Basic '+Buffer.from(name+':'+value).toString('base64');
const browser={'sec-fetch-site':'same-origin','sec-fetch-mode':'navigate','accept':'text/html'};
const token=()=>randomBytes(32).toString('base64url');

test('trusted configured origin is HTTPS and never derived from Host',()=>{
 assert.equal(dashboardOrigin({RENDER_EXTERNAL_URL:origin}),origin);
 assert.equal(dashboardOrigin({DASHBOARD_ORIGIN:origin+'/'}),origin);
 for(const value of ['http://agent.example.invalid','https://user@agent.example.invalid','https://agent.example.invalid/a','https://agent.example.invalid/?x=1','https://agent.example.invalid/#x','https://AGENT.example.invalid','null',''])assert.equal(dashboardOrigin({DASHBOARD_ORIGIN:value,RENDER_EXTERNAL_URL:origin}),null);
});
test('real dashboard HTTP session routes fail closed, preserve role boundaries and rotate/revoke sessions',async()=>{
 const keys=['DASHBOARD_TOKEN','DASHBOARD_VIEWER_TOKEN','DASHBOARD_ORIGIN','RENDER_EXTERNAL_URL'];
 const prev=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 Object.assign(process.env,{DASHBOARD_TOKEN:owner,DASHBOARD_VIEWER_TOKEN:viewer,DASHBOARD_ORIGIN:origin});
 const app=express(),agent=Object.create(SlackAIAgent.prototype);agent.app=app;agent.ready=true;agent.thresholds={dm:85};
 const sessions=new Map(),calls=[];let denied=false,failRevoke=false,failResolve=false;
 agent.dashboardSessionStore={
  reserveLoginAttempt:async role=>{calls.push('reserve:'+role);return !denied;},
  issue:async(role,credential)=>{calls.push('issue:'+role);const raw=token();sessions.set(raw,{role,credential});return raw;},
  resolve:async(raw,env)=>{calls.push('resolve');if(failResolve)throw Error('secret synthetic db failure');const s=sessions.get(raw);if(!s||s.expired)return null;return (s.role==='owner'?env.DASHBOARD_TOKEN:env.DASHBOARD_VIEWER_TOKEN)===s.credential?s.role:null;},
  revoke:async raw=>{calls.push('revoke');if(failRevoke)throw Error('synthetic failure');return sessions.delete(raw);}
 };
 agent.pool={connect:async()=>{calls.push('db');return {query:async sql=>({rows:sql.includes('COUNT(*)')?[{count:'5'}]:[]}),release(){}};}};
 agent.setupExpress();
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port;
 const req=(path,options={})=>new Promise((resolve,reject)=>{
   const request=http.request(base+path,{method:options.method??'GET',headers:options.headers??{}},response=>{
    const chunks=[];response.on('data',c=>chunks.push(c));response.on('end',()=>resolve({status:response.statusCode,headers:{get:name=>{const v=response.headers[name.toLowerCase()];return Array.isArray(v)?v[0]:v??null;}},text:async()=>Buffer.concat(chunks).toString('utf8')}));
   });request.on('error',reject);request.end(options.body?.toString());
 });
 const login=(username,password,headers={})=>req('/login',{method:'POST',headers:{origin,'sec-fetch-site':'same-origin','content-type':'application/x-www-form-urlencoded',...headers},body:new URLSearchParams({username,password})});
 const cookieFrom=res=>res.headers.get('set-cookie')?.split(';')[0];
 try{
   const missing=await req('/dashboard',{headers:browser});assert.equal(missing.status,303);assert.equal(missing.headers.get('location'),'/login');assert.equal(missing.headers.get('www-authenticate'),null);
   const cached=await req('/dashboard',{headers:{...browser,authorization:basic('admin',owner)}});assert.equal(cached.status,303);assert.equal(calls.length,0);
   const loginGet=await req('/login',{headers:{...browser,authorization:basic('admin',owner)}});assert.equal(loginGet.status,200);assert.match(await loginGet.text(),/name="password"/);assert.equal(calls.length,0);
   assert.equal((await login('admin',owner,{origin:'https://forged.example.invalid','x-forwarded-host':'agent.example.invalid'})).status,403);
   assert.equal((await login('admin',owner,{'sec-fetch-site':'cross-site'})).status,403);
   assert.equal((await req('/login',{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'admin',password:owner})})).status,403);
   assert.equal(calls.length,0);
   const bad=await login('admin','<script>alert(1)</script>');assert.equal(bad.status,401);assert.doesNotMatch(await bad.text(),/<script|alert\(1\)/);assert.deepEqual(calls.splice(0),['reserve:owner']);
   denied=true;const limit=await login('admin',owner);assert.equal(limit.status,429);assert.equal(limit.headers.get('set-cookie'),null);assert.deepEqual(calls.splice(0),['reserve:owner']);denied=false;
   const fixed=token(),res=await login('admin',owner,{cookie:SESSION_COOKIE+'='+fixed,authorization:basic('admin',owner)});
   assert.equal(res.status,303);assert.equal(res.headers.get('cache-control'),'no-store');assert.equal(res.headers.get('location'),'/dashboard');assert.match(res.headers.get('set-cookie'),/; Path=\/; Max-Age=604800; HttpOnly; Secure; SameSite=Strict$/);
   const ownerCookie=cookieFrom(res);const raw=ownerCookie.split('=')[1];assert.notEqual(raw,fixed);assert.notEqual(raw,owner);assert.deepEqual(calls.splice(0),['reserve:owner','revoke','issue:owner']);
   const dash=await req('/dashboard',{headers:{...browser,cookie:ownerCookie,authorization:basic('admin',owner)}});assert.equal(dash.status,200);assert.match(await dash.text(),/Run integration check/);assert.deepEqual(calls.splice(0),['resolve','db']);
   const noOrigin=await req('/ops/self-test',{method:'POST',headers:{cookie:ownerCookie,'x-agent-check':'run'}});assert.equal(noOrigin.status,403);assert.equal(calls.length,0);
   const cross=await req('/ops/self-test',{method:'POST',headers:{cookie:ownerCookie,'x-agent-check':'run',origin:'https://forged.example.invalid'}});assert.equal(cross.status,403);assert.equal(calls.length,0);
   const noCheckHeader=await req('/ops/self-test',{method:'POST',headers:{cookie:ownerCookie,origin,'sec-fetch-site':'same-origin'}});assert.equal(noCheckHeader.status,403);assert.deepEqual(calls.splice(0),['resolve']);assert.equal(agent.checkRunning,undefined);
   agent.ready=false;
   const permitted=await req('/ops/self-test',{method:'POST',headers:{cookie:ownerCookie,origin,'x-agent-check':'run','sec-fetch-site':'same-origin',authorization:basic('admin',owner)}});assert.equal(permitted.status,503);assert.match(await permitted.text(),/not_ready/);assert.deepEqual(calls.splice(0),['resolve']);agent.ready=true;
   failResolve=true;const unavailable=await req('/status',{headers:{cookie:ownerCookie}});assert.equal(unavailable.status,503);assert.doesNotMatch(await unavailable.text(),/secret synthetic/);assert.deepEqual(calls.splice(0),['resolve']);failResolve=false;
   assert.equal((await req('/status',{headers:{cookie:ownerCookie,authorization:'Bearer '+owner}})).status,401);assert.equal(calls.length,0);
   assert.equal((await req('/status',{headers:{cookie:SESSION_COOKIE+'=invalid',authorization:basic('admin',owner)}})).status,401);
   assert.equal((await req('/status',{headers:{cookie:ownerCookie+'; '+ownerCookie}})).status,401);assert.equal(calls.length,0);
   assert.equal((await req('/status',{headers:{authorization:'Bearer '+owner}})).status,200);assert.equal(calls.length,0);
   const viewerLogin=await login('viewer',viewer);const viewerCookie=cookieFrom(viewerLogin);assert.equal(viewerLogin.status,303);calls.splice(0);
   const viewerPage=await req('/dashboard',{headers:{...browser,cookie:viewerCookie}});assert.equal(viewerPage.status,200);assert.doesNotMatch(await viewerPage.text(),/Run integration check|audit-history-data/);calls.splice(0);
   assert.equal((await req('/status',{headers:{cookie:viewerCookie}})).status,403);
   assert.equal((await req('/ops/self-test',{method:'POST',headers:{cookie:viewerCookie,origin,'x-agent-check':'run'}})).status,403);
   assert.deepEqual(calls.splice(0),['resolve','resolve']);
   sessions.get(raw).expired=true;const expired=await req('/dashboard',{headers:{...browser,cookie:ownerCookie}});assert.equal(expired.status,303);assert.equal(expired.headers.get('location'),'/login');calls.splice(0);
   sessions.get(raw).expired=false;process.env.DASHBOARD_TOKEN='z'.repeat(43);
   assert.equal((await req('/status',{headers:{cookie:ownerCookie}})).status,401);process.env.DASHBOARD_TOKEN=owner;calls.splice(0);
   const logoutBad=await req('/logout',{method:'POST',headers:{cookie:ownerCookie,origin:'https://forged.example.invalid'}});assert.equal(logoutBad.status,403);assert.equal(calls.length,0);
   failRevoke=true;const logoutFailure=await req('/logout',{method:'POST',headers:{cookie:ownerCookie,origin}});assert.equal(logoutFailure.status,503);assert.equal(logoutFailure.headers.get('set-cookie'),null);assert(sessions.has(raw));failRevoke=false;
   const logout=await req('/logout',{method:'POST',headers:{cookie:ownerCookie,origin}});assert.equal(logout.status,303);assert.match(logout.headers.get('set-cookie'),/Max-Age=0/);assert(!sessions.has(raw));
   assert.equal((await req('/dashboard',{headers:{...browser,cookie:ownerCookie,authorization:basic('admin',owner)}})).status,303);
 }finally{await new Promise(r=>server.close(r));for(const [k,v] of Object.entries(prev)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
