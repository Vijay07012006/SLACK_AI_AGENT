import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {evaluateAgent,DATASET_HASH,CATEGORY_TOTALS} from '../src/services/agent-evaluation.js';
import {registerEvaluationRoutes} from '../src/services/evaluation-history.js';
import {verifiedWorkspaceNamespace} from '../src/services/workspace-preferences.js';
import {renderDashboard,demoDashboardView,renderViewerDashboard} from '../src/dashboard/render.js';
test('fixed independent offline contract suite reproducible, all labeled scenarios passed',()=>{
 const a=evaluateAgent(),b=evaluateAgent();assert.deepEqual(a,b);assert.equal(a.datasetHash,DATASET_HASH);assert.equal(a.version,'contracts.v2');
 assert.deepEqual(CATEGORY_TOTALS,[17,7,8,5,10]);assert.equal(a.cases.length,47);assert.equal(new Set(a.cases.map(x=>x.id)).size,47);
 assert.deepEqual(a.cases.filter(c=>!c.passed),[]);assert.equal(a.categories.reduce((sum,c)=>sum+c.passed,0),47);
 assert.ok(a.cases.every(c=>Object.keys(c).length===3));
});
test('owner evaluation route denies unauthorized, wrong origin and arbitrary input; derives scope',async()=>{
 const channel='CEVALFIXTURE',env={SLACK_PRIVATE_CHANNEL_ID:channel,DASHBOARD_ORIGIN:'https://fixture.example.invalid'},scope=verifiedWorkspaceNamespace({ok:true,channel:{id:channel,is_private:true,is_member:true,is_shared:false,is_ext_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}},channel);
 const seen=[],app=express(),agent={ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scope,evaluationStore:{list:async selected=>{seen.push(['list',selected]);return [];},record:async selected=>{seen.push(['record',selected]);return {status:'recorded',summary:{}};}}};
 const auth=(req,res,next)=>{if(!req.get('x-test-role'))return res.sendStatus(401);req.dashboardSession=req.get('x-test-role')!=='bearer';req.dashboardRole=req.get('x-test-role')==='viewer'?'viewer':'owner';next();};
 registerEvaluationRoutes(app,agent,auth,express.json({limit:'512b'}),env);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const url='http://127.0.0.1:'+server.address().port+'/knowledge/evaluations';
  const post=(headers={},body={action:'run'},suffix='')=>fetch(url+suffix,{method:'POST',headers:{origin:env.DASHBOARD_ORIGIN,'content-type':'application/json','x-agent-workflow':'mutate','x-test-role':'owner',...headers},body:JSON.stringify(body)});
  assert.equal((await post({origin:'https://other.invalid'})).status,403);
  assert.equal((await post({'x-test-role':'viewer'})).status,403);
  assert.equal((await post({'x-test-role':'bearer'})).status,403);
  assert.equal((await post({}, {action:'run',namespace:scope})).status,400);
  assert.equal((await post({'x-tenant-id':'other'})).status,400);
  assert.equal((await post({}, {action:'run'},'?scope=other')).status,400);
  assert.equal((await fetch(url,{headers:{'x-agent-workflow':'read'}})).status,401);
  assert.equal((await fetch(url,{headers:{'x-agent-workflow':'read','x-test-role':'owner'}})).status,200);
  assert.equal((await post()).status,201);assert.deepEqual(seen,[['list',scope],['record',scope]]);
 }finally{await new Promise(r=>server.close(r));}
});
test('offline owner panel absent from demo and viewer',()=>{
 assert.match(renderDashboard({sessionAuthenticated:true,knowledgeSearchEnabled:true}),/id="evaluation-run"/);
 assert.doesNotMatch(renderDashboard(demoDashboardView()),/id="evaluation-run"/);
 assert.doesNotMatch(renderViewerDashboard({}),/id="evaluation-run"/);
});
