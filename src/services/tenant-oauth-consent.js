// Dormant tenant-owned consent flow. No HTTP endpoint, OAuth exchange,
// credential persistence, production role or installation activation.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {verifiedSlackBootstrapIdentity} from './slack-tenant-identity.js';
import {validateSlackGrant,OAUTH_SCOPE} from './slack-oauth-readiness.js';
const table='agent_tenant.installation_consent_attempts';
const id=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const slackId=(x,p)=>typeof x==='string'&&x.length>=2&&x.length<=80&&new RegExp('^'+p+'[A-Z0-9]+$').test(x);
const keyId=x=>typeof x==='string'&&/^[a-z0-9-]{1,32}$/.test(x);
const raw=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
const digest=(purpose,x)=>createHash('sha256').update('slack-agent:tenant-installation:'+purpose+':v1\0').update(x).digest('hex');
const random=()=>randomBytes(32).toString('base64url');
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const exact=(x,keys)=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const proofs=new WeakMap(),claims=new WeakMap();
// The trusted adapter supplies independently fetched original-app team,
// owner and private-channel facts. No caller-selected workspace or app.
export function createTenantInstallationProof(facts,owner,env,config){
 const identity=verifiedSlackBootstrapIdentity(facts,owner,env);
 if(!identity||!exact(config,['appId','keyId'])||!slackId(config.appId,'A')||!slackId(env?.SLACK_APP_ID,'A')||
  config.appId===env.SLACK_APP_ID||!keyId(config.keyId)||!slackId(facts?.auth?.team_id,'T')||!slackId(owner,'U'))return null;
 const proof=Object.freeze({});
 proofs.set(proof,Object.freeze({workspaceId:identity.workspaceId,principalId:identity.principalId,teamId:facts.auth.team_id,ownerSlackId:owner,appId:config.appId,keyId:config.keyId,issuedAt:performance.now()}));return proof;
}
export function consumeTenantInstallationProof(proof){
 if(!proof||typeof proof!=='object')return null;
 const value=proofs.get(proof);proofs.delete(proof);return value&&performance.now()-value.issuedAt<=60000?value:null;
}
export function consumeTenantInstallationClaim(claim){
 if(!claim||typeof claim!=='object')return null;
 const value=claims.get(claim);claims.delete(claim);return value&&performance.now()-value.issuedAt<=60000?value:null;
}
// Internal validation only; caller must be the trusted confidential OAuth
// adapter, fetching auth.test with the newly issued bot token. A browser
// payload or old quarantined grant is not acceptable proof.
export function verifiedTenantGrantFacts(data,auth,claim){
 if(!claim||!slackId(claim.appId,'A')||!slackId(claim.teamId,'T')||!slackId(claim.ownerSlackId,'U'))return false;
 if(!validateSlackGrant(data,{appId:claim.appId,teamId:claim.teamId})||data.authed_user?.id!==claim.ownerSlackId)return false;
 return auth?.ok===true&&auth.team_id===claim.teamId&&auth.user_id===data.bot_user_id&&slackId(auth.bot_id,'B')&&
  (auth.enterprise_id===undefined||auth.enterprise_id===null||auth.enterprise_id==='')&&auth.is_enterprise_install!==true&&auth.is_enterprise_install!=='true';
}
const active=`workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND EXISTS(SELECT 1 FROM agent_tenant.workspaces w WHERE w.id=installation_consent_attempts.workspace_id AND w.state='active')
 AND EXISTS(SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id=installation_consent_attempts.workspace_id
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active' AND m.role='owner')`;
const boundOwner=`(${active}) AND owner_id::text=current_setting('slack_agent.tenant_principal',true)
 AND EXISTS(SELECT 1 FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=installation_consent_attempts.workspace_id AND m.principal_id=installation_consent_attempts.owner_id
 AND m.auth_generation=installation_consent_attempts.owner_generation AND w.auth_generation=installation_consent_attempts.workspace_generation)`;
