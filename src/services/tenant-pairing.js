// Opt-in single-owner pilot. Existing dashboard session and configured Slack
// actor are BOTH required; no public self-enrollment or tenant selection.
import {createHash,randomBytes} from 'node:crypto';
import pg from 'pg';
import {databaseConfig} from './db-config.js';
import {createTenantSessionStore,assertTenantSessionRuntime} from './tenant-sessions.js';
import {expectedSlackIdentity,verifiedSlackCommandIdentity} from './slack-tenant-identity.js';
import {rawValid,sessionHash} from './dashboard-sessions.js';
import {dashboardOrigin,exactOrigin,privateHeaders,readSessionCookie} from './dashboard-http-auth.js';
import {hasDuplicateHeader,isOperator,parseCredential} from './safety.service.js';
import express from 'express';
import {hasExplicitTenantSelector} from './legacy-tenant-boundary.js';

export const PAIR_COOKIE='__Host-slack-agent-tenant-pair',TENANT_COOKIE='__Host-slack-agent-tenant';
const digest=x=>createHash('sha256').update('tenant-pilot-binder:v1\0').update(x).digest('hex');
const same=(a,b)=>a?.workspaceId===b?.workspaceId&&a?.principalId===b?.principalId;
const defaultOff=env=>env.TENANT_PAIRING_ENABLED==='true';
export function pairingConfiguration(env=process.env){
 if(!defaultOff(env)||!dashboardOrigin(env))return null;
 const team=env.TENANT_PAIRING_TEAM_ID,actor=env.TENANT_PAIRING_OWNER_SLACK_ID,app=env.TENANT_PAIRING_APP_ID;
 const expected=expectedSlackIdentity(team,actor);
 if(!expected||typeof app!=='string'||!/^A[A-Z0-9]{1,79}$/.test(app)||!isOperator(actor,env.SLACK_PRIVATE_CHANNEL_ID,env)||
  (env.SLACK_APP_ID!==undefined&&env.SLACK_APP_ID!==app))return null;
 return Object.freeze({team,actor,app,expected,origin:dashboardOrigin(env)});
}
// Pilot sessions use a distinct ordinary login. Do not use the legacy DB
// URI, tenant reader, provisioning principal or an HTTP transport fallback.
export function createOptionalTenantPairing(env=process.env){
 const config=pairingConfiguration(env),uri=env.TENANT_SESSION_DATABASE_URI;
 if(!config||typeof uri!=='string'||uri===env.DATABASE_URI||uri===env.TENANT_DATABASE_URI||uri===env.TENANT_PROVISION_DATABASE_URI)return null;
 try{
  const db=databaseConfig({DATABASE_URI:uri,DB_SSL_ENABLED:'true'});
  const u=new URL(db.connectionString);
  if(u.username!=='slack_agent_tenant_session'||!u.password||(u.port&&u.port!=='5432'))return null;
  const pool=new pg.Pool({...db,max:2,connectionTimeoutMillis:3000,idleTimeoutMillis:10000});
  pool.on('error',()=>{});
  const runtime={config,store:createTenantSessionStore(pool),verified:false,async probe(){
   const c=await pool.connect();let completed=false;
   try{
    await c.query('BEGIN READ ONLY');await c.query("SET LOCAL statement_timeout='3s'");await assertTenantSessionRuntime(c);
    await c.query("SELECT set_config('slack_agent.tenant_workspace','',true),set_config('slack_agent.tenant_principal','',true),set_config('slack_agent.tenant_challenge_hash','',true),set_config('slack_agent.tenant_session_hash','',true)");
    const r=await c.query('SELECT NOT EXISTS(SELECT 1 FROM agent_tenant.login_challenges) AND NOT EXISTS(SELECT 1 FROM agent_tenant.browser_sessions) AS safe');
    if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant pairing role unavailable');
    await c.query('COMMIT');completed=true;runtime.verified=true;
   }finally{if(!completed)try{await c.query('ROLLBACK');}catch{}c.release(completed?undefined:true);}
  },async close(){runtime.verified=false;await pool.end();}};
  return runtime;
 }catch{return null;}
}

