import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import express from 'express';
import {validWorkflowDefinition,WORKFLOW_STEPS,registerWorkflowRoutes,executeWorkflow,evaluateWorkflowStep} from '../src/services/workflow-engine.js';
import {verifiedWorkspaceNamespace} from '../src/services/workspace-preferences.js';
import {renderDashboard,renderViewerDashboard,demoDashboardView} from '../src/dashboard/render.js';
const env={SLACK_PRIVATE_CHANNEL_ID:'CWORKFLOWFIXTURE',DASHBOARD_ORIGIN:'https://fixture.example.invalid'};
const channel={ok:true,channel:{id:env.SLACK_PRIVATE_CHANNEL_ID,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
const scope=verifiedWorkspaceNamespace(channel,env.SLACK_PRIVATE_CHANNEL_ID);
test('workflow definition is bounded, fixed allowlist and mandatory DB start',()=>{
 assert.equal(validWorkflowDefinition(WORKFLOW_STEPS),true);
 assert.equal(validWorkflowDefinition(['database','recorded_diagnostics']),true);
 assert.equal(validWorkflowDefinition(['database']),true);
 for(const invalid of [null,{},[],['release_evidence'],['database','database'],['database','arbitrary_sql'],['database','__proto__'],['database','release_evidence','recorded_diagnostics','database'],['database',null]])assert.equal(validWorkflowDefinition(invalid),false);
});
test('workflow progression claims exact version, stops at unavailable step or scope changes and never auto-retries',async()=>{
 const id=randomUUID(),calls=[];let version=3,index=0;
 const store={claim:async(s,i,v)=>{calls.push(['claim',v]);assert.equal(s,scope);assert.equal(i,id);if(v!==version||index>=3)return null;return {id,token:randomUUID(),index,step:WORKFLOW_STEPS[index],attempt:1,version:++version};},settle:async(s,c,r)=>{assert.equal(s,scope);assert.equal(c.version,version);calls.push(['settle',r]);version++;if(r!==null)index++;return true;},get:async()=>({id,version,state:index===3?'completed':'queued'})};
 const agent={};const opts={scopeNow:()=>scope,evaluate:async step=>step==='database'?'passed':step==='release_evidence'?'missing':'recent'};
 const a=await executeWorkflow(store,agent,scope,id,3,opts);assert.equal(a.run.state,'completed');assert.deepEqual(calls.map(x=>x[0]),['claim','settle','claim','settle','claim','settle']);
 const stale=await executeWorkflow(store,agent,scope,id,3,opts);assert.equal(stale.status,'conflict');
 version=3;index=0;calls.length=0;
 const unavailable=await executeWorkflow(store,agent,scope,id,3,{scopeNow:()=>scope,evaluate:async()=>null});assert.equal(unavailable.run.state,'queued');assert.equal(calls.length,2);
 calls.length=0;await executeWorkflow(store,agent,scope,id,version,{scopeNow:()=>null,evaluate:async()=>{throw Error('unexpected');}});assert.equal(calls.length,0);
});
test('fixed step evaluator outputs status only and disabled CI needs no DB',async()=>{
 const queries=[],agent={pool:{connect:async()=>({query:async q=>{const t=q.text;queries.push(t);return {rows:t.includes('SELECT 1')?[{reachable:1}]:[]};},release(){}})}};
 assert.equal(await evaluateWorkflowStep(agent,scope,'release_evidence',{}),'not_configured');assert.equal(queries.length,0);
 assert.equal(await evaluateWorkflowStep(agent,scope,'database',{}),'passed');assert.deepEqual(queries,['BEGIN READ ONLY',"SET LOCAL statement_timeout='2s'",'SELECT 1 AS reachable','COMMIT']);
 assert.equal(await evaluateWorkflowStep(agent,scope,'arbitrary_sql',{}),null);
});
test('actual workflow HTTP endpoints require owner session, same-origin mutation, scope and exact body',async()=>{
 const id=randomUUID(),calls=[];
 const agent={ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scope,workflowStore:{
  list:async s=>{calls.push(['list',s]);return [];},propose:async(s,x)=>{calls.push(['propose',s,x]);return {status:'created',run:{id}};},transition:async(s,i,v,action)=>{calls.push([action,s,i,v]);return {status:'changed',run:{id}};},claim:async()=>null,get:async()=>null
 }};
 const app=express(),auth=(req,res,next)=>{const role=req.get('x-fixture-role');if(!role)return res.sendStatus(401);req.dashboardSession=role!=='bearer';req.dashboardRole=role==='bearer'?'owner':role;next();};
 registerWorkflowRoutes(app,agent,auth,express.json({limit:'1kb',strict:true}),env);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port;
 const get=(role,headers={})=>fetch(base+'/workflows/runs',{headers:{'x-agent-workflow':'read',...(role?{'x-fixture-role':role}:{}),...headers}});
 const post=(action,body,headers={})=>fetch(base+'/workflows/'+action,{method:'POST',headers:{'x-fixture-role':'owner','x-agent-workflow':'mutate','content-type':'application/json','origin':env.DASHBOARD_ORIGIN,'sec-fetch-site':'same-origin',...headers},body:JSON.stringify(body)});
 try{
  assert.equal((await get()).status,401);assert.equal((await get('viewer')).status,403);assert.equal((await get('bearer')).status,403);
  assert.equal((await get('owner',{'x-workspace-id':'forged'})).status,400);assert.equal(calls.length,0);
  assert.equal((await get('owner')).status,200);assert.deepEqual(calls.pop(),['list',scope]);
  const proposal={id,steps:[...WORKFLOW_STEPS],dueAt:null};
  assert.equal((await post('propose',proposal,{origin:'https://bad.example'})).status,403);
  assert.equal((await post('propose',{...proposal,unexpected:'evil'})).status,400);
  assert.equal((await post('propose',{...proposal,steps:['database','sql']})).status,400);
  assert.equal((await post('propose',proposal,{'x-fixture-role':'viewer'})).status,403);
  assert.equal(calls.length,0);
  assert.equal((await post('propose',proposal)).status,201);assert.equal(calls[0][0],'propose');assert.equal(calls[0][1],scope);
  for(const [i,action] of ['approve','confirm','cancel'].entries())assert.equal((await post(action,{id,version:i})).status,200);
  assert.equal((await post('execute',{id,version:1})).status,409);
  agent.privateChannelVerified=false;assert.equal((await get('owner')).status,503);assert.equal((await post('propose',proposal)).status,503);
 }finally{await new Promise(r=>server.close(r));}
});
test('workflow controls never render for viewer or synthetic public demo',()=>{
 assert.match(renderDashboard({sessionAuthenticated:true,workflowsEnabled:true}),/Release readiness workflow/);
 assert.match(renderDashboard({sessionAuthenticated:true,workflowsEnabled:true}),/workflow-runs.js/);
 assert.doesNotMatch(renderDashboard({workflowsEnabled:true}),/workflow-runs.js|Release readiness workflow/);
 assert.doesNotMatch(renderViewerDashboard(5,{sessionAuthenticated:true}),/workflow-runs.js|Release readiness workflow/);
 assert.doesNotMatch(renderDashboard({...demoDashboardView(),sessionAuthenticated:true,workflowsEnabled:true}),/workflow-runs.js|Release readiness workflow/);
});