export async function initTenantOAuthConsent(c){
 await c.query(`CREATE TABLE IF NOT EXISTS ${table} (
  workspace_id UUID NOT NULL,installation_id UUID NOT NULL,slot SMALLINT NOT NULL CHECK(slot BETWEEN 1 AND 8),
  owner_id UUID NOT NULL,owner_generation UUID NOT NULL,workspace_generation UUID NOT NULL,
  team_id TEXT NOT NULL CHECK(team_id ~ '^T[A-Z0-9]{1,79}$'),app_id TEXT NOT NULL CHECK(app_id ~ '^A[A-Z0-9]{1,79}$'),
  key_id TEXT NOT NULL CHECK(key_id ~ '^[a-z0-9-]{1,32}$'),bot_scope TEXT NOT NULL CHECK(bot_scope='team:read'),
  state_hash CHAR(64) NOT NULL UNIQUE CHECK(state_hash ~ '^[a-f0-9]{64}$'),binder_hash CHAR(64) NOT NULL UNIQUE CHECK(binder_hash ~ '^[a-f0-9]{64}$'),
  stage TEXT NOT NULL CHECK(stage IN('pending','claimed','complete','uncertain')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),expires_at TIMESTAMPTZ NOT NULL,claimed_at TIMESTAMPTZ,
  PRIMARY KEY(workspace_id,installation_id),UNIQUE(workspace_id,slot),
  FOREIGN KEY(workspace_id,owner_id) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT,
  CHECK(expires_at>created_at AND expires_at<=created_at+INTERVAL '8 minutes'),
  CHECK((stage='pending')=(claimed_at IS NULL)),CHECK(claimed_at IS NULL OR (claimed_at>=created_at AND claimed_at<expires_at))
 )`);
 await c.query('REVOKE ALL ON '+table+' FROM PUBLIC');await c.query('ALTER TABLE '+table+' ENABLE ROW LEVEL SECURITY');await c.query('ALTER TABLE '+table+' FORCE ROW LEVEL SECURITY');
 await c.query(`CREATE OR REPLACE FUNCTION agent_tenant.guard_installation_consent() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$ BEGIN
  IF NEW.workspace_id<>OLD.workspace_id OR NEW.installation_id<>OLD.installation_id OR NEW.slot<>OLD.slot OR NEW.owner_id<>OLD.owner_id
   OR NEW.owner_generation<>OLD.owner_generation OR NEW.workspace_generation<>OLD.workspace_generation OR NEW.team_id<>OLD.team_id OR NEW.app_id<>OLD.app_id
   OR NEW.key_id<>OLD.key_id OR NEW.bot_scope<>OLD.bot_scope OR NEW.state_hash<>OLD.state_hash OR NEW.binder_hash<>OLD.binder_hash
   OR NEW.created_at<>OLD.created_at OR NEW.expires_at<>OLD.expires_at THEN RAISE EXCEPTION 'immutable consent binding'; END IF;
  IF OLD.stage='pending' AND NEW.stage='claimed' THEN
   IF NEW.claimed_at IS NULL OR NEW.claimed_at>clock_timestamp() OR OLD.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'consent expired'; END IF;
  ELSIF OLD.stage='claimed' AND NEW.stage='complete' THEN
   IF NEW.claimed_at IS DISTINCT FROM OLD.claimed_at OR OLD.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'invalid consent transition'; END IF;
   IF NOT EXISTS(SELECT 1 FROM agent_tenant.installation_credentials v WHERE v.workspace_id=NEW.workspace_id AND v.installation_id=NEW.installation_id
    AND v.owner_id=NEW.owner_id AND v.owner_generation=NEW.owner_generation AND v.workspace_generation=NEW.workspace_generation
    AND v.team_id=NEW.team_id AND v.app_id=NEW.app_id AND v.key_id=NEW.key_id AND v.bot_scope=NEW.bot_scope) THEN RAISE EXCEPTION 'invalid consent transition'; END IF;
  ELSIF OLD.stage='claimed' AND NEW.stage='uncertain' THEN
   IF NEW.claimed_at IS DISTINCT FROM OLD.claimed_at THEN RAISE EXCEPTION 'immutable claim time'; END IF;
  ELSE RAISE EXCEPTION 'invalid consent transition'; END IF;
  RETURN NEW; END $$`);
 await c.query('REVOKE ALL ON FUNCTION agent_tenant.guard_installation_consent() FROM PUBLIC');
 await c.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid='${table}'::regclass AND tgname='tenant_installation_consent_v1' AND NOT tgisinternal) THEN
  CREATE TRIGGER tenant_installation_consent_v1 BEFORE UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION agent_tenant.guard_installation_consent(); END IF; END $$`);
 for(const [suffix,definition] of [
  ['read','FOR SELECT USING(true)'],['read_fence',`AS RESTRICTIVE FOR SELECT USING(${active})`],
  ['insert','FOR INSERT WITH CHECK(true)'],['insert_fence',`AS RESTRICTIVE FOR INSERT WITH CHECK((${boundOwner}) AND stage='pending' AND claimed_at IS NULL AND expires_at>clock_timestamp())`],
  ['update','FOR UPDATE USING(true) WITH CHECK(true)'],['update_fence',`AS RESTRICTIVE FOR UPDATE USING(${boundOwner}) WITH CHECK(${boundOwner})`],
  ['no_delete','AS RESTRICTIVE FOR DELETE USING(false)']
 ])await c.query(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='installation_consent_attempts' AND policyname='tenant_install_consent_${suffix}') THEN
 CREATE POLICY tenant_install_consent_${suffix} ON ${table} ${definition}; END IF; END $$`);
}
export async function assertTenantConsentRuntime(c){
 const r=await q(c,`SELECT (
 current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
 AND NOT EXISTS(SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
 AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN('agent_tenant','public') AND n.nspowner=r.oid)
 AND has_schema_privilege(current_user,'agent_tenant','USAGE') AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE')
 AND NOT has_schema_privilege(current_user,'public','CREATE') AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN('public','agent_tenant') AND c.relkind IN('r','p','v','m','f')
 AND (n.nspname='public' OR c.relname NOT IN('workspaces','memberships','installation_consent_attempts'))
 AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='agent_tenant' AND c.relname IN('workspaces','memberships','installation_consent_attempts') AND c.relowner=r.oid)
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY['agent_tenant.workspaces','agent_tenant.memberships']) t(name) WHERE NOT row_security_active(t.name) OR NOT has_table_privilege(current_user,t.name,'SELECT')
 OR has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'INSERT,UPDATE,REFERENCES'))
 AND row_security_active('${table}') AND has_table_privilege(current_user,'${table}','SELECT') AND has_table_privilege(current_user,'${table}','INSERT') AND has_table_privilege(current_user,'${table}','UPDATE')
 AND NOT has_table_privilege(current_user,'${table}','DELETE,TRUNCATE,REFERENCES,TRIGGER') AND NOT has_any_column_privilege(current_user,'${table}','REFERENCES')
 ) AS safe FROM pg_roles r WHERE r.rolname=current_user`);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant installation consent runtime privilege check failed');
}
export function createTenantConsentStore(pool){
 async function tx(proof,work){
  const p=consumeTenantInstallationProof(proof);
  if(!p)return {status:'denied'};
  const c=await pool.connect();let committed=false;
  try{
   await q(c,'BEGIN ISOLATION LEVEL READ COMMITTED');await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await assertTenantConsentRuntime(c);await q(c,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[p.workspaceId,p.principalId]);
   await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-installation-v1:' || $1))",[p.workspaceId]);
   const owner=(await q(c,`SELECT m.auth_generation AS owner_generation,w.auth_generation AS workspace_generation FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
   WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.role='owner' AND m.state='active' AND w.state='active'`,[p.workspaceId,p.principalId])).rows[0];
   if(!owner)return {status:'denied'};
   const result=await work(c,p,owner);await q(c,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 return {
  begin:(proof,input)=>{
   if(!exact(input,['confirm','scope','appId','teamId'])||input.confirm!==true||input.scope!==OAUTH_SCOPE||!slackId(input.appId,'A')||!slackId(input.teamId,'T'))return Promise.resolve({status:'invalid'});
   return tx(proof,async(c,p,g)=>{
    // These fields are confirmation of the reviewed configuration, never
    // routing selectors; the independently verified proof controls scope.
    if(input.appId!==p.appId||input.teamId!==p.teamId)return {status:'denied'};
    // An uncertain/claimed/complete attempt blocks automatic replacement.
    // An expired never-claimed attempt can be superseded without deletion.
    const r=await q(c,`SELECT 1 FROM ${table} WHERE workspace_id=$1 AND app_id=$2 AND (stage<>'pending' OR expires_at>clock_timestamp())`,[p.workspaceId,p.appId]);
    if(r.rowCount)return {status:'review_required'};
    const installationId=randomUUID(),state=random(),binder=random();
    const inserted=await q(c,`WITH t AS (SELECT clock_timestamp() AS now)
     INSERT INTO ${table}(workspace_id,installation_id,slot,owner_id,owner_generation,workspace_generation,team_id,app_id,key_id,bot_scope,state_hash,binder_hash,stage,created_at,expires_at)
     SELECT $1,$2,s,$3,$4,$5,$6,$7,$8,'team:read',$9,$10,'pending',t.now,t.now+INTERVAL '7 minutes' FROM generate_series(1,8) s CROSS JOIN t
     WHERE NOT EXISTS(SELECT 1 FROM ${table} i WHERE i.workspace_id=$1 AND i.slot=s) ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING installation_id`,
     [p.workspaceId,installationId,p.principalId,g.owner_generation,g.workspace_generation,p.teamId,p.appId,p.keyId,digest('state',state),digest('binder',binder)]);
    return inserted.rowCount===1?{status:'authorization_required',installationId,state,binder}:{status:'capacity_or_conflict'};
   });
  },
  claim:(proof,input)=>{
   if(!exact(input,['installationId','state','binder','confirm'])||!id(input.installationId)||!raw(input.state)||!raw(input.binder)||input.confirm!==true)return Promise.resolve({status:'invalid'});
   return tx(proof,async(c,p,g)=>{
    const r=await q(c,`UPDATE ${table} SET stage='claimed',claimed_at=clock_timestamp()
     WHERE workspace_id=$1 AND installation_id=$2 AND owner_id=$3 AND owner_generation=$4 AND workspace_generation=$5
     AND team_id=$6 AND app_id=$7 AND key_id=$8 AND state_hash=$9 AND binder_hash=$10 AND stage='pending' AND expires_at>clock_timestamp()
     RETURNING installation_id`,[p.workspaceId,input.installationId,p.principalId,g.owner_generation,g.workspace_generation,p.teamId,p.appId,p.keyId,digest('state',input.state),digest('binder',input.binder)]);
    if(r.rowCount!==1)return {status:'denied'};
    const claim=Object.freeze({});claims.set(claim,Object.freeze({...p,installationId:input.installationId,ownerGeneration:g.owner_generation,workspaceGeneration:g.workspace_generation,issuedAt:performance.now()}));
    return {status:'claimed',claim};
   });
  }
 };
}
