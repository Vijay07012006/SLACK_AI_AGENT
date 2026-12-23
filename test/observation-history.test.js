import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {createObservability,scopedObservabilityFor,recordScopedObservation,observabilityFor} from '../src/services/observability.js';
import {projectObservation,registerObservationHistory} from '../src/services/observation-history.js';
import {verifiedWorkspaceNamespace} from '../src/services/workspace-preferences.js';
import {renderDashboard,demoDashboardView,renderViewerDashboard} from '../src/dashboard/render.js';
const info=id=>({ok:true,channel:{id,is_private:true,is_member:true,is_shared:false,is_ext_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}});
const fixture=()=>{const channel='COBSERVEAX',env={SLACK_PRIVATE_CHANNEL_ID:channel,DASHBOARD_ORIGIN:'https://fixture.example.invalid'},scope=verifiedWorkspaceNamespace(info(channel),channel),agent={ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scope};return {env,scope,agent};};
test('projection retains only bounded aggregate counters, never raw payload; zero latency null',()=>{
 let clock=0;const t=createObservability({clock:()=>clock});
 const zero=projectObservation(t.snapshot());assert.equal(zero.count,0);assert.equal(zero.meanMs,null);assert.equal(zero.maxMs,null);
 t.record('slack_docs','handled',10);t.record('workflow_execution','error',130000);clock=60000;
 const snapshot=t.snapshot();snapshot.windows[1].total.raw='fictional private text';
 const r=projectObservation(snapshot);assert.deepEqual(r,{observedMinutes:2,count:2,handled:1,notCompleted:0,error:1,aborted:0,meanMs:60005,maxMs:120000,saturated:false,clamped:true});
 assert.doesNotMatch(JSON.stringify(r),/fictional private text/);
 snapshot.windows[1].total.count=100;assert.equal(projectObservation(snapshot),null);
 assert.equal(projectObservation({windows:[{minutes:60,observedMinutes:0,total:{}}]}),null);
});
test('scoped tracker never copies process-wide metrics and resets on verified scope switch',()=>{
 const {env,scope,agent}=fixture();observabilityFor(agent).record('slack_docs','handled',12);
 assert.equal(projectObservation(scopedObservabilityFor(agent,scope,env).snapshot()).count,0);
 assert.ok(recordScopedObservation(agent,scope,'slack_docs','handled',20,env));
 assert.equal(projectObservation(scopedObservabilityFor(agent,scope,env).snapshot()).count,1);
 const channel='COBSERVEBX',other=verifiedWorkspaceNamespace(info(channel),channel);const envB={...env,SLACK_PRIVATE_CHANNEL_ID:channel};agent.workspacePreferenceNamespace=other;
 assert.equal(recordScopedObservation(agent,scope,'slack_docs','handled',99,envB),false);
 assert.equal(projectObservation(scopedObservabilityFor(agent,other,envB).snapshot()).count,0);
 agent.workspacePreferenceNamespace=scope;assert.equal(projectObservation(scopedObservabilityFor(agent,scope,env).snapshot()).count,0);
 agent.privateChannelVerified=false;assert.equal(scopedObservabilityFor(agent,scope,env),null);
});
test('capture HTTP accepts only fixed owner action and server snapshot; rejects submitted counts/scope',async()=>{
 const {env,scope,agent}=fixture(),seen=[],app=express();recordScopedObservation(agent,scope,'slack_docs','handled',20,env);
 agent.observationStore={list:async selected=>{seen.push(['list',selected]);return [];},capture:async(selected,now)=>{seen.push(['capture',selected,projectObservation(now())]);return {status:'recorded'};}};
 const auth=(req,res,next)=>{if(!req.get('x-test-role'))return res.sendStatus(401);req.dashboardSession=req.get('x-test-role')!=='bearer';req.dashboardRole=req.get('x-test-role')==='viewer'?'viewer':'owner';next();};
 registerObservationHistory(app,agent,auth,express.json({limit:'512b'}),env);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const url='http://127.0.0.1:'+server.address().port+'/observations/history';
  const post=(headers={},body={action:'capture'},suffix='')=>fetch(url+suffix,{method:'POST',headers:{origin:env.DASHBOARD_ORIGIN,'content-type':'application/json','x-agent-workflow':'mutate','x-test-role':'owner',...headers},body:JSON.stringify(body)});
  assert.equal((await post({origin:'https://other.invalid'})).status,403);
  assert.equal((await post({'x-test-role':'viewer'})).status,403);
  assert.equal((await post({'x-test-role':'bearer'})).status,403);
  assert.equal((await post({}, {action:'capture',count:999})).status,400);
  assert.equal((await post({'x-workspace-id':'other'})).status,400);
  assert.equal((await post({}, {action:'capture'},'?scope=other')).status,400);
  assert.equal((await fetch(url,{headers:{'x-agent-workflow':'read'}})).status,401);
  assert.equal((await fetch(url,{headers:{'x-agent-workflow':'read','x-test-role':'owner'}})).status,200);
  assert.equal((await post()).status,201);assert.equal(seen.length,2);assert.deepEqual(seen[0],['list',scope]);assert.equal(seen[1][1],scope);assert.equal(seen[1][2].count,1);
 }finally{await new Promise(r=>server.close(r));}
});
test('observation history panel only in verified owner render',()=>{
 assert.match(renderDashboard({sessionAuthenticated:true,knowledgeSearchEnabled:true}),/id="observation-capture"/);
 assert.doesNotMatch(renderDashboard(demoDashboardView()),/observation-history\.js|id="observation-capture"/);
 assert.doesNotMatch(renderViewerDashboard({}),/observation-history\.js|id="observation-capture"/);
});
