import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {SlackAIAgent} from '../index.js';
import {hasExplicitTenantSelector,assertSingleWorkspaceMode} from '../src/services/legacy-tenant-boundary.js';

test('routing mode defaults to existing single workspace and rejects unknown modes',()=>{
 assert.doesNotThrow(()=>assertSingleWorkspaceMode({}));
 assert.doesNotThrow(()=>assertSingleWorkspaceMode({TENANT_ROUTING_MODE:'single_workspace'}));
 for(const value of ['multi_workspace','true','',null,'SINGLE_WORKSPACE'])assert.throws(()=>assertSingleWorkspaceMode({TENANT_ROUTING_MODE:value}),/Unsupported tenant routing mode/);
});
test('tenant selectors are recognized without using caller-provided identity',()=>{
 for(const name of ['x-tenant-id','X-Workspace-Id','x_slack_team_id','x-principal-id','teamId','x-organization-id','x-org-id']){
  assert.equal(hasExplicitTenantSelector({headers:{[name]:'fictional'}}),true);
 }
 for(const query of ['tenant=fictional','workspace_id=','teamId=other','%74enant%5Fid=other','filter[workspaceId]=other','filter.principal_id=other','org-id=other']){
  assert.equal(hasExplicitTenantSelector({originalUrl:'/dashboard?'+query}),true);
 }
 for(const url of ['/dashboard','/slack/oauth/callback?code=fictional&state=fictional','/dashboard-assets/dashboard.css?v=1']){
  assert.equal(hasExplicitTenantSelector({originalUrl:url,headers:{'content-type':'application/json','x-agent-check':'run','x-github-event':'ping'}}),false);
 }
});
test('actual server entry refuses workspace selectors before authentication or database and provider work',async()=>{
 const agent=Object.create(SlackAIAgent.prototype);agent.app=express();agent.ready=true;
 let touched=0;
 agent.pool={connect:async()=>{touched++;throw Error('unexpected DB access')},query:async()=>{touched++;throw Error('unexpected DB access')}};
 agent.dashboardSessionStore={resolve:async()=>{touched++;throw Error('unexpected auth access')}};
 agent.setupExpress();
 const server=agent.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const base='http://127.0.0.1:'+server.address().port;
  // Test every actual route registered by setupExpress, including dynamic
  // action routes and future additions. No database or provider is contacted.
  const routes=agent.app._router.stack.flatMap(layer=>layer.route?Object.keys(layer.route.methods).map(method=>({method:method.toUpperCase(),path:layer.route.path.replace(/:[A-Za-z]+/g,'fictional')})):[]);
  assert.ok(routes.length>=40);
  for(const {method,path} of routes){
   for(const [suffix,headers] of [['',{'x-tenant-id':'synthetic-workspace'}],['?workspaceId=synthetic-workspace',{}]]){
    const res=await fetch(base+path+suffix,{method,headers});
    assert.equal(res.status,400,method+' '+path);assert.equal(res.headers.get('cache-control'),'no-store');
    assert.deepEqual(await res.json(),{status:'unsupported_workspace_selection'});
   }
  }
  assert.equal(touched,0);
  assert.equal((await fetch(base+'/health')).status,200);
 }finally{await new Promise(r=>server.close(r));}
});
