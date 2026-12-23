import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import {SlackAIAgent} from '../index.js';
import {SESSION_COOKIE} from '../src/services/dashboard-http-auth.js';
import {renderDashboard,renderViewerDashboard,demoDashboardView} from '../src/dashboard/render.js';
import {validActionDay,createOperationsActionStore} from '../src/services/operations-actions.js';

test('fixed UTC calendar key and action kind reject arbitrary arguments before store access',async()=>{
 for(const value of ['2026-02-30','2026-12-1','2026-12-23/approve','https://example.invalid','<script>','0000-01-01','2026-12-23?x=1',undefined])assert.equal(validActionDay(value),false);
 assert.equal(validActionDay('2026-12-23'),true);
 const store=createOperationsActionStore({connect:()=>{throw Error('Unexpected DB');}});
 assert.deepEqual(await store.propose('x'),{state:'invalid'});
 assert.deepEqual(await store.decide('2026-12-23','execute'),{state:'invalid'});
});
test('owner session only action markup; no execution claim, viewer or public demo controls',()=>{
 const html=renderDashboard({sessionAuthenticated:true,totalCount:5,providerHistory:[],ready:true});
 assert.match(html,/id="action-center"/);assert.match(html,/Approval is a plan, never execution/);assert.match(html,/id="action-propose" disabled/);
 assert.doesNotMatch(renderDashboard({totalCount:5,providerHistory:[]}),/id="action-center"/);
 assert.doesNotMatch(renderViewerDashboard(5,{sessionAuthenticated:true}),/id="action-center"/);
 assert.doesNotMatch(renderDashboard(demoDashboardView()),/id="action-center"/);
});
test('actual HTTP routes require authenticated owner session, exact origin, strict no-body enum and header, never call provider',async()=>{
 const old=Object.fromEntries(['DASHBOARD_TOKEN','DASHBOARD_VIEWER_TOKEN','DASHBOARD_ORIGIN'].map(k=>[k,process.env[k]]));
 const ownerSecret='a'.repeat(43),viewerSecret='b'.repeat(43),origin='https://agent.example.invalid',rawOwner=randomBytes(32).toString('base64url'),rawViewer=randomBytes(32).toString('base64url'),day='2026-12-23';
 Object.assign(process.env,{DASHBOARD_TOKEN:ownerSecret,DASHBOARD_VIEWER_TOKEN:viewerSecret,DASHBOARD_ORIGIN:origin});
 const agent=Object.assign(Object.create(SlackAIAgent.prototype),{app:express(),ready:true,stopping:false,readOnly:false});
 let role='owner',error=false;const calls=[];
 agent.dashboardSessionStore={resolve:async(raw)=>raw===rawOwner?role:raw===rawViewer?'viewer':null};
 agent.pool={connect(){throw Error('Unexpected DB');}};
 agent.operationsActionStore={list:async()=>{calls.push('list');if(error)throw Error('PRIVATE_ERROR');return {today:day,proposals:[]};},propose:async date=>{calls.push(['propose',date]);return {state:'pending'};},decide:async(date,decision)=>{calls.push(['decide',date,decision]);return {state:decision};}};
 for(const name of ['webClient','groq','sheetsAuth','dependencies'])Object.defineProperty(agent,name,{get(){throw Error('Unexpected provider');}});
 agent.setupExpress();const server=agent.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port,owner={cookie:SESSION_COOKIE+'='+rawOwner,'sec-fetch-site':'same-origin'},viewer={cookie:SESSION_COOKIE+'='+rawViewer,'sec-fetch-site':'same-origin'};
 const headers={...owner,origin,'x-agent-action':'review'},path='/ops/actions/'+day+'/propose';
 const req=(path,method='GET',headers={},body)=>fetch(base+path,{method,headers,body,redirect:'manual'});
 try{
  assert.equal((await req('/ops/actions')).status,401);
  assert.equal((await req('/ops/actions','GET',viewer)).status,403);
  assert.equal((await req('/ops/actions','GET',{authorization:'Bearer '+ownerSecret})).status,403);
  assert.equal((await req(path,'POST',{...viewer,origin,'x-agent-action':'review'})).status,403);
  assert.equal((await req(path,'POST',{...headers,origin:'https://other.invalid'})).status,403);
  assert.equal((await req(path,'POST',owner)).status,403);
  assert.equal((await req(path,'POST',{...owner,origin})).status,403);
  assert.equal((await req(path+'?extra=1','POST',headers)).status,403);
  assert.equal((await req(path,'POST',{...headers,'content-type':'text/plain'},'free text')).status,403);
  assert.equal((await req('/ops/actions/'+day+'/execute','POST',headers)).status,400);
  assert.equal((await req('/ops/actions/2026-02-30/approve','POST',headers)).status,400);
  agent.readOnly=true;assert.equal((await req(path,'POST',headers)).status,503);agent.readOnly=false;
  assert.deepEqual(calls,[]);
  const list=await req('/ops/actions','GET',owner);assert.equal(list.status,200);assert.equal(list.headers.get('cache-control'),'no-store');assert.deepEqual(await list.json(),{today:day,proposals:[]});
  assert.equal((await req(path,'POST',headers)).status,200);assert.equal((await req(path,'POST',headers)).status,429);
  await new Promise(r=>setTimeout(r,1050));
  const approve=await req('/ops/actions/'+day+'/approve','POST',headers);assert.equal(approve.status,200);assert.deepEqual(await approve.json(),{status:'approved'});
  role='viewer';assert.equal((await req('/ops/actions','GET',owner)).status,403);assert.equal((await req(path,'POST',headers)).status,403);
  role='owner';error=true;const failure=await req('/ops/actions','GET',owner);assert.equal(failure.status,503);assert.doesNotMatch(await failure.text(),/PRIVATE_ERROR/);
  assert.deepEqual(calls,['list',['propose',day],['decide',day,'approved'],'list']);
 }finally{await new Promise(r=>server.close(r));for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
