import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import http from 'node:http';
import {createTenantPairingController,pairingConfiguration,createOptionalTenantPairing,registerTenantPairingRoutes,PAIR_COOKIE,TENANT_COOKIE} from '../src/services/tenant-pairing.js';
import {SESSION_COOKIE} from '../src/services/dashboard-http-auth.js';
import {SlackAIAgent} from '../index.js';

const rand=()=>randomBytes(32).toString('base64url'),origin='https://agent.example.invalid';
export const pairingFixture=()=>{
 const env={TENANT_PAIRING_ENABLED:'true',TENANT_PAIRING_TEAM_ID:'TSESSIONFIXTUREA',TENANT_PAIRING_OWNER_SLACK_ID:'USESSIONFIXTURE',TENANT_PAIRING_APP_ID:'APAIRFIXTURE',SLACK_PRIVATE_CHANNEL_ID:'CSESSIONFIXTURE',SLACK_OPERATOR_IDS:'USESSIONFIXTURE',DASHBOARD_ORIGIN:origin};
 const command={command:'/analyze',team_id:env.TENANT_PAIRING_TEAM_ID,user_id:env.TENANT_PAIRING_OWNER_SLACK_ID,api_app_id:env.TENANT_PAIRING_APP_ID,channel_id:env.SLACK_PRIVATE_CHANNEL_ID};
 const context={teamId:command.team_id,userId:command.user_id,botId:'BSESSIONFIXTURE',botUserId:'USESSIONBOT',isEnterpriseInstall:false};
 const auth={ok:true,team_id:command.team_id,user_id:context.botUserId,bot_id:context.botId};
 const channel={ok:true,channel:{id:command.channel_id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
 return {env,command,context,auth,channel};
};
test('tenant pairing pilot config fails closed for missing flag, invalid identity and reused/privileged database credentials',()=>{
 const {env}=pairingFixture();assert.ok(pairingConfiguration(env));
 for(const changes of [{TENANT_PAIRING_ENABLED:'false'},{TENANT_PAIRING_TEAM_ID:'wrong'},{TENANT_PAIRING_APP_ID:'wrong'},{SLACK_APP_ID:'AOTHER'},{SLACK_OPERATOR_IDS:'UOTHER'},{DASHBOARD_ORIGIN:'http://insecure.invalid'}])assert.equal(pairingConfiguration({...env,...changes}),null);
 assert.equal(createOptionalTenantPairing(env),null);
 assert.equal(createOptionalTenantPairing({...env,TENANT_SESSION_DATABASE_URI:'postgres://owner@localhost/db'}),null);
 assert.equal(createOptionalTenantPairing({...env,TENANT_SESSION_DATABASE_URI:'postgres://slack_agent_tenant_session@localhost/db',DATABASE_URI:'postgres://slack_agent_tenant_session@localhost/db'}),null);
});
test('real Express pairing routes and private SDK adapter enforce two-channel owner confirmation, cookie separation, CSRF and replay',async()=>{
 const f=pairingFixture(),cfg=pairingConfiguration(f.env),legacy=rand(),otherOwner=rand(),code=rand(),token=rand();
 const calls=[];let issuedBinder,revoked=false;
 const store={
  async issueChallenge(identity,binder,options){calls.push('issue');assert.deepEqual(identity,cfg.expected);assert.deepEqual(options,{ownerOnly:true});issuedBinder=binder;return {status:'issued',code};},
  async exchange(challenge,binder,options){calls.push('exchange');assert.deepEqual(options,{expectedIdentity:cfg.expected,ownerOnly:true});return challenge===code&&binder===issuedBinder?{status:'issued',token}:{status:'denied'};},
  async resolve(raw){calls.push('resolve');return raw===token&&!revoked?{status:'verified',role:'owner',identity:cfg.expected}:{status:'denied'};},
  async revoke(raw){calls.push('revoke');revoked=raw===token;return {status:revoked?'revoked':'denied'};}
 };
 const agent={ready:true,privateChannelVerified:true,slackConnected:true,tenantPairingRuntime:{verified:true,config:cfg,store},webClient:{auth:{test:async()=>f.auth},conversations:{info:async()=>f.channel}}};
 const controller=createTenantPairingController(agent,f.env);
 const handlers=new Map(),messages=[];
 agent.tenantPairingController=controller;agent.slackApp={event(){},error(){},action(){},command(name,handler){handlers.set(name,handler);}};
 const previous={SLACK_PRIVATE_CHANNEL_ID:process.env.SLACK_PRIVATE_CHANNEL_ID,SLACK_OPERATOR_IDS:process.env.SLACK_OPERATOR_IDS};
 Object.assign(process.env,{SLACK_PRIVATE_CHANNEL_ID:f.env.SLACK_PRIVATE_CHANNEL_ID,SLACK_OPERATOR_IDS:f.env.SLACK_OPERATOR_IDS});
 SlackAIAgent.prototype.setupSlackEvents.call(agent);
 const app=express();
 const auth=(req,res,next)=>{if(![legacy,otherOwner].some(v=>String(req.headers.cookie).includes(SESSION_COOKIE+'='+v)))return res.sendStatus(401);req.dashboardSession=true;req.dashboardRole='owner';next();};
 registerTenantPairingRoutes(app,controller,auth,f.env);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port;
 const post=(path,body,cookies=SESSION_COOKIE+'='+legacy,site=origin)=>fetch(base+path,{method:'POST',headers:{origin:site,'content-type':'application/x-www-form-urlencoded',cookie:cookies},body:new URLSearchParams(body),redirect:'manual'});
 const get=(path,cookies='')=>fetch(base+path,{headers:{cookie:cookies},redirect:'manual'});
 try{
  assert.equal((await get('/tenant/pair')).status,401);
  const rawGet=(headers)=>new Promise((resolve,reject)=>{const req=http.get(base+'/tenant/pair',{headers},res=>{let body='';res.on('data',c=>body+=c);res.on('end',()=>resolve({status:res.statusCode,text:async()=>body}));});req.on('error',reject);});
  const navigation={'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document',accept:'text/html'};
  assert.equal((await rawGet({...navigation,cookie:SESSION_COOKIE+'='+legacy})).status,200);
  assert.equal((await fetch(base+'/tenant/pair',{headers:{'sec-fetch-site':'cross-site','sec-fetch-mode':'cors',cookie:SESSION_COOKIE+'='+legacy}})).status,403);
  const basic='Basic '+Buffer.from('admin:'+rand()).toString('base64');
  const withBasic=await rawGet({...navigation,cookie:SESSION_COOKIE+'='+legacy,authorization:basic});
  assert.equal(withBasic.status,200);assert.match(await withBasic.text(),/Start pairing/);
  assert.equal((await rawGet({...navigation,authorization:basic})).status,401);
  assert.equal((await rawGet({...navigation,cookie:SESSION_COOKIE+'='+legacy,authorization:'Bearer '+rand()})).status,400);
  assert.equal((await fetch(base+'/tenant/pair',{headers:{cookie:SESSION_COOKIE+'='+legacy,authorization:basic}})).status,400);
  assert.equal((await post('/tenant/pair/start',{intent:'pair'},SESSION_COOKIE+'='+legacy,'https://evil.invalid')).status,403);
  assert.equal((await post('/tenant/pair/start?workspaceId=other',{intent:'pair'})).status,400);
  const start=await post('/tenant/pair/start',{intent:'pair'});assert.equal(start.status,200);
  const pair=start.headers.get('set-cookie'),binder=/^__Host-slack-agent-tenant-pair=([A-Za-z0-9_-]{43});/.exec(pair)?.[1];assert.ok(binder);
  assert.match(pair,/HttpOnly; Secure; SameSite=Strict/);assert.equal(start.headers.get('cache-control'),'no-store');
  const html=await start.text();assert.ok(html.includes('/analyze pair '+binder));assert.ok(html.includes(cfg.team)&&html.includes(cfg.actor));
  const cookies=SESSION_COOKIE+'='+legacy+'; '+PAIR_COOKIE+'='+binder;
  assert.equal(await controller.slack({...f.command,api_app_id:'AOTHER'},f.context,binder),null);
  assert.equal(await controller.slack({...f.command,user_id:'UOTHER'},f.context,binder),null);
  let acked=false;await handlers.get('/analyze')({command:{...f.command,text:'pair '+binder},context:f.context,ack:async()=>{acked=true;},respond:async m=>{assert.equal(acked,true);messages.push(m);}});
  assert.equal(messages.length,1);assert.equal(messages[0].response_type,'ephemeral');assert.equal(messages[0].mrkdwn,false);assert.ok(messages[0].text.includes(code));
  assert.equal(await controller.slack(f.command,f.context,binder),null);
  assert.equal((await post('/tenant/pair/exchange',{code,confirm:'yes'},SESSION_COOKIE+'='+otherOwner+'; '+PAIR_COOKIE+'='+binder)).status,403);
  assert.equal((await post('/tenant/pair/exchange',{code},cookies)).status,400);
  assert.equal((await post('/tenant/pair/exchange',{code:rand(),confirm:'yes'},cookies)).status,403);
  const exchange=await post('/tenant/pair/exchange',{code,confirm:'yes'},cookies);assert.equal(exchange.status,303);
  assert.equal(exchange.headers.get('location'),'/tenant/session');
  const set=exchange.headers.getSetCookie();assert.ok(set.some(v=>v.startsWith(TENANT_COOKIE+'='+token+';')&&v.includes('HttpOnly; Secure; SameSite=Strict')));
  assert.equal((await post('/tenant/pair/exchange',{code,confirm:'yes'},cookies)).status,403);
  assert.equal((await get('/tenant/session/status',SESSION_COOKIE+'='+legacy)).status,401);
  assert.equal((await get('/tenant/session/status',TENANT_COOKIE+'='+token+'; '+TENANT_COOKIE+'='+token)).status,401);
  const status=await get('/tenant/session/status',TENANT_COOKIE+'='+token);assert.equal(status.status,200);assert.deepEqual(await status.json(),{status:'verified',role:'owner'});
  assert.equal((await post('/tenant/session/logout',{intent:'logout'},TENANT_COOKIE+'='+token,'https://evil.invalid')).status,403);
  assert.equal((await post('/tenant/session/logout',{intent:'logout'},TENANT_COOKIE+'='+token)).status,303);
  assert.equal((await get('/tenant/session/status',TENANT_COOKIE+'='+token)).status,401);
  agent.tenantPairingRuntime.verified=false;
  assert.equal((await get('/tenant/pair',SESSION_COOKIE+'='+legacy)).status,404);
  assert.equal(calls.filter(c=>c==='issue').length,1);assert.equal(calls.filter(c=>c==='exchange').length,2);
 }finally{await new Promise(r=>server.close(r));for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
