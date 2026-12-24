import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import {initTenantAccess} from '../src/services/tenant-access.js';
import {initTenantSessions} from '../src/services/tenant-sessions.js';
import {initTenantOAuthConsent,createTenantConsentStore,createTenantInstallationProof,consumeTenantInstallationProof,consumeTenantInstallationClaim,assertTenantConsentRuntime,verifiedTenantGrantFacts} from '../src/services/tenant-oauth-consent.js';
import {initTenantInstallationVault} from '../src/services/tenant-installation-vault.js';
const root=new URL(process.env.SLACK_AGENT_TEST_DATABASE_URI??'invalid:');
if(!['postgres:','postgresql:'].includes(root.protocol)||root.hostname!=='127.0.0.1'||!/^\/slack_agent_test_[a-z0-9_]+$/.test(root.pathname)||root.search||root.hash)throw Error('Dedicated literal loopback test database required');
const pool=u=>new pg.Pool({connectionString:u.toString(),ssl:false,max:4,connectionTimeoutMillis:3000});
const config={appId:'AFRESH',keyId:'fixture-key'};
const fixture=s=>{
 const team='T'+s,owner='U'+s,channel='C'+s,env={SLACK_PRIVATE_CHANNEL_ID:channel,SLACK_OPERATOR_IDS:owner,SLACK_APP_ID:'AORIGINAL'};
 const facts={auth:{ok:true,team_id:team,user_id:'UBOT',bot_id:'BBOT'},user:{ok:true,user:{id:owner,team_id:team,is_owner:true,deleted:false,is_bot:false,is_restricted:false,is_ultra_restricted:false}},channel:{ok:true,channel:{id:channel,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}},members:{ok:true,members:[owner]}};
 return {team,owner,proof:(cfg=config)=>createTenantInstallationProof(facts,owner,env,cfg)};
};
const consent=(f,cfg=config)=>({confirm:true,scope:'team:read',appId:cfg.appId,teamId:f.team});
const hash=(purpose,x)=>createHash('sha256').update('slack-agent:tenant-installation:'+purpose+':v1\0').update(x).digest('hex');
test('actual ordinary-role tenant consent, one-use state/binder, owner generation and scoped grant facts',async()=>{
 const stamp=randomBytes(8).toString('hex'),name='slack_agent_test_oauth_'+stamp,admin=pool(root),uri=new URL(root);uri.pathname='/'+name;let db,ordinary,created=false,role;
 try{
  assert.equal((await admin.query('SELECT current_database() AS db')).rows[0].db,root.pathname.slice(1));
  await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');created=true;db=pool(uri);
  const c=await db.connect();try{await c.query('BEGIN');await initTenantAccess(c);await initTenantSessions(c);await initTenantOAuthConsent(c);await initTenantInstallationVault(c);await c.query('COMMIT');}finally{c.release();}
  const a=fixture('ALPHA'),b=fixture('BETA'),ia=consumeTenantInstallationProof(a.proof()),ib=consumeTenantInstallationProof(b.proof());
  for(const i of [ia,ib]){
   await db.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active')",[i.workspaceId]);
   await db.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$2,'owner','active')",[i.workspaceId,i.principalId]);
  }
  role='oauth_lab_'+stamp;const password=randomBytes(32).toString('hex'),u=new URL(uri);u.username=role;u.password=password;
  await db.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+password+"'");
  await db.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
  await db.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+role);
  await db.query('GRANT SELECT,INSERT,UPDATE ON agent_tenant.installation_consent_attempts TO '+role);
  ordinary=pool(u);const store=createTenantConsentStore(ordinary);
  assert.equal((await store.begin(a.proof(),consent(b))).status,'denied');
  assert.equal((await store.begin(a.proof(),consent(a,{appId:'AOTHER'}))).status,'denied');
  const [x,y]=await Promise.all([store.begin(a.proof(),consent(a)),store.begin(b.proof(),consent(b))]);
  assert.equal(x.status,'authorization_required');assert.equal(y.status,'authorization_required');
  assert.notEqual(x.state,y.state);assert.notEqual(x.binder,y.binder);
  assert.equal((await store.begin(a.proof(),consent(a))).status,'review_required');
  const saved=(await db.query('SELECT state_hash,binder_hash FROM agent_tenant.installation_consent_attempts WHERE workspace_id=$1',[ia.workspaceId])).rows[0];
  assert.equal(saved.state_hash,hash('state',x.state));assert.equal(saved.binder_hash,hash('binder',x.binder));assert.notEqual(saved.state_hash,x.state);
  const select=(r,opts={})=>({installationId:r.installationId,state:r.state,binder:r.binder,confirm:true,...opts});
  assert.equal((await store.claim(a.proof(),select(x,{binder:y.binder}))).status,'denied');
  assert.equal((await store.claim(b.proof(),select(x))).status,'denied');
  assert.equal((await store.claim(a.proof({...config,appId:'AOTHER'}),select(x))).status,'denied');
  const outcomes=await Promise.all(Array.from({length:4},()=>store.claim(a.proof(),select(x))));
  assert.equal(outcomes.filter(v=>v.status==='claimed').length,1);
  const cap=outcomes.find(v=>v.status==='claimed').claim;
  assert.equal(consumeTenantInstallationClaim({...cap}),null);
  const claimed=consumeTenantInstallationClaim(cap);assert.equal(claimed.ownerSlackId,a.owner);assert.equal(claimed.teamId,a.team);
  assert.equal(consumeTenantInstallationClaim(cap),null);assert.equal((await store.claim(a.proof(),select(x))).status,'denied');
  // Trusted synthetic response must be bound to exact owner/team/app and the
  // independently fetched new bot auth facts. No exchange is performed.
  const grant={ok:true,token_type:'bot',scope:'team:read',app_id:config.appId,team:{id:a.team},bot_user_id:'UNEWBOT',access_token:'xoxb-'+randomBytes(32).toString('hex'),authed_user:{id:a.owner}};
  const auth={ok:true,team_id:a.team,user_id:'UNEWBOT',bot_id:'BNEWBOT'};
  assert.equal(verifiedTenantGrantFacts(grant,auth,claimed),true);
  assert.equal(verifiedTenantGrantFacts(grant,{...auth,team_id:b.team},claimed),false);
  const cc=await ordinary.connect();try{
   await assertTenantConsentRuntime(cc);assert.equal((await cc.query('SELECT count(*)::int AS n FROM agent_tenant.installation_consent_attempts')).rows[0].n,0);
   await cc.query('BEGIN');await cc.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[ia.workspaceId,ia.principalId]);
   assert.equal((await cc.query('SELECT count(*)::int AS n FROM agent_tenant.installation_consent_attempts')).rows[0].n,1);
   assert.equal((await cc.query('SELECT count(*)::int AS n FROM agent_tenant.installation_consent_attempts WHERE workspace_id=$1',[ib.workspaceId])).rows[0].n,0);
   await assert.rejects(cc.query("UPDATE agent_tenant.installation_consent_attempts SET stage='complete' WHERE installation_id=$1",[x.installationId]),e=>e.code==='42501'||/invalid consent transition/.test(e.message));
   await cc.query('ROLLBACK');
   await assert.rejects(cc.query('DELETE FROM agent_tenant.installation_consent_attempts'),e=>e.code==='42501');
   await assert.rejects(cc.query('SELECT * FROM agent_tenant.browser_sessions'),e=>e.code==='42501');
  }finally{cc.release();}
  await db.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[ib.workspaceId,ib.principalId]);
  assert.equal((await store.claim(b.proof(),select(y))).status,'denied');
  await db.query("UPDATE agent_tenant.memberships SET state='active' WHERE workspace_id=$1 AND principal_id=$2",[ib.workspaceId,ib.principalId]);
  assert.equal((await store.claim(b.proof(),select(y))).status,'denied');
  // New app scope requires a new explicit consent even after a stale attempt.
  const changed={...config,appId:'AOTHER'};const z=await store.begin(b.proof(changed),consent(b,changed));assert.equal(z.status,'authorization_required');
  await db.query('GRANT SELECT ON agent_tenant.browser_sessions TO '+role);
  await assert.rejects(store.claim(b.proof(changed),select(z)),/privilege check failed/);
  await db.query('REVOKE SELECT ON agent_tenant.browser_sessions FROM '+role);
  assert.equal((await store.claim(b.proof(changed),select(z))).status,'claimed');
  assert.equal((await db.query("SELECT count(*)::int AS n FROM agent_tenant.installation_consent_attempts WHERE stage='complete'")).rows[0].n,0);
  console.log('PASS exact tenant owner/app/team, hashed state+binder, one-use concurrent claim, stale generation, scope and role drift; no exchange or token storage');
 }finally{
  if(ordinary)await ordinary.end();if(db)await db.end();if(created)await admin.query('DROP DATABASE '+name);if(role)await admin.query('DROP ROLE '+role);await admin.end();
 }
});