const now=()=>performance.now();
export function createTenantPairingController(agent,env=process.env,{clock=now}={}){
 const pending=new Map();let windowStart=0,starts=0,slackBusy=false,exchangeBusy=0,sessionWindow=0,sessionCalls=0,sessionInFlight=0;
 const runtime=()=>agent.tenantPairingRuntime;
 const ready=()=>{
  const a=runtime(),cfg=pairingConfiguration(env);
  return !!(a?.verified===true&&a.store&&cfg&&agent.ready===true&&agent.privateChannelVerified===true&&agent.slackConnected===true&&!agent.readOnly&&!agent.stopping&&
   cfg.team===a.config?.team&&cfg.actor===a.config?.actor&&cfg.app===a.config?.app&&cfg.origin===a.config?.origin);
 };
 const clean=()=>{const t=clock();for(const [key,row] of pending)if(row.expires<=t)pending.delete(key);return t;};
 const find=binder=>{clean();return rawValid(binder)?pending.get(digest(binder)):undefined;};
 const reserveSession=()=>{const t=clock();if(t-sessionWindow>=60000){sessionWindow=t;sessionCalls=0;}
  if(sessionCalls>=60||sessionInFlight>=2)return false;sessionCalls++;sessionInFlight++;return true;};
 return {
  ready,
  config:()=>runtime()?.config,
  begin(legacy){
   if(!ready()||!rawValid(legacy))return null;
   const t=clean();if(t-windowStart>=60000){windowStart=t;starts=0;}
   if(starts>=10||pending.size>=32)return null;
   const source=sessionHash(legacy);
   // One current pairing per legacy owner session; no raw binder stored.
   for(const [key,row] of pending)if(row.source===source)pending.delete(key);
   const binder=randomBytes(32).toString('base64url');
   pending.set(digest(binder),{source,expires:t+300000,attempts:0,state:'pending'});starts++;return binder;
  },
  async slack(command,context,binder){
   const row=find(binder),cfg=runtime()?.config;
   if(!ready()||!row||row.state!=='pending'||slackBusy||command?.team_id!==cfg?.team||command?.user_id!==cfg?.actor||command?.api_app_id!==cfg?.app||
      !isOperator(command.user_id,command.channel_id,env))return null;
   // Reserve synchronously so the private command cannot be raced.
   row.state='issuing';slackBusy=true;
   try{
    const [auth,channel]=await Promise.all([agent.webClient.auth.test(),agent.webClient.conversations.info({channel:command.channel_id})]);
    const identity=verifiedSlackCommandIdentity(command,context,auth,channel,env);
    if(!identity||!same(identity,cfg.expected)||!ready()||find(binder)!==row){pending.delete(digest(binder));return null;}
    const result=await runtime().store.issueChallenge(identity,binder,{ownerOnly:true});
    if(result.status!=='issued'||!rawValid(result.code)||!ready()||find(binder)!==row){pending.delete(digest(binder));return null;}
    row.state='issued';return result.code;
   }catch{pending.delete(digest(binder));return null;}
   finally{slackBusy=false;}
  },
  async exchange(legacy,binder,code){
   const row=find(binder),cfg=runtime()?.config;
   if(!ready()||!row||row.state!=='issued'||!rawValid(legacy)||row.source!==sessionHash(legacy)||!rawValid(code)||row.attempts>=5||exchangeBusy>=2)return null;
   row.attempts++;row.state='exchanging';exchangeBusy++;
   try{
    const result=await runtime().store.exchange(code,binder,{expectedIdentity:cfg.expected,ownerOnly:true});
    if(result.status==='issued'&&rawValid(result.token)){
     const current=find(binder)===row;pending.delete(digest(binder));
     if(!current||!ready()){try{await runtime().store.revoke(result.token,{expectedIdentity:cfg.expected,ownerOnly:true});}catch{}return null;}
     return result.token;
    }
    if(find(binder)===row){if(row.attempts>=5)pending.delete(digest(binder));else row.state='issued';}
    return null;
   }catch{pending.delete(digest(binder));return null;}finally{exchangeBusy--;}
  },
  async resolve(token){
   if(!ready()||!rawValid(token)||!reserveSession())return null;
   try{const result=await runtime().store.resolve(token);return ready()&&result.status==='verified'&&result.role==='owner'&&same(result.identity,runtime().config.expected)?result:null;}catch{return null;}finally{sessionInFlight--;}
  },
  async revoke(token){
   if(!ready()||!rawValid(token)||!reserveSession())return false;
   try{return (await runtime().store.revoke(token,{expectedIdentity:runtime().config.expected,ownerOnly:true})).status==='revoked';}catch{return false;}finally{sessionInFlight--;}
  }
 };
}
export function tenantCookie(req,name){
 const raw=req.get('cookie');
 if(typeof raw!=='string'||raw.length>8192||hasDuplicateHeader(req,'cookie'))return null;
 let value=null;
 for(const part of raw.split(';')){
  const [key,...rest]=part.trim().split('=');
  if(key.trim()!==name)continue;
  if(key!==name||value!==null||rest.length!==1||!rawValid(rest[0]))return null;
  value=rest[0];
 }
 return value;
}
// Safe top-level navigation may arrive from a ChatGPT link. It cannot
// mutate or authenticate: cookies still resolve through the existing gates.
// Browser-cached Basic credentials are ignored (never a tenant authority).
export const tenantDocumentNavigation=req=>req.method==='GET'&&req.get('sec-fetch-mode')==='navigate'&&req.get('sec-fetch-dest')==='document'&&/\btext\/html\b/i.test(req.get('accept')??'');
export function tenantBrowserAuthorizationAllowed(req){
 const value=req.get('authorization');
 if(value===undefined)return true;
 if(hasDuplicateHeader(req,'authorization')||!/^Basic /i.test(value)||!parseCredential(value))return false;
 return tenantDocumentNavigation(req)||req.get('sec-fetch-site')==='same-origin';
}
function setCookie(res,name,value,age){res.append('Set-Cookie',name+'='+value+'; Path=/; Max-Age='+(value?age:0)+'; HttpOnly; Secure; SameSite=Strict');}
function headers(res){return privateHeaders(res).set('Referrer-Policy','same-origin').set('Content-Security-Policy',"default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");}
const page=(title,content)=>'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+title+'</title><link rel="stylesheet" href="/dashboard-assets/dashboard.css"></head><body><main id="main" class="tenant-pair-main"><section class="panel tenant-pair-card"><p class="eyebrow">PRIVATE WORKSPACE · OWNER VERIFICATION</p><h1>'+title+'</h1>'+content+'</section></main></body></html>';
const fail=(res,status)=>headers(res).status(status).send(page('Tenant pairing unavailable','<p>Unable to complete the request. Return to the owner dashboard and use the private pairing link to restart if necessary.</p><p><a href="/dashboard">Return to dashboard</a></p><p><a href="/tenant/pair">Restart pairing</a></p>'));
const fields=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k));
export function registerTenantPairingRoutes(app,controller,legacyAuth,env=process.env,{dataAvailable=()=>false}={}){
 if(!controller)return;
 const gate=(req,res,next)=>{
  headers(res);
  if(!controller.ready())return res.status(404).end();
  if(req.originalUrl.includes('?')||hasExplicitTenantSelector(req)||!tenantBrowserAuthorizationAllowed(req)||hasDuplicateHeader(req,'cookie')||hasDuplicateHeader(req,'origin'))return fail(res,400);
  if(req.method==='GET'&&req.get('sec-fetch-site')!==undefined&&req.get('sec-fetch-site')!=='same-origin'&&req.get('sec-fetch-site')!=='none'&&!(req.path==='/tenant/pair'&&tenantDocumentNavigation(req)))return fail(res,403);
  return next();
 };
 const owner=(req,res,next)=>req.dashboardSession===true&&req.dashboardRole==='owner'&&rawValid(readSessionCookie(req).value)?next():fail(res,403);
 const parser=express.urlencoded({extended:false,limit:'512b',parameterLimit:3});
 const post=(req,res,next)=>exactOrigin(req,env)&&req.is('application/x-www-form-urlencoded')&&!hasDuplicateHeader(req,'content-type')?parser(req,res,err=>err?fail(res,400):next()):fail(res,403);
 const expected=()=>{const c=controller.config();return '<p>Expected Slack workspace: <strong>'+c.team+'</strong>; owner: <strong>'+c.actor+'</strong>.</p>';};
 app.get('/tenant/pair',gate,legacyAuth,owner,(_req,res)=>headers(res).send(page('Pair verified workspace',expected()+'<p>Only start pairing from your own browser and private Slack channel. Never share either code.</p><form method="post" action="/tenant/pair/start"><input type="hidden" name="intent" value="pair"><button class="check-primary" type="submit">Start pairing</button></form>')));
 app.post('/tenant/pair/start',gate,post,legacyAuth,owner,(req,res)=>{
  if(!fields(req.body,['intent'])||req.body.intent!=='pair')return fail(res,400);
  const binder=controller.begin(readSessionCookie(req).value);if(!binder)return fail(res,429);
  setCookie(res,PAIR_COOKIE,binder,300);
  return headers(res).send(page('Confirm private Slack pairing',expected()+'<p>In the configured private Slack channel, personally run the following command. Never send it to anyone else.</p><pre>/analyze pair '+binder+'</pre><form method="post" action="/tenant/pair/exchange"><label for="code">Private one-time challenge</label><input id="code" name="code" type="text" spellcheck="false" autocapitalize="none" autocomplete="off" required maxlength="43"><label><input type="checkbox" name="confirm" value="yes" required> I initiated this pairing and the workspace and owner above are mine.</label><button class="check-primary" type="submit">Confirm pairing</button></form>'));
 });
 app.post('/tenant/pair/exchange',gate,post,legacyAuth,owner,async(req,res)=>{
  if(!fields(req.body,['code','confirm'])||req.body.confirm!=='yes'||!rawValid(req.body.code))return fail(res,400);
  const binder=tenantCookie(req,PAIR_COOKIE),token=await controller.exchange(readSessionCookie(req).value,binder,req.body.code);
  if(!token)return fail(res,403);
  setCookie(res,PAIR_COOKIE,'',0);setCookie(res,TENANT_COOKIE,token,43200);return res.redirect(303,'/tenant/session');
 });
 app.get('/tenant/session',gate,async(req,res)=>{
  const resolved=await controller.resolve(tenantCookie(req,TENANT_COOKIE));if(!resolved)return fail(res,401);
  return headers(res).send(page('Verified workspace session',expected()+'<p>Role: owner. No workflow execution or provider routing is enabled.</p>'+(dataAvailable()?'<p><a href="/tenant/data">Open tenant operations console</a></p>':'')+'<form method="post" action="/tenant/session/logout"><input type="hidden" name="intent" value="logout"><button class="reset" type="submit">Sign out</button></form>'));
 });
 app.get('/tenant/session/status',gate,async(req,res)=>{
  const resolved=await controller.resolve(tenantCookie(req,TENANT_COOKIE));if(!resolved)return res.status(401).json({status:'unavailable'});
  return res.json({status:'verified',role:'owner'});
 });
 app.post('/tenant/session/logout',gate,post,async(req,res)=>{
  if(!fields(req.body,['intent'])||req.body.intent!=='logout')return fail(res,400);
  const token=tenantCookie(req,TENANT_COOKIE);
  if(!await controller.revoke(token))return fail(res,403);
  setCookie(res,TENANT_COOKIE,'',0);return res.redirect(303,'/tenant/pair');
 });
}
