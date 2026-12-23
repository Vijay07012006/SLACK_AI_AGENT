import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import {SlackAIAgent} from '../index.js';
import {SESSION_COOKIE} from '../src/services/dashboard-http-auth.js';
import {INTEGRATION_HISTORY_SQL} from '../src/dashboard/integration-history.js';
import {runReadOnlyDiagnostic,normalizeExecution,executeAuthorizedWorkflow} from '../src/services/operations-executions.js';
const day='2026-12-23';
function mockDB(){
 const calls=[];
 return {calls,pool:{connect:async()=>({query:async q=>{
  calls.push(q.text);if(q.text==='SELECT 1 AS reachable')return {rows:[{reachable:1}]};if(q.text===INTEGRATION_HISTORY_SQL)return {rows:[]};return {rows:[]};
 },release:destroy=>calls.push(['release',destroy])})}};
}
test('fixed bounded diagnostic only reads actual DB reachability and existing status-only history, with no raw provider input/output',async()=>{
 const {calls,pool}=mockDB();assert.deepEqual(await runReadOnlyDiagnostic(pool),{historyStatus:'none',historyCount:0,pendingCount:0,reviewCount:0});
 assert.deepEqual(calls,['BEGIN READ ONLY',"SET LOCAL statement_timeout='2s'",'SELECT 1 AS reachable',INTEGRATION_HISTORY_SQL,'COMMIT',['release',false]]);
 assert.equal(await runReadOnlyDiagnostic({connect:async()=>{throw Error('PRIVATE_ERROR');}}),null);
 const safe={state:'completed',attempts:1,authorizedAt:'2026-12-23T10:00:00Z',finishedAt:'2026-12-23T10:00:01Z',historyStatus:'none',historyCount:0,pendingCount:0,reviewCount:0,claim_token:'PRIVATE_TOKEN'};
 assert.doesNotMatch(JSON.stringify(normalizeExecution(safe)),/PRIVATE_TOKEN/);
 assert.throws(()=>normalizeExecution({...safe,historyStatus:'<script>bad</script>'}));
});
test('initial replay never claims existing job; explicit versioned resume and readiness fail closed',async()=>{
 const {calls,pool}=mockDB();const events=[];
 const store={enqueue:async()=>false,get:async()=>({state:'queued'}),claim:async(_day,attempt)=>{events.push(attempt);return attempt===0?{day,token:'fixture'}:null;},settle:async()=>{events.push('settle');return true;}};
 assert.deepEqual(await executeAuthorizedWorkflow(store,pool,day,0,{initial:true}),{status:'queued'});assert.deepEqual(events,[]);assert.deepEqual(calls,[]);
 assert.deepEqual(await executeAuthorizedWorkflow(store,pool,day,0,{initial:false,stillReady:()=>false}),{status:'unavailable'});
 assert.deepEqual(await executeAuthorizedWorkflow(store,pool,day,1,{initial:false}),{status:'queued'});assert.deepEqual(events,[1]);
 assert.deepEqual(await executeAuthorizedWorkflow(store,pool,day,0,{initial:false}),{status:'queued'});assert.deepEqual(events,[1,0,'settle']);
});
test('actual HTTP execution route requires distinct confirmation, owner session, fixed input, and ready manual mode; no provider sends',async()=>{
 const old=Object.fromEntries(['DASHBOARD_TOKEN','DASHBOARD_VIEWER_TOKEN','DASHBOARD_ORIGIN'].map(k=>[k,process.env[k]]));
 const origin='https://agent.example.invalid',ownerRaw=randomBytes(32).toString('base64url'),viewerRaw=randomBytes(32).toString('base64url');
 Object.assign(process.env,{DASHBOARD_TOKEN:'a'.repeat(43),DASHBOARD_VIEWER_TOKEN:'b'.repeat(43),DASHBOARD_ORIGIN:origin});
 const {pool,calls}=mockDB(),agent=Object.assign(Object.create(SlackAIAgent.prototype),{app:express(),pool,ready:true,readOnly:false,stopping:false});
 let job=null,role='owner',allow=false;const operations=[];
 agent.dashboardSessionStore={resolve:async value=>value===ownerRaw?role:value===viewerRaw?'viewer':null};
 agent.operationsExecutionStore={
  enqueue:async date=>{operations.push(['enqueue',date]);if(!allow||job)return false;job={state:'queued'};return true;},
  get:async()=>job,claim:async(date,attempt)=>{operations.push(['claim',date,attempt]);return job?.state==='queued'&&attempt===0?{day:date,token:'fixture'}:null;},
  settle:async(_claim,evidence)=>{operations.push(['settle',evidence.historyStatus]);job={state:'completed'};return true;}
 };
 for(const name of ['groq','webClient','dependencies','sheetsAuth'])Object.defineProperty(agent,name,{get(){throw Error('Unexpected provider');}});
 agent.setupExpress();const server=agent.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port,owner={cookie:SESSION_COOKIE+'='+ownerRaw,'sec-fetch-site':'same-origin'},viewer={cookie:SESSION_COOKIE+'='+viewerRaw,'sec-fetch-site':'same-origin'},headers={...owner,origin,'x-agent-execution':'confirm-read-only'},path='/ops/executions/'+day+'/execute';
 const post=(path,headers={},body)=>fetch(base+path,{method:'POST',headers,body,redirect:'manual'});
 try{
  assert.equal((await post(path)).status,401);
  assert.equal((await post(path,{...viewer,origin,'x-agent-execution':'confirm-read-only'})).status,403);
  assert.equal((await post(path,{...headers,origin:'https://forged.invalid'})).status,403);
  assert.equal((await post(path,{...owner,origin,'x-agent-action':'review'})).status,403);
  assert.equal((await post(path+'?target=evil',headers)).status,403);
  assert.equal((await post(path,{...headers,'content-type':'text/plain'},'malicious')).status,403);
  assert.equal((await post('/ops/executions/'+day+'/resume/2',headers)).status,400);
  agent.readOnly=true;assert.equal((await post(path,headers)).status,503);agent.readOnly=false;
  assert.deepEqual(calls,[]);assert.deepEqual(operations,[]);
  assert.equal((await post(path,headers)).status,409);assert.deepEqual(calls,[]);
  await new Promise(r=>setTimeout(r,1050));allow=true;
  const result=await post(path,headers);assert.equal(result.status,200);assert.deepEqual(await result.json(),{status:'completed'});
  await new Promise(r=>setTimeout(r,1050));
  const replay=await post(path,headers);assert.equal(replay.status,200);assert.deepEqual(await replay.json(),{status:'completed'});
  assert.equal(calls.filter(c=>c==='SELECT 1 AS reachable').length,1);
  role='viewer';assert.equal((await post(path,headers)).status,403);
  assert.deepEqual(operations,[['enqueue',day],['enqueue',day],['claim',day,0],['settle','none'],['enqueue',day]]);
 }finally{await new Promise(r=>server.close(r));for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
