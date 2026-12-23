import {createHash,createHmac,createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {dashboardOrigin,privateHeaders,readSessionCookie} from './dashboard-http-auth.js';
import {dashboardCredentials,hasDuplicateHeader} from './safety.service.js';
import {sessionHash,version,rawValid} from './dashboard-sessions.js';
import {activeWorkspaceNamespace} from './workspace-preferences.js';
import {workflowRequestGuards} from './workflow-engine.js';

export const OAUTH_COOKIE='__Host-slack-agent-install';
export const OAUTH_SCOPE='team:read';
const CALLBACK='/slack/oauth/callback',AUTHORIZE='https://slack.com/oauth/v2/authorize',ACCESS='https://slack.com/api/oauth.v2.access';
const SHA=/^[a-f0-9]{64}$/;
const validHash=x=>typeof x==='string'&&x.length===64&&SHA.test(x);
const validId=(v,p)=>typeof v==='string'&&v.length>=2&&v.length<=80&&new RegExp('^'+p+'[A-Z0-9]+$').test(v);
const codeValid=x=>typeof x==='string'&&x.length>=8&&x.length<=512&&/^[A-Za-z0-9._-]+$/.test(x);
const tokenValid=x=>typeof x==='string'&&x.length>=24&&x.length<=512&&/^xoxb-[A-Za-z0-9-]+$/.test(x);
const digest=(purpose,value)=>createHash('sha256').update('slack-agent:oauth:'+purpose+':v1\0').update(value).digest('hex');
const random=()=>randomBytes(32).toString('base64url');
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
export function oauthConfiguration(env=process.env){
 if(env.SLACK_OAUTH_INSTALL_ENABLED!=='true')return null;
 const origin=dashboardOrigin(env),owner=dashboardCredentials(env).owner,clientId=env.SLACK_OAUTH_CLIENT_ID,clientSecret=env.SLACK_OAUTH_CLIENT_SECRET,appId=env.SLACK_OAUTH_APP_ID,teamId=env.SLACK_OAUTH_ALLOWED_TEAM_ID,rawKey=env.SLACK_OAUTH_ENCRYPTION_KEY;
 // Confidential server-side OAuth; never switch the existing app to public
 // client/PKCE or request user, admin, message, or history permissions.
 if(!origin||!owner||!rawValid(rawKey)||new Set(rawKey).size<12||typeof clientId!=='string'||!/^\d{1,30}[.]\d{1,30}$/.test(clientId)||typeof clientSecret!=='string'||! /^[A-Za-z0-9_-]{24,128}$/.test(clientSecret)||
  !validId(appId,'A')||!validId(teamId,'T')||appId===env.SLACK_APP_ID||clientId===env.SLACK_CLIENT_ID||rawKey===clientSecret||
  [env.DASHBOARD_TOKEN,env.DASHBOARD_VIEWER_TOKEN,env.SLACK_SIGNING_SECRET,env.SLACK_BOT_TOKEN,env.SLACK_APP_TOKEN,env.GROQ_API_KEY].some(x=>x===rawKey||x===clientSecret))return null;
 const key=Buffer.from(rawKey,'base64url'),credentialVersion=version('owner',owner),redirectUri=origin+CALLBACK;
 const fingerprint=createHmac('sha256',key).update(JSON.stringify(['oauth-config-v1',redirectUri,clientId,clientSecret,appId,teamId,credentialVersion,OAUTH_SCOPE])).digest('hex');
 return {origin,redirectUri,clientId,clientSecret,appId,teamId,key,fingerprint,credentialVersion,existingToken:env.SLACK_BOT_TOKEN};
}
export function authorizeUrl(cfg,state){
 if(!cfg||!rawValid(state))throw Error('Installation unavailable');
 const u=new URL(AUTHORIZE);u.search=new URLSearchParams({client_id:cfg.clientId,scope:OAUTH_SCOPE,redirect_uri:cfg.redirectUri,state,team:cfg.teamId}).toString();return u.href;
}
function aad(purpose,scope,reference,config){
 if(!['code','bot-token'].includes(purpose)||!validHash(scope)||!validHash(reference)||!validHash(config))throw Error('Installation unavailable');
 return Buffer.from(JSON.stringify(['slack-agent:oauth-envelope:v1',purpose,scope,reference,config]));
}
export function sealOAuthValue(cfg,purpose,scope,reference,value){
 if(!cfg||!Buffer.isBuffer(cfg.key)||cfg.key.length!==32||!(purpose==='code'?codeValid(value):purpose==='bot-token'&&tokenValid(value)))throw Error('Installation unavailable');
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',cfg.key,iv);cipher.setAAD(aad(purpose,scope,reference,cfg.fingerprint));
 const body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
 return Buffer.concat([iv,cipher.getAuthTag(),body]);
}
export function openOAuthValue(cfg,purpose,scope,reference,blob){
 if(!Buffer.isBuffer(blob)||blob.length<36||blob.length>540)throw Error('Installation unavailable');
 try{const decipher=createDecipheriv('aes-256-gcm',cfg.key,blob.subarray(0,12));decipher.setAAD(aad(purpose,scope,reference,cfg.fingerprint));decipher.setAuthTag(blob.subarray(12,28));const value=Buffer.concat([decipher.update(blob.subarray(28)),decipher.final()]).toString('utf8');
  if(!(purpose==='code'?codeValid(value):purpose==='bot-token'&&tokenValid(value)))throw Error('invalid');return value;
 }catch{throw Error('Installation unavailable');}
}
// Only the fixed Slack token endpoint, bounded response, no retry/redirect,
// no user token, enterprise install, rotating token or broader scope accepted.
export function validateSlackGrant(data,cfg){
 if(data?.ok!==true||data.token_type!=='bot'||data.scope!==OAUTH_SCOPE||data.app_id!==cfg.appId||data.team?.id!==cfg.teamId||(data.is_enterprise_install!==undefined&&data.is_enterprise_install!==false)||data.enterprise!=null||!validId(data.bot_user_id,'U')||
  !tokenValid(data.access_token)||data.access_token===cfg.existingToken||data.refresh_token!=null||data.expires_in!=null||
  data.incoming_webhook!=null||data.authed_user?.access_token!=null||data.authed_user?.refresh_token!=null||data.authed_user?.scope||data.authed_user?.token_type!=null||data.authed_user?.expires_in!=null)return null;
 return data.access_token;
}
export async function exchangeSlackGrant(cfg,code,fetcher=globalThis.fetch){
 if(!cfg||!codeValid(code))throw Error('Installation unavailable');
 const r=await fetcher(ACCESS,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'authorization':'Basic '+Buffer.from(cfg.clientId+':'+cfg.clientSecret).toString('base64'),'content-type':'application/x-www-form-urlencoded','accept':'application/json'},body:new URLSearchParams({code,redirect_uri:cfg.redirectUri}).toString()});
 if(!r.ok){await r.body?.cancel();throw Error('Installation exchange uncertain');}
 const reader=r.body?.getReader();if(!reader)throw Error('Installation exchange uncertain');
 let size=0;const chunks=[];
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>16384){await reader.cancel();throw Error('Installation exchange uncertain');}chunks.push(value);}}
 finally{reader.releaseLock();}
 try{const result=validateSlackGrant(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size))),cfg);if(!result)throw Error('invalid');return result;}
 catch{throw Error('Installation exchange uncertain');}
}
export async function initSlackOAuth(c){
 await c.query(`CREATE TABLE IF NOT EXISTS public.workspace_oauth_attempts(
 slot SMALLINT PRIMARY KEY CHECK(slot BETWEEN 1 AND 100),namespace CHAR(64) UNIQUE NOT NULL CHECK(namespace ~ '^[a-f0-9]{64}$'),
 state_hash CHAR(64) UNIQUE NOT NULL CHECK(state_hash ~ '^[a-f0-9]{64}$'),
 browser_hash CHAR(64) UNIQUE NOT NULL CHECK(browser_hash ~ '^[a-f0-9]{64}$'),
 session_hash CHAR(64) NOT NULL CHECK(session_hash ~ '^[a-f0-9]{64}$'),
 config_hash CHAR(64) NOT NULL CHECK(config_hash ~ '^[a-f0-9]{64}$'),
 stage TEXT NOT NULL CHECK(stage IN ('pending','staged','claimed','uncertain','complete')),
 encrypted_code BYTEA CHECK(encrypted_code IS NULL OR octet_length(encrypted_code) BETWEEN 36 AND 540),
 created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),expires_at TIMESTAMPTZ NOT NULL,
 CHECK((stage='staged')=(encrypted_code IS NOT NULL)),CHECK(expires_at>created_at AND expires_at<=created_at+INTERVAL '8 minutes')
 )`);
 await c.query(`CREATE TABLE IF NOT EXISTS public.workspace_oauth_quarantine(
 slot SMALLINT PRIMARY KEY CHECK(slot BETWEEN 1 AND 100),namespace CHAR(64) UNIQUE NOT NULL CHECK(namespace ~ '^[a-f0-9]{64}$'),
 team_id TEXT UNIQUE NOT NULL CHECK(team_id ~ '^T[A-Z0-9]{1,79}$'),app_id TEXT NOT NULL CHECK(app_id ~ '^A[A-Z0-9]{1,79}$'),
 config_hash CHAR(64) NOT NULL CHECK(config_hash ~ '^[a-f0-9]{64}$'),
 encrypted_token BYTEA NOT NULL CHECK(octet_length(encrypted_token) BETWEEN 52 AND 540),
 bot_scope TEXT NOT NULL CHECK(bot_scope='team:read'),created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
 )`);
 for(const table of ['workspace_oauth_attempts','workspace_oauth_quarantine']){
  await c.query('REVOKE ALL ON public.'+table+' FROM PUBLIC');await c.query('ALTER TABLE public.'+table+' ENABLE ROW LEVEL SECURITY');await c.query('ALTER TABLE public.'+table+' FORCE ROW LEVEL SECURITY');
  await c.query(`DO $$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='${table}' AND policyname='oauth_allow_v1') THEN CREATE POLICY oauth_allow_v1 ON public.${table} USING(true) WITH CHECK(true); END IF;
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='${table}' AND policyname='oauth_scope_v1') THEN CREATE POLICY oauth_scope_v1 ON public.${table} AS RESTRICTIVE USING(namespace=current_setting('slack_agent.oauth_namespace',true)) WITH CHECK(namespace=current_setting('slack_agent.oauth_namespace',true)); END IF;
  END $$`);
 }
}
async function currentOwner(c,hash,cfg){
 if(!validHash(hash))return false;
 return (await q(c,`SELECT 1 FROM public.dashboard_sessions WHERE session_hash=$1 AND role='owner' AND credential_version=$2 AND created_at>clock_timestamp()-INTERVAL '7 days' AND last_seen_at>clock_timestamp()-INTERVAL '12 hours' FOR UPDATE`,[hash,cfg.credentialVersion])).rowCount===1;
}
const bound=(scope,cfg,raw,browser)=>validHash(scope)&&cfg&&rawValid(raw)&&rawValid(browser);
export function createSlackOAuthStore(pool){
 async function tx(scope,work){
  if(!validHash(scope))throw Error('Installation unavailable');
  const c=await pool.connect();let committed=false;
  try{await q(c,'BEGIN');await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");await q(c,"SELECT set_config('slack_agent.oauth_namespace',$1,true)",[scope]);await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-oauth-v1'))");const v=await work(c);await q(c,'COMMIT');committed=true;return v;}
  finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 return {
  status:(scope,cfg,raw,browser)=>tx(scope,async c=>{
   if(!rawValid(raw)||!await currentOwner(c,sessionHash(raw),cfg))return 'unavailable';
   const installed=(await q(c,'SELECT config_hash FROM public.workspace_oauth_quarantine WHERE namespace=$1',[scope])).rows[0];
   if(installed)return installed.config_hash===cfg.fingerprint?'quarantined':'configuration_changed';
   const attempt=(await q(c,"SELECT stage,session_hash,browser_hash,config_hash,expires_at>clock_timestamp() AS fresh FROM public.workspace_oauth_attempts WHERE namespace=$1",[scope])).rows[0];
   if(!attempt)return 'available';if(['claimed','uncertain','complete'].includes(attempt.stage))return 'review_required';
   if(!attempt.fresh)return 'available';
   if(attempt.config_hash!==cfg.fingerprint||attempt.session_hash!==sessionHash(raw)||!rawValid(browser)||attempt.browser_hash!==digest('browser',browser))return 'pending_other_session';
   return attempt.stage==='staged'?'awaiting_finalize':'awaiting_callback';
  }),
  begin:(scope,cfg,raw)=>tx(scope,async c=>{
   if(!cfg||!rawValid(raw)||!await currentOwner(c,sessionHash(raw),cfg))return null;
   if((await q(c,'SELECT 1 FROM public.workspace_oauth_quarantine WHERE namespace=$1',[scope])).rowCount)return null;
   // Expired pre-exchange attempts only. Never silently retry uncertain grants.
   await q(c,"DELETE FROM public.workspace_oauth_attempts WHERE namespace=$1 AND stage IN ('pending','staged') AND expires_at<=clock_timestamp()",[scope]);
   if((await q(c,'SELECT 1 FROM public.workspace_oauth_attempts WHERE namespace=$1',[scope])).rowCount)return null;
   const state=random(),browser=random(),nowHash=digest('state',state);
   const r=await q(c,`INSERT INTO public.workspace_oauth_attempts(slot,namespace,state_hash,browser_hash,session_hash,config_hash,stage,expires_at)
   SELECT n,$1,$2,$3,$4,$5,'pending',clock_timestamp()+INTERVAL '7 minutes' FROM generate_series(1,100) n WHERE NOT EXISTS(SELECT 1 FROM public.workspace_oauth_attempts a WHERE a.slot=n) ORDER BY n LIMIT 1 ON CONFLICT DO NOTHING RETURNING slot`,[scope,nowHash,digest('browser',browser),sessionHash(raw),cfg.fingerprint]);
   return r.rowCount===1?{state,browser}:null;
  }),
  stage:async(scope,cfg,state,browser,code)=>{
   if(!cfg||!rawValid(state)||!rawValid(browser)||!codeValid(code))return false;
   return tx(scope,async c=>{
    const hash=digest('state',state),b=digest('browser',browser);
    const row=(await q(c,"SELECT session_hash FROM public.workspace_oauth_attempts WHERE namespace=$1 AND state_hash=$2 AND browser_hash=$3 AND config_hash=$4 AND stage='pending' AND expires_at>clock_timestamp()",[scope,hash,b,cfg.fingerprint])).rows[0];
    if(!row||!await currentOwner(c,row.session_hash,cfg))return false;
    const ciphertext=sealOAuthValue(cfg,'code',scope,hash,code);
    return (await q(c,"UPDATE public.workspace_oauth_attempts SET stage='staged',encrypted_code=$5 WHERE namespace=$1 AND state_hash=$2 AND browser_hash=$3 AND config_hash=$4 AND stage='pending' AND expires_at>clock_timestamp() RETURNING slot",[scope,hash,b,cfg.fingerprint,ciphertext])).rowCount===1;
   });
  },
  claim:async(scope,cfg,raw,browser)=>{
   if(!bound(scope,cfg,raw,browser))return null;
   return tx(scope,async c=>{
    const s=sessionHash(raw),b=digest('browser',browser);if(!await currentOwner(c,s,cfg))return null;
    const row=(await q(c,"SELECT state_hash,encrypted_code FROM public.workspace_oauth_attempts WHERE namespace=$1 AND session_hash=$2 AND browser_hash=$3 AND config_hash=$4 AND stage='staged' AND expires_at>clock_timestamp()",[scope,s,b,cfg.fingerprint])).rows[0];
    if(!row)return null;const code=openOAuthValue(cfg,'code',scope,row.state_hash,row.encrypted_code);
    const r=await q(c,"UPDATE public.workspace_oauth_attempts SET stage='claimed',encrypted_code=NULL WHERE namespace=$1 AND state_hash=$2 AND stage='staged' AND expires_at>clock_timestamp() RETURNING slot",[scope,row.state_hash]);
    return r.rowCount===1?{reference:row.state_hash,code}:null;
   });
  },
  complete:async(scope,cfg,raw,reference,token)=>{
   if(!cfg||!rawValid(raw)||!validHash(reference)||!tokenValid(token)||token===cfg.existingToken)return false;
   return tx(scope,async c=>{
    const s=sessionHash(raw);if(!await currentOwner(c,s,cfg))return false;
    const row=(await q(c,"SELECT slot FROM public.workspace_oauth_attempts WHERE namespace=$1 AND state_hash=$2 AND session_hash=$3 AND config_hash=$4 AND stage='claimed' AND expires_at>clock_timestamp()",[scope,reference,s,cfg.fingerprint])).rows[0];if(!row)return false;
    const ciphertext=sealOAuthValue(cfg,'bot-token',scope,digest('installation',cfg.appId+':'+cfg.teamId),token);
    const r=await q(c,`INSERT INTO public.workspace_oauth_quarantine(slot,namespace,team_id,app_id,config_hash,encrypted_token,bot_scope)
     SELECT n,$1,$2,$3,$4,$5,'team:read' FROM generate_series(1,100) n WHERE NOT EXISTS(SELECT 1 FROM public.workspace_oauth_quarantine a WHERE a.slot=n) ORDER BY n LIMIT 1 ON CONFLICT DO NOTHING RETURNING slot`,[scope,cfg.teamId,cfg.appId,cfg.fingerprint,ciphertext]);
    if(r.rowCount!==1)return false;
    const result=await q(c,"UPDATE public.workspace_oauth_attempts SET stage='complete' WHERE namespace=$1 AND state_hash=$2 AND stage='claimed' RETURNING slot",[scope,reference]);if(result.rowCount!==1)throw Error('Installation unavailable');return true;
   });
  },
  quarantineUncertain:(scope,cfg,reference)=>tx(scope,async c=>{
   if(!cfg||!validHash(reference))return false;
   return (await q(c,"UPDATE public.workspace_oauth_attempts SET stage='uncertain',encrypted_code=NULL WHERE namespace=$1 AND state_hash=$2 AND config_hash=$3 AND stage='claimed' RETURNING slot",[scope,reference,cfg.fingerprint])).rowCount===1;
  })
 };
}
const readBrowser=req=>{
 const raw=req.get('cookie');if(raw===undefined)return null;if(hasDuplicateHeader(req,'cookie')||typeof raw!=='string'||raw.length>8192)return false;
 let value=null;for(const part of raw.split(';')){const [name,...rest]=part.trim().split('=');if(name.trim()!==OAUTH_COOKIE)continue;if(name!==OAUTH_COOKIE||value!==null||rest.length!==1||!rawValid(rest[0]))return false;value=rest[0];}return value;
};
const setBrowser=(res,value)=>res.append('Set-Cookie',OAUTH_COOKIE+'='+value+'; Path=/; Max-Age='+(value?480:0)+'; HttpOnly; Secure; SameSite=Lax');
export function parseOAuthCallback(url){
 if(typeof url!=='string'||url.length>2048||!url.startsWith(CALLBACK+'?'))return null;
 const values=new URLSearchParams(url.slice(CALLBACK.length+1));
 if([...values.keys()].length!==2||values.getAll('state').length!==1||values.getAll('code').length!==1||!rawValid(values.get('state'))||!codeValid(values.get('code')))return null;
 return {state:values.get('state'),code:values.get('code')};
}
export function registerSlackOAuthRoutes(app,agent,auth,jsonParser,env=process.env,{exchange=exchangeSlackGrant}={}){
 const store=agent.oauthInstallStore??createSlackOAuthStore(agent.pool),{scope,gate,readGate,mutation,fail}=workflowRequestGuards(agent,jsonParser,env);let active=false,callbackWindow=0,callbackCount=0;
 const cfgNow=()=>oauthConfiguration(env),disabled=(req,res,next)=>cfgNow()?next():privateHeaders(res).status(404).end();
 const unchanged=(cfg,selected)=>scope()===selected&&cfgNow()?.fingerprint===cfg.fingerprint;
 const rawOwner=req=>{const s=readSessionCookie(req);return !s.invalid&&rawValid(s.value)?s.value:null;};
 const bodyOk=(body,action)=>body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===1&&body.action===action;
 app.get('/slack/oauth/status',disabled,readGate,auth,gate,async(req,res)=>{
  const cfg=cfgNow(),raw=rawOwner(req),browser=readBrowser(req);if(!cfg||!raw||browser===false)return fail(res,403);
  try{const status=await store.status(req.workflowScope,cfg,raw,browser);return unchanged(cfg,req.workflowScope)?res.json({status}):fail(res,503);}catch{return fail(res,503);}
 });
 app.post('/slack/oauth/begin',disabled,mutation,auth,gate,async(req,res)=>{
  const cfg=cfgNow(),raw=rawOwner(req);if(!cfg||!raw||readBrowser(req)===false)return fail(res,403);if(!bodyOk(req.body,'begin'))return fail(res,400);if(active)return fail(res,429);
  active=true;try{const result=await store.begin(req.workflowScope,cfg,raw);if(!result||!unchanged(cfg,req.workflowScope))return fail(res,409);
   setBrowser(res,result.browser);return res.json({status:'authorization_required',authorizeUrl:authorizeUrl(cfg,result.state)});
  }catch{return fail(res,503);}finally{active=false;}
 });
 // Cross-site callback may only stage an encrypted temporary code; it cannot
 // exchange tokens, grant access, sign in or modify runtime data. No query echo.
 app.get(CALLBACK,disabled,async(req,res)=>{
  privateHeaders(res);res.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const cfg=cfgNow(),selected=scope(),parsed=parseOAuthCallback(req.originalUrl),browser=readBrowser(req);
  if(!cfg||!selected||!parsed||!rawValid(browser)||active)return res.redirect(303,'/slack/oauth/return');
  // A fixed global process budget, never unbounded caller/IP keyed state.
  const now=performance.now();if(now-callbackWindow>=60000){callbackWindow=now;callbackCount=0;}
  if(callbackCount>=12)return res.redirect(303,'/slack/oauth/return');callbackCount++;
  active=true;try{if(unchanged(cfg,selected))await store.stage(selected,cfg,parsed.state,browser,parsed.code);}catch{}finally{active=false;}
  return res.redirect(303,'/slack/oauth/return');
 });
 // Clean same-origin page first: a fresh user click on this page sends
 // the existing Strict owner cookie, unlike a cross-site redirect chain.
 app.get('/slack/oauth/return',disabled,(_req,res)=>{
  privateHeaders(res);res.set('Content-Security-Policy',"default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  return res.type('html').send('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Slack installation review</title><link rel="stylesheet" href="/dashboard-assets/dashboard.css"></head><body><main id="main"><section class="panel"><h1>Return to installation review</h1><p>No workspace has been activated. Open the existing owner console to check whether an authorization was staged and explicitly finalize if appropriate.</p><a href="/dashboard#slack-installation">Open owner console</a></section></main></body></html>');
 });
 app.post('/slack/oauth/finalize',disabled,mutation,auth,gate,async(req,res)=>{
  const cfg=cfgNow(),raw=rawOwner(req),browser=readBrowser(req),selected=req.workflowScope;
  if(!cfg||!raw||!rawValid(browser))return fail(res,403);if(!bodyOk(req.body,'finalize'))return fail(res,400);if(active)return fail(res,429);
  active=true;let reference=null;
  try{
   if(!unchanged(cfg,selected))return fail(res,503);
   const claimed=await store.claim(selected,cfg,raw,browser);if(!claimed)return fail(res,409);reference=claimed.reference;setBrowser(res,'');
   if(!unchanged(cfg,selected))throw Error('Installation unavailable');
   const token=await exchange(cfg,claimed.code);
   if(!unchanged(cfg,selected)||!await store.complete(selected,cfg,raw,reference,token))throw Error('Installation exchange uncertain');
   return res.json({status:'quarantined'});
  }catch{if(reference)try{await store.quarantineUncertain(selected,cfg,reference);}catch{}return fail(res,503);}finally{active=false;}
 });
 return ()=>cfgNow()!==null&&activeWorkspaceNamespace(agent,env)!==null;
}
