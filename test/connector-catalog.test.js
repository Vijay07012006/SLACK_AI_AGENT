import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {buildConnectorCatalog,registerConnectorCatalog,CONNECTOR_IDS} from '../src/services/connector-catalog.js';
import {verifiedWorkspaceNamespace} from '../src/services/workspace-preferences.js';
import {renderDashboard,demoDashboardView,renderViewerDashboard} from '../src/dashboard/render.js';
const channel='CCATALOGFIXTURE',scope=verifiedWorkspaceNamespace({ok:true,channel:{id:channel,is_private:true,is_member:true,is_shared:false,is_ext_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}},channel);
const fixture=({fail=false}={})=>{
 const env={SLACK_PRIVATE_CHANNEL_ID:channel,SLACK_OPERATOR_IDS:'UFIXTURE',SLACK_BOT_TOKEN:'fictional_value_1',SLACK_APP_TOKEN:'fictional_value_2',SLACK_SIGNING_SECRET:'fictional_value_3',DATABASE_URI:'fictional_value_4',GROQ_API_KEY:'fictional_value_5',GOOGLE_CREDENTIALS:'fictional_value_6',GOOGLE_SHEET_ID:'fictional_value_7',RESEND_API_KEY:'fictional_value_8',ALERT_EMAIL_FROM:'from@example.invalid',ALERT_EMAIL_TO:'to@example.invalid',DASHBOARD_ORIGIN:'https://fixture.example.invalid',OPERATIONS_QA_ENABLED:'true'};
 let touched=[],released=false;
 const agent={ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scope,slackConnected:true,sheetsAuth:{},knowledgeRank:()=>{throw Error('provider called');},get webClient(){throw Error('provider accessed');},pool:{connect:async()=>({query:async arg=>{
  const sql=arg.text??arg;touched.push({sql,values:arg.values});if(fail&&sql.includes('workspace_workflow_runs'))throw Error('fictional secret');
  return {rows:sql.includes('FROM public.workspace_workflow_runs')?[{finished_at:new Date()}]:sql.includes('FROM public.github_release_events')?[{run_id:123,attempt:1,head_sha:'a'.repeat(40),conclusion:'failure',updated_at:new Date(),received_at:new Date()}]:[]};
 },release(){released=true;}})}};
 return {env,agent,touched,released:()=>released};
};
test('catalog has exact real registry, no raw environment/identity/id or provider probe',async()=>{
 const {env,agent,touched,released}=fixture(),rows=await buildConnectorCatalog(agent,scope,env);
 assert.deepEqual(rows.map(x=>x.id),CONNECTOR_IDS);assert.equal(rows.length,9);
 const item=id=>rows.find(x=>x.id===id);
 assert.equal(item('postgres').recordedEvidence,'recorded_success');assert.equal(item('github_signed').configuration,'disabled');assert.equal(item('github_signed').recordedEvidence,'recorded_failure');assert.equal(item('slack').processEvidence,'process_observed');assert.equal(item('groq').processEvidence,'local_client_initialized');assert.equal(item('email').recordedEvidence,'not_verified');assert.equal(item('render').configuration,'unsupported');
 assert.doesNotMatch(JSON.stringify(rows),/fictional_value|example\.invalid|UFIXTURE|CCATALOGFIXTURE|a{40}|run_id|namespace/);
 assert.ok(touched[0].sql.includes('BEGIN READ ONLY'));assert.ok(touched.filter(x=>x.sql.includes('FROM public.')).every(x=>x.values[0]===scope));assert.ok(released());
 assert.equal(await buildConnectorCatalog(agent,'a'.repeat(64),env),null);
});
test('unavailable scoped history abstains; incomplete flags do not claim remote provider readiness',async()=>{
 const {env,agent,released}=fixture({fail:true});env.GITHUB_WEBHOOK_ENABLED='true';delete env.ALERT_EMAIL_TO;
 const rows=await buildConnectorCatalog(agent,scope,env);
 assert.equal(rows.find(x=>x.id==='postgres').recordedEvidence,'recorded_unavailable');
 assert.equal(rows.find(x=>x.id==='github_signed').configuration,'incomplete');
 assert.equal(rows.find(x=>x.id==='email').configuration,'incomplete');assert.ok(released());assert.doesNotMatch(JSON.stringify(rows),/fictional secret/);
});
test('catalog HTTP read gate permits only verified owner and rejects scope/inputs',async()=>{
 const {env,agent}=fixture(),app=express();const auth=(req,res,next)=>{if(!req.get('x-test-role'))return res.sendStatus(401);req.dashboardSession=req.get('x-test-role')!=='bearer';req.dashboardRole=req.get('x-test-role')==='viewer'?'viewer':'owner';next();};
 registerConnectorCatalog(app,agent,auth,env);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const url='http://127.0.0.1:'+server.address().port+'/connectors/catalog';
  const get=(headers={},suffix='')=>fetch(url+suffix,{headers:{'x-agent-workflow':'read','x-test-role':'owner',...headers}});
  assert.equal((await fetch(url)).status,403);assert.equal((await fetch(url,{headers:{'x-agent-workflow':'read'}})).status,401);
  assert.equal((await get({'x-test-role':'viewer'})).status,403);assert.equal((await get({'x-test-role':'bearer'})).status,403);assert.equal((await get({'x-workspace-id':'other'})).status,400);assert.equal((await get({},'?provider=unknown')).status,400);
  assert.equal((await get({origin:'https://other.invalid'})).status,403);assert.equal((await fetch(url,{method:'POST'})).status,404);
  const ok=await get();assert.equal(ok.status,200);assert.equal((await ok.json()).catalog.length,9);
  agent.privateChannelVerified=false;assert.equal((await get()).status,503);
 }finally{await new Promise(r=>server.close(r));}
});
test('catalog UI absent from public and viewer render',()=>{
 assert.match(renderDashboard({sessionAuthenticated:true,knowledgeSearchEnabled:true}),/id="connector-load"/);
 assert.doesNotMatch(renderDashboard(demoDashboardView()),/connector-catalog\.js|id="connector-load"/);
 assert.doesNotMatch(renderViewerDashboard({}),/connector-catalog\.js|id="connector-load"/);
});
