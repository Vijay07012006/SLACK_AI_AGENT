import {randomBytes,createHash} from 'node:crypto';
import {generateRegistrationOptions,verifyRegistrationResponse,generateAuthenticationOptions,verifyAuthenticationResponse} from '@simplewebauthn/server';
import {decodeAttestationObject} from '@simplewebauthn/server/helpers';
import {dashboardCredentials,verifiedDashboardRole,hasDuplicateHeader} from './safety.service.js';
import {dashboardOrigin,exactOrigin,readSessionCookie,privateHeaders,authAmbiguous,writeCookie} from './dashboard-http-auth.js';
import {sessionHash,version,rawValid,issueDashboardSessionInTransaction} from './dashboard-sessions.js';

const COOKIE='__Host-slack-agent-passkey-ceremony',MAX_KEYS=5,MAX_CHALLENGES=24,TTL=120;
const kinds=new Set(['register','login','revoke']);
export function validCounterTransition(previous,next){return Number.isSafeInteger(previous)&&Number.isSafeInteger(next)&&previous>=0&&next>=0&&previous<=4294967295&&next<=4294967295&&((previous===0&&next===0)||next>previous);}
const b64=(value,max=4096)=>typeof value==='string'&&value.length>0&&value.length<=max&&/^[A-Za-z0-9_-]+$/.test(value)&&Buffer.from(value,'base64url').toString('base64url')===value;
const hash=value=>createHash('sha256').update('slack-agent:passkey-ceremony:v1\0').update(value).digest('hex');
const query=(client,text,values=[])=>client.query({text,values,query_timeout:5000});
export function passkeyConfiguration(env=process.env){
 const origin=dashboardOrigin(env);const owner=dashboardCredentials(env).owner;if(!origin||!owner)return null;
 const host=new URL(origin).hostname;
 // WebAuthn RP IDs are DNS names (localhost for isolated development). Do
 // not derive a parent domain or use forwarding/Host headers.
 if(host!=='localhost'&&!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(host))return null;
 return {origin,rpID:host,credentialVersion:version('owner',owner)};
}
export async function initDashboardPasskeys(client){
 await client.query(`CREATE TABLE IF NOT EXISTS dashboard_passkey_identity (
   owner BOOLEAN PRIMARY KEY CHECK(owner), credential_version CHAR(64) NOT NULL CHECK(credential_version ~ '^[a-f0-9]{64}$'),
   user_handle BYTEA NOT NULL CHECK(octet_length(user_handle)=32),
   origin TEXT NOT NULL CHECK(length(origin) BETWEEN 1 AND 2048)
 )`);
 await client.query(`CREATE TABLE IF NOT EXISTS dashboard_passkeys (
   credential_id TEXT PRIMARY KEY CHECK(length(credential_id) BETWEEN 1 AND 2048 AND credential_id ~ '^[A-Za-z0-9_-]+$'),
   public_key BYTEA NOT NULL CHECK(octet_length(public_key) BETWEEN 1 AND 4096),
   credential_version CHAR(64) NOT NULL CHECK(credential_version ~ '^[a-f0-9]{64}$'),
   user_handle BYTEA NOT NULL CHECK(octet_length(user_handle)=32),
   counter BIGINT NOT NULL CHECK(counter BETWEEN 0 AND 4294967295),
   created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),last_used_at TIMESTAMPTZ
 )`);
 await client.query(`CREATE TABLE IF NOT EXISTS dashboard_passkey_sessions (
   session_hash CHAR(64) PRIMARY KEY REFERENCES dashboard_sessions(session_hash) ON DELETE CASCADE,
   credential_id TEXT NOT NULL REFERENCES dashboard_passkeys(credential_id) ON DELETE RESTRICT
 )`);
 await client.query(`CREATE TABLE IF NOT EXISTS dashboard_passkey_challenges (
   ceremony_hash CHAR(64) PRIMARY KEY CHECK(ceremony_hash ~ '^[a-f0-9]{64}$'),
   kind TEXT NOT NULL CHECK(kind IN ('register','login')),
   credential_version CHAR(64) NOT NULL CHECK(credential_version ~ '^[a-f0-9]{64}$'),
   session_hash CHAR(64) CHECK(session_hash ~ '^[a-f0-9]{64}$'),
   user_handle BYTEA CHECK(octet_length(user_handle)=32),
   origin TEXT NOT NULL CHECK(length(origin) BETWEEN 1 AND 2048),
   challenge TEXT NOT NULL CHECK(length(challenge) BETWEEN 32 AND 128 AND challenge ~ '^[A-Za-z0-9_-]+$'),
   expires_at TIMESTAMPTZ NOT NULL, CHECK(kind<>'register' OR (session_hash IS NOT NULL AND user_handle IS NOT NULL))
 )`);
 await client.query(`CREATE TABLE IF NOT EXISTS dashboard_passkey_budget (
   kind TEXT PRIMARY KEY CHECK(kind IN ('register','login','revoke')),started_at TIMESTAMPTZ NOT NULL,
   attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 12)
 )`);
}
function boundSession(raw){return raw===null?null:sessionHash(raw);}
function validSessionRaw(raw){return raw===null||rawValid(raw);}
async function ownerSession(client,raw,cfg){
 if(!rawValid(raw))return false;
 const r=await query(client,`SELECT 1 FROM dashboard_sessions WHERE session_hash=$1 AND role='owner' AND credential_version=$2
  AND created_at>clock_timestamp()-INTERVAL '7 days' AND last_seen_at>clock_timestamp()-INTERVAL '12 hours' FOR UPDATE`,[sessionHash(raw),cfg.credentialVersion]);
 return r.rowCount===1;
}
async function removePasskeys(client){
 // Only explicitly linked passkey sessions, not token-created sessions.
 const removed=await query(client,`DELETE FROM dashboard_sessions WHERE session_hash IN (SELECT session_hash FROM dashboard_passkey_sessions) RETURNING session_hash`);
 await query(client,'DELETE FROM dashboard_passkeys');
 await query(client,'DELETE FROM dashboard_passkey_challenges');
 await query(client,'DELETE FROM dashboard_passkey_identity');
 return removed.rows.map(row=>row.session_hash);
}
function clientData(response,cfg,challenge,type){
 // Extra strict same-origin check; signature/challenge/RP/UV cryptography is
 // verified by SimpleWebAuthn, not this JSON validation.
 const raw=response?.response?.clientDataJSON;if(!b64(raw,8192))return false;
 try{const d=JSON.parse(Buffer.from(raw,'base64url').toString('utf8'));return d?.type===type&&d.challenge===challenge&&d.origin===cfg.origin&&d.crossOrigin===false&&d.topOrigin===undefined;}catch{return false;}
}
export function createDashboardPasskeyStore(pool){
 async function transaction(work){
  const client=await pool.connect();let committed=false;
  try{
   await query(client,'BEGIN');await query(client,"SET LOCAL statement_timeout='5s'");await query(client,"SET LOCAL lock_timeout='2s'");
   await query(client,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-owner-passkeys-v1'))");
   const result=await work(client);await query(client,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await query(client,'ROLLBACK');}catch{}client.release(committed?undefined:true);}
 }
 async function issueChallenge(client,kind,cfg,session,handle,challenge){
  await query(client,'DELETE FROM dashboard_passkey_challenges WHERE expires_at<=clock_timestamp() OR credential_version<>$1',[cfg.credentialVersion]);
  const count=Number((await query(client,'SELECT COUNT(*) AS count FROM dashboard_passkey_challenges')).rows[0]?.count);
  if(!Number.isInteger(count)||count>=MAX_CHALLENGES)return null;
  const raw=randomBytes(32).toString('base64url');
  await query(client,`INSERT INTO dashboard_passkey_challenges(ceremony_hash,kind,credential_version,session_hash,user_handle,origin,challenge,expires_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,clock_timestamp()+INTERVAL '${TTL} seconds')`,[hash(raw),kind,cfg.credentialVersion,boundSession(session),handle,cfg.origin,challenge]);
  return raw;
 }
 return {
  async reserve(kind){
   if(!kinds.has(kind))return false;
   const r=await query(pool,`INSERT INTO dashboard_passkey_budget(kind,started_at,attempts) VALUES($1,statement_timestamp(),1)
    ON CONFLICT(kind) DO UPDATE SET started_at=CASE WHEN dashboard_passkey_budget.started_at<=statement_timestamp()-INTERVAL '1 minute' THEN statement_timestamp() ELSE dashboard_passkey_budget.started_at END,
      attempts=CASE WHEN dashboard_passkey_budget.started_at<=statement_timestamp()-INTERVAL '1 minute' THEN 1 ELSE dashboard_passkey_budget.attempts+1 END
    WHERE dashboard_passkey_budget.started_at<=statement_timestamp()-INTERVAL '1 minute' OR dashboard_passkey_budget.attempts<12 RETURNING attempts`,[kind]);
   return r.rowCount===1;
  },
  async count(cfg){
   const r=await query(pool,'SELECT COUNT(*) AS count FROM dashboard_passkeys c JOIN dashboard_passkey_identity i ON i.owner=TRUE AND i.credential_version=c.credential_version WHERE c.credential_version=$1 AND i.origin=$2',[cfg.credentialVersion,cfg.origin]);
   const count=Number(r.rows[0]?.count);if(!Number.isInteger(count)||count<0||count>MAX_KEYS)throw Error('Unavailable');return count;
  },
  async registrationOptions(cfg,session){
   return transaction(async client=>{
    if(!await ownerSession(client,session,cfg))return null;
    let identity=(await query(client,'SELECT credential_version,user_handle,origin FROM dashboard_passkey_identity WHERE owner=TRUE')).rows[0];
    if(identity&&(identity.credential_version!==cfg.credentialVersion||identity.origin!==cfg.origin)){await removePasskeys(client);identity=null;}
    if(!identity){identity={user_handle:randomBytes(32)};await query(client,'INSERT INTO dashboard_passkey_identity(owner,credential_version,user_handle,origin) VALUES(TRUE,$1,$2,$3)',[cfg.credentialVersion,identity.user_handle,cfg.origin]);}
    const creds=(await query(client,'SELECT credential_id FROM dashboard_passkeys WHERE credential_version=$1 ORDER BY created_at LIMIT 5',[cfg.credentialVersion])).rows;
    if(creds.length>=MAX_KEYS)return null;
    const options=await generateRegistrationOptions({rpName:'Slack AI Agent',rpID:cfg.rpID,userID:new Uint8Array(identity.user_handle),userName:'owner',userDisplayName:'Workspace owner',timeout:90000,attestationType:'none',excludeCredentials:creds.map(c=>({id:c.credential_id})),authenticatorSelection:{residentKey:'required',userVerification:'required'},supportedAlgorithmIDs:[-7,-257]});
    const raw=await issueChallenge(client,'register',cfg,session,identity.user_handle,options.challenge);
    return raw?{raw,options}:null;
   });
  },
  async authenticationOptions(cfg,session){
   if(!validSessionRaw(session))return null;
   return transaction(async client=>{
    const options=await generateAuthenticationOptions({rpID:cfg.rpID,timeout:90000,userVerification:'required'});
    // Always generate the same discoverable-credential options, including for
    // an empty store. No credential ID enumeration.
    const raw=await issueChallenge(client,'login',cfg,session,null,options.challenge);
    return raw?{raw,options}:null;
   });
  },
  async consume(kind,cfg,session,raw){
   if(!['register','login'].includes(kind)||!rawValid(raw)||!validSessionRaw(session))return null;
   // Commit consumption before verification even if the subsequent cryptographic
   // proof fails. No replay and no stored raw cookie.
   const r=await query(pool,`DELETE FROM dashboard_passkey_challenges WHERE ceremony_hash=$1 AND kind=$2 AND credential_version=$3
    AND session_hash IS NOT DISTINCT FROM $4::char(64) AND origin=$5 AND expires_at>clock_timestamp() RETURNING challenge,user_handle`,
    [hash(raw),kind,cfg.credentialVersion,boundSession(session),cfg.origin]);
   return r.rows[0]??null;
  },
  async register(cfg,session,ceremony,response){
   if(!ceremony||!clientData(response,cfg,ceremony.challenge,'webauthn.create')||!b64(response?.id,2048)||response.rawId!==response.id||!b64(response?.response?.attestationObject,24576))return false;
   // Request and accept only anonymous none attestation; never enter metadata
   // or certificate-attestation paths. CBOR parsing uses the same library.
   if(decodeAttestationObject(new Uint8Array(Buffer.from(response.response.attestationObject,'base64url'))).get('fmt')!=='none')return false;
   const verified=await verifyRegistrationResponse({response,expectedChallenge:ceremony.challenge,expectedOrigin:cfg.origin,expectedRPID:cfg.rpID,requireUserVerification:true,requireUserPresence:true,supportedAlgorithmIDs:[-7,-257]});
   const credential=verified.registrationInfo?.credential;
   if(!verified.verified||verified.registrationInfo?.userVerified!==true||verified.registrationInfo?.fmt!=='none'||!credential||!b64(credential.id,2048)||!Number.isSafeInteger(credential.counter)||credential.counter<0||credential.counter>4294967295||!(credential.publicKey instanceof Uint8Array)||credential.publicKey.length<1||credential.publicKey.length>4096)return false;
   return transaction(async client=>{
    if(!await ownerSession(client,session,cfg))return false;
    const identity=(await query(client,'SELECT credential_version,user_handle,origin FROM dashboard_passkey_identity WHERE owner=TRUE')).rows[0];
    if(!identity||identity.credential_version!==cfg.credentialVersion||identity.origin!==cfg.origin||!Buffer.from(identity.user_handle).equals(Buffer.from(ceremony.user_handle)))return false;
    const count=Number((await query(client,'SELECT COUNT(*) AS count FROM dashboard_passkeys')).rows[0]?.count);
    if(!Number.isInteger(count)||count>=MAX_KEYS)return false;
    const r=await query(client,`INSERT INTO dashboard_passkeys(credential_id,public_key,credential_version,user_handle,counter)
     VALUES($1,$2,$3,$4,$5) ON CONFLICT(credential_id) DO NOTHING RETURNING credential_id`,[credential.id,Buffer.from(credential.publicKey),cfg.credentialVersion,ceremony.user_handle,credential.counter]);
    return r.rowCount===1;
   });
  },
  async authenticate(cfg,session,ceremony,response,ownerToken){
   if(!ceremony||!clientData(response,cfg,ceremony.challenge,'webauthn.get')||!b64(response?.id,2048)||response.rawId!==response.id||!b64(response?.response?.userHandle,128)||version('owner',ownerToken)!==cfg.credentialVersion)return null;
   return transaction(async client=>{
    const credential=(await query(client,`SELECT c.credential_id,c.public_key,c.counter,c.user_handle
     FROM dashboard_passkeys c JOIN dashboard_passkey_identity i ON i.owner=TRUE AND i.credential_version=c.credential_version AND i.user_handle=c.user_handle
     WHERE c.credential_id=$1 AND c.credential_version=$2 AND i.origin=$3 FOR UPDATE OF c`,[response.id,cfg.credentialVersion,cfg.origin])).rows[0];
    if(!credential||Buffer.from(credential.user_handle).toString('base64url')!==response.response.userHandle)return null;
    const counter=Number(credential.counter);if(!Number.isSafeInteger(counter)||counter<0||counter>4294967295)return null;
    const verified=await verifyAuthenticationResponse({response,expectedChallenge:ceremony.challenge,expectedOrigin:cfg.origin,expectedRPID:cfg.rpID,credential:{id:credential.credential_id,publicKey:new Uint8Array(credential.public_key),counter},requireUserVerification:true});
    const next=verified.authenticationInfo?.newCounter;
    if(!verified.verified||verified.authenticationInfo?.userVerified!==true||!validCounterTransition(counter,next))return null;
    await query(client,'UPDATE dashboard_passkeys SET counter=$2,last_used_at=clock_timestamp() WHERE credential_id=$1',[credential.credential_id,next]);
    await query(client,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-dashboard-sessions-v1:owner'))");
    if(session)await query(client,'DELETE FROM dashboard_sessions WHERE session_hash=$1',[sessionHash(session)]);
    const raw=await issueDashboardSessionInTransaction(client,'owner',ownerToken);
    await query(client,'INSERT INTO dashboard_passkey_sessions(session_hash,credential_id) VALUES($1,$2)',[sessionHash(raw),credential.credential_id]);
    return raw;
   });
  },
  async revokeAll(cfg,session){
   return transaction(async client=>{
    if(!await ownerSession(client,session,cfg))return null;
    const removed=await removePasskeys(client);return {currentRevoked:removed.includes(sessionHash(session))};
   });
  }
 };
}
function ceremonyCookie(req){
 const raw=req.get('cookie');if(raw===undefined)return null;if(hasDuplicateHeader(req,'cookie')||typeof raw!=='string'||raw.length>8192)return false;
 let value=null;for(const part of raw.split(';')){const [name,...rest]=part.trim().split('=');if(name.trim()!==COOKIE)continue;if(name!==COOKIE||value!==null||rest.length!==1||!rawValid(rest[0]))return false;value=rest[0];}return value;
}
function setCeremony(res,value){res.append('Set-Cookie',COOKIE+'='+value+'; Path=/; Max-Age='+(value?TTL:0)+'; HttpOnly; Secure; SameSite=Strict');}
function exactKeys(value,keys){return value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));}
export function registerDashboardPasskeyRoutes(app,agent,auth,jsonParser,env=process.env){
 const store=agent.dashboardPasskeyStore??createDashboardPasskeyStore(agent.pool);
 const available=()=>agent.ready===true&&agent.stopping!==true&&agent.readOnly===false&&passkeyConfiguration(env)!==null;
 const fail=(res,status=401)=>res.status(status).json({status:'unavailable'});
 const gate=(req,res,next)=>{
  privateHeaders(res);if(!available())return fail(res,503);
  if(!exactOrigin(req,env)||req.get('x-agent-passkey')!=='ceremony'||hasDuplicateHeader(req,'x-agent-passkey')||!req.is('application/json'))return fail(res,403);
  const session=readSessionCookie(req);if(session.invalid||authAmbiguous(req,session)||ceremonyCookie(req)===false)return fail(res,403);
  req.passkeySession=session.value;req.passkeyConfig=passkeyConfiguration(env);
  return jsonParser(req,res,err=>err?fail(res,400):next());
 };
 const owner=(req,res,next)=>req.dashboardRole==='owner'&&req.dashboardSession===true&&rawValid(req.passkeySession)?next():fail(res,403);
 const tokenProof=(req)=>exactKeys(req.body,['token'])&&typeof req.body.token==='string'&&req.body.token.length<=4096&&verifiedDashboardRole({role:'owner',candidate:req.body.token},env)==='owner';
 app.get('/passkeys/status',auth,async(req,res)=>{
  privateHeaders(res);if(req.dashboardSession!==true||req.dashboardRole!=='owner')return fail(res,403);if(!available())return fail(res,503);
  try{return res.json({count:await store.count(passkeyConfiguration(env)),limit:MAX_KEYS});}catch{return fail(res,503);}
 });
 app.post('/passkeys/register/options',gate,auth,owner,async(req,res)=>{
  try{if(!await store.reserve('register'))return fail(res,429);if(!tokenProof(req))return fail(res);
   const result=await store.registrationOptions(req.passkeyConfig,req.passkeySession);if(!result)return fail(res);
   setCeremony(res,result.raw);return res.json(result.options);
  }catch{return fail(res,503);}
 });
 app.post('/passkeys/register/verify',gate,auth,owner,async(req,res)=>{
  const raw=ceremonyCookie(req);setCeremony(res,'');
  try{if(!await store.reserve('register'))return fail(res,429);
   const ceremony=await store.consume('register',req.passkeyConfig,req.passkeySession,raw);
   if(!ceremony||!exactKeys(req.body,['response'])||!await store.register(req.passkeyConfig,req.passkeySession,ceremony,req.body.response))return fail(res);
   return res.json({status:'registered'});
  }catch{return fail(res);}
 });
 app.post('/passkeys/login/options',gate,async(req,res)=>{
  try{if(!await store.reserve('login'))return fail(res,429);if(!exactKeys(req.body,[]))return fail(res,400);
   const result=await store.authenticationOptions(req.passkeyConfig,req.passkeySession);if(!result)return fail(res);
   setCeremony(res,result.raw);return res.json(result.options);
  }catch{return fail(res,503);}
 });
 app.post('/passkeys/login/verify',gate,async(req,res)=>{
  const raw=ceremonyCookie(req);setCeremony(res,'');
  try{if(!await store.reserve('login'))return fail(res,429);
   const ceremony=await store.consume('login',req.passkeyConfig,req.passkeySession,raw);
   if(!ceremony||!exactKeys(req.body,['response']))return fail(res);
   const session=await store.authenticate(req.passkeyConfig,req.passkeySession,ceremony,req.body.response,dashboardCredentials(env).owner);
   if(!rawValid(session))return fail(res);writeCookie(res,session);return res.json({status:'signed_in'});
  }catch{return fail(res);}
 });
 app.post('/passkeys/revoke',gate,auth,owner,async(req,res)=>{
  try{if(!await store.reserve('revoke'))return fail(res,429);if(!tokenProof(req))return fail(res);
   const result=await store.revokeAll(req.passkeyConfig,req.passkeySession);if(!result)return fail(res);
   setCeremony(res,'');if(result.currentRevoked)writeCookie(res,'');return res.json({status:'revoked',currentRevoked:result.currentRevoked===true});
  }catch{return fail(res,503);}
 });
 return available;
}
