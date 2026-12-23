import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import express from 'express';
import {validTemplateSave,validTemplateArchive,registerWorkflowTemplateRoutes} from '../src/services/workflow-templates.js';
import {verifiedWorkspaceNamespace} from '../src/services/workspace-preferences.js';
import {renderDashboard,demoDashboardView,renderViewerDashboard} from '../src/dashboard/render.js';
const id=randomUUID(),env={SLACK_PRIVATE_CHANNEL_ID:'CVISUALFIXTURE',DASHBOARD_ORIGIN:'https://fixture.example.invalid'};
const channel={ok:true,channel:{id:env.SLACK_PRIVATE_CHANNEL_ID,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
const scope=verifiedWorkspaceNamespace(channel,env.SLACK_PRIVATE_CHANNEL_ID);
test('template definitions accept only canonical IDs, version and allowlisted step order',()=>{
 const valid={id,expectedVersion:null,steps:['database','recorded_diagnostics','release_evidence']};
 assert.equal(validTemplateSave(valid),true);assert.equal(validTemplateSave({...valid,expectedVersion:1000}),true);assert.equal(validTemplateArchive({id,expectedVersion:1000}),true);
 for(const x of [{...valid,id:id+'\n'},{...valid,id:'x'},{...valid,label:'private token'},{...valid,expectedVersion:1001},{...valid,expectedVersion:-1},{...valid,steps:['release_evidence','database']},{...valid,steps:['database','database']},{...valid,steps:['database','arbitrary']},{...valid,steps:['database',null]}])assert.equal(validTemplateSave(x),false);
 assert.equal(validTemplateArchive({id,expectedVersion:null}),false);assert.equal(validTemplateArchive({id,expectedVersion:1,scope:'fake'}),false);
});
test('actual reusable design HTTP routes share owner identity, origin, bounded body and private namespace gates',async()=>{
 const calls=[],agent={ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scope,workflowTemplateStore:{
  list:async s=>{calls.push(['list',s]);return [];},save:async(s,b)=>{calls.push(['save',s,b]);return {status:'created',template:{id}};},archive:async(s,b)=>{calls.push(['archive',s,b]);return {status:'archived'};}
 }};
 const app=express(),auth=(req,res,next)=>{const role=req.get('x-fixture-role');if(!role)return res.sendStatus(401);req.dashboardSession=role!=='bearer';req.dashboardRole=role==='bearer'?'owner':role;next();};
 registerWorkflowTemplateRoutes(app,agent,auth,express.json({limit:'1kb',strict:true}),env);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port;
 const get=(role,extra={})=>fetch(base+'/workflows/templates',{headers:{'x-agent-workflow':'read',...(role?{'x-fixture-role':role}:{}),...extra}});
 const post=(action,body,extra={})=>fetch(base+'/workflows/templates/'+action,{method:'POST',headers:{'x-fixture-role':'owner','x-agent-workflow':'mutate','content-type':'application/json','origin':env.DASHBOARD_ORIGIN,'sec-fetch-site':'same-origin',...extra},body:JSON.stringify(body)});
 const body={id,expectedVersion:null,steps:['database','recorded_diagnostics','release_evidence']};
 try{
  assert.equal((await get()).status,401);assert.equal((await get('viewer')).status,403);assert.equal((await get('bearer')).status,403);assert.equal((await get('owner',{'x-tenant-id':'fake'})).status,400);
  assert.equal((await post('save',body,{origin:'https://evil.invalid'})).status,403);assert.equal((await post('save',{...body,namespace:'evil'})).status,400);
  assert.equal((await post('save',{...body,steps:['database','shell']})).status,400);assert.equal((await post('archive',{id,expectedVersion:null})).status,400);
  assert.equal(calls.length,0);assert.equal((await get('owner')).status,200);assert.deepEqual(calls.pop(),['list',scope]);
  assert.equal((await post('save',body)).status,201);assert.deepEqual(calls.pop(),['save',scope,body]);
  assert.equal((await post('archive',{id,expectedVersion:0})).status,200);assert.deepEqual(calls.pop(),['archive',scope,{id,expectedVersion:0}]);
  agent.privateChannelVerified=false;assert.equal((await get('owner')).status,503);assert.equal((await post('save',body)).status,503);
 }finally{await new Promise(r=>server.close(r));}
});
test('private designer and public fictional simulator are separate; public assets contain no network/storage calls',()=>{
 const owner=renderDashboard({sessionAuthenticated:true,workflowsEnabled:true}),demo=renderDashboard(demoDashboardView()),viewer=renderViewerDashboard(5,{sessionAuthenticated:true});
 assert.match(owner,/id="workflow-engine"/);assert.match(owner,/workflow-template-save/);assert.match(owner,/workflow-designer.js/);assert.match(owner,/workflow-runs.js/);assert.doesNotMatch(owner,/fictional-workflow-preview/);
 assert.match(demo,/fictional-workflow-preview/);assert.match(demo,/Simulation only/);assert.match(demo,/workflow-demo.js/);assert.match(demo,/workflow-designer.js/);
 assert.doesNotMatch(demo,/workflow-template-save|workflow-runs.js|id="workflow-propose"|id="workflow-engine"/);
 assert.doesNotMatch(viewer,/workflow-designer.js|workflow-template-save/);
 for(const file of ['workflow-designer.js','workflow-demo.js']){
  const source=readFileSync(new URL('../src/dashboard/assets/'+file,import.meta.url),'utf8');
  assert.doesNotMatch(source,/fetch\s*\(|XMLHttpRequest|WebSocket|localStorage|sessionStorage|\/workflows\/|innerHTML|eval\s*\(/);
 }
});
