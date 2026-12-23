import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import {oauthConfiguration,authorizeUrl,validateSlackGrant,exchangeSlackGrant,sealOAuthValue,openOAuthValue,parseOAuthCallback,registerSlackOAuthRoutes,OAUTH_COOKIE} from '../src/services/slack-oauth-readiness.js';
import {verifiedWorkspaceNamespace} from '../src/services/workspace-preferences.js';
import {SESSION_COOKIE} from '../src/services/dashboard-http-auth.js';
import {renderDashboard,demoDashboardView,renderViewerDashboard} from '../src/dashboard/render.js';
const random=()=>randomBytes(32).toString('base64url');
const fixture=()=>{
 const channel='COAUTHFIXTURE',env={SLACK_PRIVATE_CHANNEL_ID:channel,DASHBOARD_ORIGIN:'https://fixture.example.invalid',DASHBOARD_TOKEN:random(),SLACK_OAUTH_INSTALL_ENABLED:'true',SLACK_OAUTH_CLIENT_ID:'12345.67890',SLACK_OAUTH_CLIENT_SECRET:random(),SLACK_OAUTH_APP_ID:'AFIXTURE',SLACK_OAUTH_ALLOWED_TEAM_ID:'TFIXTURE',SLACK_OAUTH_ENCRYPTION_KEY:random()};
 const scope=verifiedWorkspaceNamespace({ok:true,channel:{id:channel,is_private:true,is_member:true,is_shared:false,is_ext_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}},channel);
 return {env,scope,agent:{ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scope}};
};
const grant=cfg=>({ok:true,token_type:'bot',scope:'team:read',access_token:'xo'+'xb-'+randomBytes(24).toString('hex'),app_id:cfg.appId,team:{id:cfg.teamId},is_enterprise_install:false,enterprise:null,bot_user_id:'UFIXTURE',authed_user:{id:'UINSTALL'}});
test('OAuth disabled by default; separate validated configuration and exact authorize URL',()=>{
 const {env}=fixture();assert.equal(oauthConfiguration({}),null);assert.equal(oauthConfiguration({...env,SLACK_OAUTH_INSTALL_ENABLED:'false'}),null);
 assert.equal(oauthConfiguration({...env,SLACK_OAUTH_ENCRYPTION_KEY:env.DASHBOARD_TOKEN}),null);
 assert.equal(oauthConfiguration({...env,SLACK_APP_ID:env.SLACK_OAUTH_APP_ID}),null);
 assert.equal(oauthConfiguration({...env,DASHBOARD_ORIGIN:'http://insecure.invalid'}),null);
 const cfg=oauthConfiguration(env),state=random(),url=new URL(authorizeUrl(cfg,state));
 assert.equal(url.origin,'https://slack.com');assert.equal(url.pathname,'/oauth/v2/authorize');assert.equal(url.searchParams.get('scope'),'team:read');assert.equal(url.searchParams.get('team'),cfg.teamId);assert.equal(url.searchParams.get('state'),state);assert.equal(url.searchParams.get('redirect_uri'),env.DASHBOARD_ORIGIN+'/slack/oauth/callback');
 assert.equal(url.searchParams.has('user_scope'),false);assert.equal(url.searchParams.has('client_secret'),false);
 assert.ok(!url.href.includes(env.SLACK_OAUTH_CLIENT_SECRET));assert.notEqual(oauthConfiguration({...env,SLACK_OAUTH_CLIENT_SECRET:random()}).fingerprint,cfg.fingerprint);
});
test('AES-GCM authenticated purpose/scope/reference/config and tamper proof',()=>{
 const {env,scope}=fixture(),cfg=oauthConfiguration(env),reference='a'.repeat(64),code='fictional-code-'+random(),token=grant(cfg).access_token;
 const a=sealOAuthValue(cfg,'code',scope,reference,code),b=sealOAuthValue(cfg,'code',scope,reference,code),sealed=sealOAuthValue(cfg,'bot-token',scope,reference,token);
 assert.notDeepEqual(a,b);assert.equal(openOAuthValue(cfg,'code',scope,reference,a),code);assert.equal(openOAuthValue(cfg,'bot-token',scope,reference,sealed),token);
 assert.ok(!a.includes(Buffer.from(code)));assert.ok(!sealed.includes(Buffer.from(token)));
 const tampered=Buffer.from(a);tampered[tampered.length-1]^=1;
 for(const args of [[cfg,'code',scope,reference,tampered],[cfg,'bot-token',scope,reference,a],[cfg,'code','b'.repeat(64),reference,a],[cfg,'code',scope,'c'.repeat(64),a],[oauthConfiguration({...env,SLACK_OAUTH_ENCRYPTION_KEY:random()}),'code',scope,reference,a]])assert.throws(()=>openOAuthValue(...args),/Installation unavailable/);
});
test('exchange fixed endpoint, Basic client proof, redirect denied; strict token response and bounded body',async()=>{
 const {env}=fixture(),cfg=oauthConfiguration(env),g=grant(cfg);
 assert.equal(validateSlackGrant(g,cfg),g.access_token);assert.equal(validateSlackGrant({...g,is_enterprise_install:undefined},cfg),g.access_token);
 for(const broken of [{...g,team:{id:'TOTHER'}},{...g,app_id:'AOTHER'},{...g,enterprise:{id:'EOTHER'}},{...g,is_enterprise_install:true},{...g,scope:'team:read,chat:write'},{...g,token_type:'user'},{...g,refresh_token:'fictional'},{...g,expires_in:123},{...g,authed_user:{access_token:'fictional'}},{...g,incoming_webhook:{}},{...g,ok:false}])assert.equal(validateSlackGrant(broken,cfg),null);
 const code='fictional-code-'+random(),calls=[];
 const token=await exchangeSlackGrant(cfg,code,async(url,options)=>{calls.push([url,options]);return new Response(JSON.stringify(g));});
 assert.equal(token,g.access_token);assert.equal(calls.length,1);const [url,options]=calls[0];
 assert.equal(url,'https://slack.com/api/oauth.v2.access');assert.equal(options.redirect,'error');assert.equal(options.method,'POST');
 assert.equal(options.headers.authorization,'Basic '+Buffer.from(cfg.clientId+':'+cfg.clientSecret).toString('base64'));
 assert.deepEqual([...new URLSearchParams(options.body).keys()],['code','redirect_uri']);assert.equal(new URLSearchParams(options.body).get('code'),code);
 await assert.rejects(exchangeSlackGrant(cfg,code,async()=>new Response('x'.repeat(17000))),/uncertain/);
 await assert.rejects(exchangeSlackGrant(cfg,code,async()=>new Response(JSON.stringify({...g,scope:'chat:write'}))),/uncertain/);
 await assert.rejects(exchangeSlackGrant(cfg,code,async()=>new Response('',{status:302,headers:{location:'https://other.invalid'}})),/uncertain/);
});
test('callback parser rejects duplicate, extra, forged state and error inputs',()=>{
 const state=random(),code='fictional-code',url='/slack/oauth/callback?state='+state+'&code='+code;
 assert.deepEqual(parseOAuthCallback(url),{state,code});
 for(const u of [url+'&code=duplicate',url+'&team=TFIXTURE',url+'&state='+state,'/slack/oauth/callback?state=x&code='+code,'/slack/oauth/callback?state='+state+'&error=access_denied'])assert.equal(parseOAuthCallback(u),null);
});
test('actual HTTP OAuth begin/stage/finalize gates, clean callback, no unauthorized exchange or credentials in responses',async()=>{
 const {env,scope,agent}=fixture(),cfg=oauthConfiguration(env),raw=random(),other=random(),browser=random(),state=random(),code='fictional-code-'+random(),reference='a'.repeat(64),token=grant(cfg).access_token;let staged=false,claimed=false,exchanges=0,callbackAttempts=0;
 agent.oauthInstallStore={status:async(s,_c,on,b)=>{assert.equal(s,scope);return staged&&on===raw&&b===browser?'awaiting_finalize':'available';},begin:async(s,_c,on)=>{assert.equal(s,scope);return on===raw?{state,browser}:null;},stage:async(s,_c,st,b,co)=>{callbackAttempts++;assert.equal(s,scope);if(st===state&&b===browser&&co===code){staged=true;return true;}return false;},claim:async(s,_c,on,b)=>{if(s!==scope||on!==raw||b!==browser||!staged||claimed)return null;claimed=true;return {code,reference};},complete:async(s,_c,on,ref,t)=>s===scope&&on===raw&&ref===reference&&t===token,quarantineUncertain:async()=>true};
 const app=express(),auth=(req,res,next)=>{if(!req.get('x-test-role'))return res.sendStatus(401);req.dashboardSession=req.get('x-test-role')!=='bearer';req.dashboardRole=req.get('x-test-role')==='viewer'?'viewer':'owner';next();};
 registerSlackOAuthRoutes(app,agent,auth,express.json({limit:'512b'}),env,{exchange:async(_c,c)=>{assert.equal(c,code);exchanges++;return token;}});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const base='http://127.0.0.1:'+server.address().port+'/slack/oauth/',cookie=SESSION_COOKIE+'='+raw,withBrowser=cookie+'; '+OAUTH_COOKIE+'='+browser;
  const post=(action,headers={},body={action})=>fetch(base+action,{method:'POST',redirect:'manual',headers:{origin:env.DASHBOARD_ORIGIN,'content-type':'application/json','x-agent-workflow':'mutate','x-test-role':'owner',cookie:withBrowser,...headers},body:JSON.stringify(body)});
  assert.equal((await post('begin',{origin:'https://other.invalid'})).status,403);
  assert.equal((await post('begin',{'x-test-role':'viewer'})).status,403);assert.equal((await post('begin',{'x-test-role':'bearer'})).status,403);
  assert.equal((await post('begin',{}, {action:'begin',team:'TOTHER'})).status,400);
  const b=await post('begin',{cookie});assert.equal(b.status,200);assert.match(b.headers.get('set-cookie'),/HttpOnly; Secure; SameSite=Lax/);
  const beginData=await b.json();assert.equal(new URL(beginData.authorizeUrl).searchParams.get('state'),state);assert.ok(!JSON.stringify(beginData).includes(cfg.clientSecret));
  assert.equal((await post('finalize')).status,409);assert.equal(exchanges,0);
  const cb=(st,b)=>fetch(base+'callback?state='+st+'&code='+code,{redirect:'manual',headers:{cookie:OAUTH_COOKIE+'='+b}});
  const forged=await cb(random(),browser);assert.equal(forged.status,303);assert.equal(forged.headers.get('location'),'/slack/oauth/return');assert.equal(staged,false);
  const valid=await cb(state,browser);assert.equal(valid.status,303);assert.equal(valid.headers.get('location'),'/slack/oauth/return');assert.equal(staged,true);assert.equal(exchanges,0);
  const returnPage=await fetch(base+'return');assert.match(await returnPage.text(),/Open owner console/);
  assert.equal((await post('finalize',{cookie:SESSION_COOKIE+'='+other+'; '+OAUTH_COOKIE+'='+browser})).status,409);
  const f=await post('finalize');assert.equal(f.status,200);assert.deepEqual(await f.json(),{status:'quarantined'});assert.match(f.headers.get('set-cookie'),/Max-Age=0/);
  assert.equal(exchanges,1);assert.equal((await post('finalize')).status,409);assert.equal(exchanges,1);
  for(let i=0;i<15;i++)assert.equal((await cb(random(),browser)).status,303);assert.equal(callbackAttempts,12);
  env.SLACK_OAUTH_INSTALL_ENABLED='false';assert.equal((await post('begin')).status,404);assert.equal((await cb(state,browser)).status,404);
 }finally{await new Promise(r=>server.close(r));}
});
test('Slack install owner panel omitted from public and viewer',()=>{
 assert.match(renderDashboard({sessionAuthenticated:true,knowledgeSearchEnabled:true}),/id="installation-finalize"/);
 assert.doesNotMatch(renderDashboard(demoDashboardView()),/slack-installation\.js|id="installation-finalize"/);
 assert.doesNotMatch(renderViewerDashboard({}),/slack-installation\.js|id="installation-finalize"/);
});
