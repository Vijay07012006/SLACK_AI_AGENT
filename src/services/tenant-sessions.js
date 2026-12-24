// Dormant browser identity foundation: no HTTP route, installation grant,
// credentials or login activation. Only verified SDK actors can issue codes.
import {createHash,randomBytes} from 'node:crypto';
import {rawValid} from './dashboard-sessions.js';
import {consumeVerifiedSessionIdentity} from './slack-tenant-identity.js';
const hash=(kind,raw)=>createHash('sha256').update('slack-agent:tenant:'+kind+':v1\0').update(raw).digest('hex');
const raw=()=>randomBytes(32).toString('base64url');
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const scope=`workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND principal_id::text=current_setting('slack_agent.tenant_principal',true)`;
const active=`(${scope}) AND EXISTS (SELECT 1 FROM agent_tenant.workspaces w WHERE w.id=workspace_id AND w.state='active')
 AND EXISTS (SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active')`;

export async function initTenantSessions(c){
 // Invalidate old challenges/sessions when membership role/state or workspace
 // state changes, including a later reactivation. UUID generations also
 // distinguish removal and reprovisioning, without trusting wall-clock order.
 for(const table of ['workspaces','memberships']){
  await c.query(`ALTER TABLE agent_tenant.${table} ADD COLUMN IF NOT EXISTS auth_generation UUID NOT NULL DEFAULT gen_random_uuid()`);
  const condition=table==='memberships'?'OLD.state IS DISTINCT FROM NEW.state OR OLD.role IS DISTINCT FROM NEW.role':'OLD.state IS DISTINCT FROM NEW.state';
  await c.query(`CREATE OR REPLACE FUNCTION agent_tenant.rotate_${table}_auth_generation() RETURNS trigger
   LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$ BEGIN
    IF ${condition} THEN NEW.auth_generation:=gen_random_uuid(); ELSE NEW.auth_generation:=OLD.auth_generation; END IF;
    RETURN NEW;
   END $$`);
  await c.query(`REVOKE ALL ON FUNCTION agent_tenant.rotate_${table}_auth_generation() FROM PUBLIC`);
  await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='agent_tenant.${table}'::regclass
   AND tgname='tenant_auth_generation_v1' AND NOT tgisinternal) THEN
   CREATE TRIGGER tenant_auth_generation_v1 BEFORE UPDATE ON agent_tenant.${table}
    FOR EACH ROW EXECUTE FUNCTION agent_tenant.rotate_${table}_auth_generation();
   END IF; END $$`);
 }
 for(const [name,extra] of [
  ['login_challenges', "binder_hash TEXT NOT NULL CHECK(binder_hash ~ '^[a-f0-9]{64}$'), used BOOLEAN NOT NULL DEFAULT false,"],
  ['browser_sessions','revoked BOOLEAN NOT NULL DEFAULT false,']
 ]){
  await c.query(`CREATE TABLE IF NOT EXISTS agent_tenant.${name} (
   workspace_id UUID NOT NULL,principal_id UUID NOT NULL,
   credential_hash TEXT UNIQUE NOT NULL CHECK(credential_hash ~ '^[a-f0-9]{64}$'),
   workspace_generation UUID NOT NULL,member_generation UUID NOT NULL,
   ${extra}
   expires_at TIMESTAMPTZ NOT NULL,
   PRIMARY KEY(workspace_id,principal_id),
   FOREIGN KEY(workspace_id,principal_id) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
  )`);
  await c.query('REVOKE ALL ON agent_tenant.'+name+' FROM PUBLIC');
  await c.query('ALTER TABLE agent_tenant.'+name+' ENABLE ROW LEVEL SECURITY');
  await c.query('ALTER TABLE agent_tenant.'+name+' FORCE ROW LEVEL SECURITY');
  // Lookup by an exact domain-separated credential hash OR a subject scope
  // explicitly established by the trusted adapter. No context exposes nothing.
  // Capability lookup alone is read-only; writes always need active subject.
  const lookup=name==='login_challenges'?'tenant_challenge_hash':'tenant_session_hash';
  const policies=[
   ['read','FOR SELECT USING(true)'],
   ['read_fence',`AS RESTRICTIVE FOR SELECT USING((${active}) OR credential_hash=current_setting('slack_agent.${lookup}',true))`],
   ['insert','FOR INSERT WITH CHECK(true)'],
   ['insert_fence',`AS RESTRICTIVE FOR INSERT WITH CHECK(${active})`],
   ['update','FOR UPDATE USING(true) WITH CHECK(true)'],
   ['update_fence',`AS RESTRICTIVE FOR UPDATE USING(${active}) WITH CHECK(${active})`],
   ['no_delete','AS RESTRICTIVE FOR DELETE USING(false)']
  ];
  for(const [suffix,definition] of policies)await c.query(`DO $$ BEGIN
   IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='${name}' AND policyname='tenant_auth_${suffix}') THEN
    CREATE POLICY tenant_auth_${suffix} ON agent_tenant.${name} ${definition};
   END IF; END $$`);
 }
}

export async function assertTenantSessionRuntime(c){
 const r=await q(c,`SELECT (
 current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
 AND NOT EXISTS (SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
 AND NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
 AND NOT EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('agent_tenant','public') AND n.nspowner=r.oid)
 AND has_schema_privilege(current_user,'agent_tenant','USAGE')
 AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE')
 AND NOT has_schema_privilege(current_user,'public','CREATE')
 AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname IN ('public','agent_tenant') AND c.relkind IN ('r','p','v','m','f')
  AND (n.nspname='public' OR c.relname NOT IN ('workspaces','memberships','login_challenges','browser_sessions'))
  AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE n.nspname='agent_tenant' AND c.relname IN ('workspaces','memberships','login_challenges','browser_sessions') AND c.relowner=r.oid)
 AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['agent_tenant.workspaces','agent_tenant.memberships']) t(name)
  WHERE NOT has_table_privilege(current_user,t.name,'SELECT') OR NOT row_security_active(t.name)
  OR has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'INSERT,UPDATE,REFERENCES'))
 AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['agent_tenant.login_challenges','agent_tenant.browser_sessions']) t(name)
  WHERE NOT row_security_active(t.name) OR NOT has_table_privilege(current_user,t.name,'SELECT')
  OR NOT has_table_privilege(current_user,t.name,'INSERT') OR NOT has_table_privilege(current_user,t.name,'UPDATE')
  OR has_table_privilege(current_user,t.name,'DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'REFERENCES'))
 ) AS safe FROM pg_roles r WHERE rolname=current_user`);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant session runtime privilege check failed');
}

async function context(c,w,p){
 await q(c,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[w,p]);
}
async function membership(c,w,p){
 const r=await q(c,`SELECT m.role,w.auth_generation AS workspace_generation,m.auth_generation AS member_generation
 FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.state='active' AND w.state='active'`,[w,p]);
 return r.rows.length===1&&['owner','admin','operator','viewer'].includes(r.rows[0].role)?r.rows[0]:null;
}
const sameGeneration=(a,b)=>b!==null&&a.workspace_generation===b.workspace_generation&&a.member_generation===b.member_generation;
const lock=(c,w,p)=>q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-session-v1:' || $1 || ':' || $2))",[w,p]);
const DENIED=()=>({status:'denied'});

export function createTenantSessionStore(pool){
 async function tx(readOnly,work){
  const c=await pool.connect();let committed=false;
  try{
   await q(c,readOnly?'BEGIN READ ONLY':'BEGIN');
   await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await assertTenantSessionRuntime(c);
   // Explicitly clear any prior scope from a pooled connection.
   await q(c,"SELECT set_config('slack_agent.tenant_workspace','',true),set_config('slack_agent.tenant_principal','',true),set_config('slack_agent.tenant_challenge_hash','',true),set_config('slack_agent.tenant_session_hash','',true)");
   const result=await work(c);await q(c,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 return {
  // The binder is a random browser nonce, not caller-selected identity.
  async issueChallenge(identity,binder,{ownerOnly=false}={}){
   if(!rawValid(binder)||!consumeVerifiedSessionIdentity(identity))return DENIED();
   return tx(false,async c=>{
    const {workspaceId:w,principalId:p}=identity;await context(c,w,p);await lock(c,w,p);
    const m=await membership(c,w,p);if(!m||(ownerOnly&&m.role!=='owner'))return DENIED();
    const code=raw();
    const r=await q(c,`INSERT INTO agent_tenant.login_challenges(workspace_id,principal_id,credential_hash,binder_hash,workspace_generation,member_generation,expires_at)
     VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+INTERVAL '5 minutes')
     ON CONFLICT(workspace_id,principal_id) DO UPDATE SET credential_hash=EXCLUDED.credential_hash,binder_hash=EXCLUDED.binder_hash,
     workspace_generation=EXCLUDED.workspace_generation,member_generation=EXCLUDED.member_generation,expires_at=EXCLUDED.expires_at,used=false
     RETURNING workspace_id`,[w,p,hash('challenge',code),hash('binder',binder),m.workspace_generation,m.member_generation]);
    return r.rowCount===1?{status:'issued',code}:DENIED();
   });
  },
  async exchange(code,binder,{expectedIdentity=null,ownerOnly=false}={}){
   if(!rawValid(code)||!rawValid(binder))return DENIED();
   return tx(false,async c=>{
    const credential=hash('challenge',code),browser=hash('binder',binder);
    await q(c,"SELECT set_config('slack_agent.tenant_challenge_hash',$1,true)",[credential]);
    const r=await q(c,`SELECT workspace_id,principal_id,workspace_generation,member_generation FROM agent_tenant.login_challenges
     WHERE credential_hash=$1 AND binder_hash=$2 AND NOT used AND expires_at>clock_timestamp()`,[credential,browser]);
    if(r.rows.length!==1)return DENIED();
    const found=r.rows[0],w=found.workspace_id,p=found.principal_id;
    if(expectedIdentity&&(expectedIdentity.workspaceId!==w||expectedIdentity.principalId!==p))return DENIED();
    await context(c,w,p);await lock(c,w,p);
    const m=await membership(c,w,p);if(!sameGeneration(found,m)||(ownerOnly&&m.role!=='owner'))return DENIED();
    const claim=await q(c,`UPDATE agent_tenant.login_challenges SET used=true WHERE workspace_id=$1 AND principal_id=$2
     AND credential_hash=$3 AND binder_hash=$4 AND NOT used AND expires_at>clock_timestamp()
     AND workspace_generation=$5 AND member_generation=$6 RETURNING workspace_id`,[w,p,credential,browser,found.workspace_generation,found.member_generation]);
    if(claim.rowCount!==1)return DENIED();
    const token=raw();
    await q(c,`INSERT INTO agent_tenant.browser_sessions(workspace_id,principal_id,credential_hash,workspace_generation,member_generation,expires_at)
     VALUES($1,$2,$3,$4,$5,clock_timestamp()+INTERVAL '12 hours')
     ON CONFLICT(workspace_id,principal_id) DO UPDATE SET credential_hash=EXCLUDED.credential_hash,
     workspace_generation=EXCLUDED.workspace_generation,member_generation=EXCLUDED.member_generation,expires_at=EXCLUDED.expires_at,revoked=false`,
     [w,p,hash('session',token),found.workspace_generation,found.member_generation]);
    return {status:'issued',token};
   });
  },
  async resolve(token){
   if(!rawValid(token))return DENIED();
   return tx(true,async c=>{
    const credential=hash('session',token);
    await q(c,"SELECT set_config('slack_agent.tenant_session_hash',$1,true)",[credential]);
    const r=await q(c,`SELECT workspace_id,principal_id,workspace_generation,member_generation FROM agent_tenant.browser_sessions
     WHERE credential_hash=$1 AND NOT revoked AND expires_at>clock_timestamp()`,[credential]);
    if(r.rows.length!==1)return DENIED();
    const found=r.rows[0],w=found.workspace_id,p=found.principal_id;
    await context(c,w,p);
    const m=await membership(c,w,p);
    if(!sameGeneration(found,m))return DENIED();
    // Recheck exact session in the current snapshot: a concurrent logout or
    // replacement must not be mistaken for the session examined above.
    const still=await q(c,`SELECT 1 FROM agent_tenant.browser_sessions s JOIN agent_tenant.memberships m ON m.workspace_id=s.workspace_id AND m.principal_id=s.principal_id
     JOIN agent_tenant.workspaces w ON w.id=s.workspace_id WHERE s.credential_hash=$1 AND s.workspace_id=$2 AND s.principal_id=$3
     AND NOT s.revoked AND s.expires_at>clock_timestamp() AND s.workspace_generation=w.auth_generation AND s.member_generation=m.auth_generation
     AND m.state='active' AND w.state='active' AND m.role=$4`,[credential,w,p,m.role]);
    return still.rowCount===1?{status:'verified',identity:Object.freeze({workspaceId:w,principalId:p}),role:m.role}:DENIED();
   });
  },
  async revoke(token,{expectedIdentity=null,ownerOnly=false}={}){
   if(!rawValid(token))return DENIED();
   return tx(false,async c=>{
    const credential=hash('session',token);
    await q(c,"SELECT set_config('slack_agent.tenant_session_hash',$1,true)",[credential]);
    const r=await q(c,'SELECT workspace_id,principal_id FROM agent_tenant.browser_sessions WHERE credential_hash=$1 AND NOT revoked',[credential]);
    if(r.rows.length!==1)return DENIED();
    const {workspace_id:w,principal_id:p}=r.rows[0];
    if(expectedIdentity&&(expectedIdentity.workspaceId!==w||expectedIdentity.principalId!==p))return DENIED();
    await context(c,w,p);await lock(c,w,p);
    const m=await membership(c,w,p);if(!m||(ownerOnly&&m.role!=='owner'))return DENIED();
    const changed=await q(c,'UPDATE agent_tenant.browser_sessions SET revoked=true WHERE credential_hash=$1 AND workspace_id=$2 AND principal_id=$3 AND NOT revoked RETURNING workspace_id',[credential,w,p]);
    return changed.rowCount===1?{status:'revoked'}:DENIED();
   });
  }
 };
}
