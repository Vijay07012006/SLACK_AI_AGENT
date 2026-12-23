import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {validIncidentAction,registerIncidentRoutes,INCIDENT_GROUPS} from '../src/services/incident-management.js';
import {verifiedWorkspaceNamespace} from '../src/services/workspace-preferences.js';
import {renderDashboard,demoDashboardView,renderViewerDashboard} from '../src/dashboard/render.js';
test('incident actions have fixed groups, lifecycle and versions without raw inputs',()=>{
 assert.equal(Object.keys(INCIDENT_GROUPS).length,4);
 assert.ok(validIncidentAction({action:'acknowledge',group:'workflow_failed',version:0}));
 for(const body of [{action:'resolve',group:'__proto__',version:0},{action:'execute',group:'ci_failure',version:0},{action:'reopen',group:'ci_failure',version:-1},{action:'reopen',group:'ci_failure',version:100},{action:'acknowledge',group:'ci_failure',version:0,note:'private'}])assert.ok(!validIncidentAction(body));
});
test('incident HTTP routes require owner session, bound namespace, origin and strict action',async()=>{
 const channel='CINCIDENTFIXTURE',env={SLACK_PRIVATE_CHANNEL_ID:channel,DASHBOARD_ORIGIN:'https://fixture.example.invalid'},scope=verifiedWorkspaceNamespace({ok:true,channel:{id:channel,is_private:true,is_member:true,is_shared:false,is_ext_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}},channel);
 const seen=[],app=express(),agent={ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scope,incidentStore:{list:async s=>{seen.push(['list',s]);return [];},refresh:async s=>{seen.push(['refresh',s]);return {status:'recorded',changed:0,incidents:[]};},transition:async(s,b)=>{seen.push(['transition',s,b]);return {status:'changed',incidents:[]};}}};
 const auth=(req,res,next)=>{if(!req.get('x-test-role'))return res.sendStatus(401);req.dashboardSession=req.get('x-test-role')!=='bearer';req.dashboardRole=req.get('x-test-role')==='viewer'?'viewer':'owner';next();};
 registerIncidentRoutes(app,agent,auth,express.json({limit:'512b'}),env);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const url='http://127.0.0.1:'+server.address().port+'/incidents';
  const post=(headers={},body={action:'refresh'},suffix='')=>fetch(url+suffix,{method:'POST',headers:{origin:env.DASHBOARD_ORIGIN,'content-type':'application/json','x-agent-workflow':'mutate','x-test-role':'owner',...headers},body:JSON.stringify(body)});
  assert.equal((await post({origin:'https://other.invalid'})).status,403);
  assert.equal((await post({'x-test-role':'viewer'})).status,403);
  assert.equal((await post({'x-test-role':'bearer'})).status,403);
  assert.equal((await post({}, {action:'refresh',namespace:scope})).status,400);
  assert.equal((await post({'x-workspace-id':'other'})).status,400);
  assert.equal((await post({}, {action:'refresh'},'?scope=other')).status,400);
  assert.equal((await fetch(url,{headers:{'x-agent-workflow':'read'}})).status,401);
  assert.equal((await fetch(url,{headers:{'x-agent-workflow':'read','x-test-role':'owner'}})).status,200);
  assert.equal((await post()).status,200);
  const b={action:'acknowledge',group:'ci_failure',version:0};assert.equal((await post({},b)).status,200);
  assert.deepEqual(seen,[['list',scope],['refresh',scope],['transition',scope,b]]);
 }finally{await new Promise(r=>server.close(r));}
});
test('incident panel and executable asset are owner-only',()=>{
 assert.match(renderDashboard({sessionAuthenticated:true,knowledgeSearchEnabled:true}),/id="incident-collect"/);
 assert.doesNotMatch(renderDashboard(demoDashboardView()),/incident-management\.js|id="incident-collect"/);
 assert.doesNotMatch(renderViewerDashboard({}),/incident-management\.js|id="incident-collect"/);
});
