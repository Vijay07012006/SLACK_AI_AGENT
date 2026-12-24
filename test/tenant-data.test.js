import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import express from 'express';
import {createOptionalTenantDataRuntimes,registerTenantDataRoutes,tenantDataAvailable} from '../src/services/tenant-data.js';
import {TENANT_COOKIE} from '../src/services/tenant-pairing.js';
const origin='https://agent.example.invalid';
const baseEnv={TENANT_DATA_ENABLED:'true',TENANT_PAIRING_ENABLED:'true',TENANT_PAIRING_TEAM_ID:'TFIXTUREA',TENANT_PAIRING_OWNER_SLACK_ID:'UFIXTUREA',TENANT_PAIRING_APP_ID:'AFIXTUREA',SLACK_PRIVATE_CHANNEL_ID:'CFIXTUREA',SLACK_OPERATOR_IDS:'UFIXTUREA',DASHBOARD_ORIGIN:origin};
const uri=role=>'postgresql://'+role+':'+randomBytes(24).toString('hex')+'@db.example.invalid/neondb';
test('tenant data runtime config requires distinct exact-role TLS URLs on the session database',async()=>{
 const env={...baseEnv,TENANT_SESSION_DATABASE_URI:uri('slack_agent_tenant_session'),TENANT_PREFERENCES_DATABASE_URI:uri('slack_agent_tenant_preferences'),TENANT_WORKFLOW_DATABASE_URI:uri('slack_agent_tenant_workflow'),TENANT_PROVIDER_DATABASE_URI:uri('slack_agent_tenant_provider_reader')};
 assert.equal(createOptionalTenantDataRuntimes({...env,TENANT_DATA_ENABLED:'false'}),null);
 assert.equal(createOptionalTenantDataRuntimes({...env,TENANT_SESSION_DATABASE_URI:uri('owner')}),null);
 const r=createOptionalTenantDataRuntimes(env);assert.deepEqual(Object.keys(r),['preferences','workflows','providers']);
 assert.ok(Object.values(r).every(x=>x.verified===false));await Promise.all(Object.values(r).map(x=>x.close()));
 const changed=createOptionalTenantDataRuntimes({...env,TENANT_PREFERENCES_DATABASE_URI:env.TENANT_SESSION_DATABASE_URI,TENANT_WORKFLOW_DATABASE_URI:uri('owner'),TENANT_PROVIDER_DATABASE_URI:env.TENANT_PROVIDER_DATABASE_URI.replace('db.example.invalid','another.example.invalid')});
 assert.deepEqual(changed,{});
});
test('actual scoped data routes require verified tenant cookie, strict origin, per-capability availability and no caller tenant selection',async()=>{
 const token=randomBytes(32).toString('base64url'),id={workspaceId:randomUUID(),principalId:randomUUID()},templateId=randomUUID(),runId=randomUUID(),calls=[];
 let valid=true;
 const prefs={observationMinutes:60,density:'compact',version:1};
 const agent={tenantPairingController:{ready:()=>true,resolve:async raw=>valid&&raw===token?{role:'owner',identity:id}:null},
 tenantDataRuntimes:{
  preferences:{verified:true,store:{read:async i=>{assert.equal(i,id);calls.push('pref');return {status:'ok',preferences:prefs};},save:async(i,p,v)=>{assert.equal(i,id);calls.push('save');assert.deepEqual(p,{observationMinutes:15,density:'comfortable'});return v===1?{status:'saved',preferences:{...p,version:2}}:{status:'conflict'};}}},
  workflows:{verified:true,store:{list:async i=>{assert.equal(i,id);calls.push('work');return {status:'ok',templates:[],proposals:[]};},createTemplate:async(i,t,s)=>{assert.equal(i,id);assert.equal(t,templateId);assert.deepEqual(s,['database']);calls.push('create');return {status:'created',revision:1};},appendRevision:async(i,t,v,s)=>{assert.equal(i,id);assert.equal(t,templateId);assert.equal(v,1);assert.deepEqual(s,['database','release_evidence']);return {status:'created',revision:2};},propose:async(i,r,t,v)=>{assert.equal(i,id);assert.equal(r,runId);assert.equal(t,templateId);assert.equal(v,2);return {status:'proposed'};}}},
  providers:{verified:true,store:{list:async i=>{assert.equal(i,id);return {status:'ok',bindings:[{provider:'github',proof_kind:'signed_completion',state:'quarantined',account_id:'private-fixture',resource_id:'secret-fixture'}],evidence:[]};}}}
 }};
 const app=express();registerTenantDataRoutes(app,agent,baseEnv);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port,cookie=TENANT_COOKIE+'='+token;
 const get=(path,headers={cookie})=>fetch(base+path,{headers});
 const post=(path,body,headers={origin,cookie})=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
 try{
  assert.equal((await get('/tenant/data/preferences',{})).status,401);
  const basic='Basic '+Buffer.from('admin:'+randomBytes(32).toString('base64url')).toString('base64');
  assert.equal((await get('/tenant/data/preferences',{cookie,authorization:basic})).status,400);
  assert.equal((await get('/tenant/data/preferences',{authorization:basic,'sec-fetch-site':'same-origin'})).status,401);
  assert.equal((await get('/tenant/data/preferences',{cookie,authorization:'Bearer '+token,'sec-fetch-site':'same-origin'})).status,400);
  assert.equal((await get('/tenant/data/preferences',{cookie:'__Host-slack-agent-session='+token})).status,401);
  assert.equal((await get('/tenant/data/preferences?tenantId=other')).status,400);
  assert.equal((await get('/tenant/data/preferences',{cookie,'x-workspace-id':'other'})).status,400);
  assert.equal((await post('/tenant/data/preferences',{observationMinutes:15,density:'comfortable',expectedVersion:1},{origin:'https://evil.invalid',cookie})).status,403);
  assert.equal((await post('/tenant/data/preferences',{observationMinutes:15,density:'comfortable',expectedVersion:1,workspaceId:randomUUID()})).status,400);
  assert.equal(calls.length,0);
  assert.deepEqual(await (await get('/tenant/data/preferences')).json(),{status:'ok',preferences:prefs});
  const saved=await post('/tenant/data/preferences',{observationMinutes:15,density:'comfortable',expectedVersion:1});assert.equal(saved.status,200);
  assert.equal((await post('/tenant/data/preferences',{observationMinutes:15,density:'comfortable',expectedVersion:0})).status,409);
  assert.equal((await post('/tenant/data/workflows/templates',{templateId,steps:['database']})).status,201);
  assert.equal((await post('/tenant/data/workflows/revisions',{templateId,expectedRevision:1,steps:['database','release_evidence']})).status,201);
  assert.equal((await post('/tenant/data/workflows/proposals',{runId,templateId,revision:2})).status,201);
  assert.equal((await post('/tenant/data/workflows/execute',{runId})).status,404);
  const providers=await (await get('/tenant/data/providers')).text();assert.doesNotMatch(providers,/private-fixture|secret-fixture/);
  const console=await get('/tenant/data');assert.equal(console.status,200);assert.equal(console.headers.get('cache-control'),'no-store');
  assert.match(console.headers.get('content-security-policy'),/script-src 'self'; connect-src 'self'/);
  assert.match(console.headers.get('content-security-policy'),/form-action 'none'/);
  assert.match(await console.text(),/Workspace operations/);
  const json=await get('/tenant/data/preferences');assert.doesNotMatch(json.headers.get('content-security-policy'),/script-src|connect-src/);
  assert.equal((await get('/tenant/data',{})).status,401);
  assert.equal((await get('/tenant/data',{cookie,'sec-fetch-site':'cross-site','sec-fetch-mode':'cors'})).status,403);
  assert.equal((await post('/tenant/data/workflows/proposals',{runId,templateId,revision:2},{origin:'https://evil.invalid',cookie})).status,403);
  agent.tenantDataRuntimes.preferences.verified=false;assert.equal((await get('/tenant/data/preferences')).status,503);assert.equal((await get('/tenant/data/workflows')).status,200);
  valid=false;assert.equal((await get('/tenant/data/workflows')).status,401);
  for(const r of Object.values(agent.tenantDataRuntimes))r.verified=false;
  assert.equal(tenantDataAvailable(agent,baseEnv),false);assert.equal((await get('/tenant/data')).status,404);
 }finally{await new Promise(r=>server.close(r));}
});
