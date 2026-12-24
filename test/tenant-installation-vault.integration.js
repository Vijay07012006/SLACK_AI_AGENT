import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import {initTenantAccess} from '../src/services/tenant-access.js';
import {initTenantSessions} from '../src/services/tenant-sessions.js';
import {initTenantOAuthConsent,createTenantConsentStore,createTenantInstallationProof,consumeTenantInstallationProof,consumeTenantInstallationClaim,assertTenantConsentRuntime,verifiedTenantGrantFacts} from '../src/services/tenant-oauth-consent.js';
import {initTenantInstallationVault,createTenantInstallationVault,assertTenantVaultRuntime,sealTenantCredential,verifyTenantCredential} from '../src/services/tenant-installation-vault.js';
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
test('isolated tenant vault, encryption, completion, revocation and privilege boundaries',async()=>{
 const stamp=randomBytes(8).toString('hex'),name='slack_agent_test_vault_'+stamp,admin=pool(root),uri=new URL(root);uri.pathname='/'+name;
 let db,created=false;const roles=[],pools=[];
 try{
  await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');created=true;db=pool(uri);
  const c=await db.connect();try{await c.query('BEGIN');await initTenantAccess(c);await initTenantSessions(c);await initTenantOAuthConsent(c);await initTenantInstallationVault(c);await c.query('COMMIT');}finally{c.release();}
  const a=fixture('ALPHA'),b=fixture('BETA'),ia=consumeTenantInstallationProof(a.proof()),ib=consumeTenantInstallationProof(b.proof());
  for(const i of [ia,ib]){
   await db.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active')",[i.workspaceId]);
   await db.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$2,'owner','active')",[i.workspaceId,i.principalId]);
  }
  async function role(kind){
   const role='vault_'+kind+'_'+stamp,password=randomBytes(32).toString('hex'),u=new URL(uri);u.username=role;u.password=password;
   await db.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+password+"'");roles.push(role);
   await db.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
   await db.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+role);
   if(kind==='consent')await db.query('GRANT SELECT,INSERT,UPDATE ON agent_tenant.installation_consent_attempts TO '+role);
   else{
    await db.query('GRANT SELECT ON agent_tenant.installation_consent_attempts,agent_tenant.installation_revocations TO '+role);
    if(kind==='reader')await db.query('GRANT SELECT ON agent_tenant.installation_credentials TO '+role);
    else{
     await db.query('GRANT UPDATE(stage) ON agent_tenant.installation_consent_attempts TO '+role);
     await db.query('GRANT SELECT(workspace_id,installation_id,owner_id,owner_generation,workspace_generation,team_id,app_id,key_id,bot_scope,bot_user_id,bot_id,created_at), INSERT(workspace_id,installation_id,owner_id,owner_generation,workspace_generation,team_id,app_id,key_id,bot_scope,bot_user_id,bot_id,envelope) ON agent_tenant.installation_credentials TO '+role);
     await db.query('GRANT INSERT(workspace_id,installation_id,owner_id,owner_generation,workspace_generation) ON agent_tenant.installation_revocations TO '+role);
    }
   }
   const p=pool(u);pools.push(p);return p;
  }
  const consentPool=await role('consent'),writer=await role('writer'),reader=await role('reader');
  await assertTenantVaultRuntime(writer,true);await assertTenantVaultRuntime(reader,false);
  const key=randomBytes(32),store=createTenantConsentStore(consentPool),v=createTenantInstallationVault({writerPool:writer,verifierPool:reader,key,keyId:config.keyId});
  const grant=f=>({ok:true,token_type:'bot',scope:'team:read',app_id:config.appId,team:{id:f.team},bot_user_id:'UNEWBOT',access_token:'xoxb-'+randomBytes(32).toString('hex'),authed_user:{id:f.owner}});
  const auth=f=>({ok:true,team_id:f.team,user_id:'UNEWBOT',bot_id:'BNEWBOT'});
  const start=async(f,cfg=config)=>{const x=await store.begin(f.proof(cfg),consent(f,cfg));assert.equal(x.status,'authorization_required');const claim=await store.claim(f.proof(cfg),{installationId:x.installationId,state:x.state,binder:x.binder,confirm:true});assert.equal(claim.status,'claimed');return {id:x.installationId,cap:claim.claim};};
  const x=await start(a),y=await start(b),ga=grant(a);
  // No direct completion or ciphertext access by the consent role.
  const scoped=async(p,i,fn)=>{const c=await p.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[i.workspaceId,i.principalId]);return await fn(c);}finally{await c.query('ROLLBACK');c.release();}};
  await scoped(writer,ia,c=>assert.rejects(c.query("UPDATE agent_tenant.installation_consent_attempts SET stage='complete' WHERE installation_id=$1",[x.id]),/invalid consent transition/));
  assert.equal((await v.verify(a.proof(),x.id)).status,'denied');
  assert.deepEqual(await v.complete(a.proof(),x.cap,ga,auth(a)),{status:'quarantined'});
  assert.equal((await v.complete(a.proof(),x.cap,ga,auth(a))).status,'denied');
  assert.deepEqual(await v.verify(a.proof(),x.id),{status:'verified_quarantine'});
  assert.equal((await v.verify(b.proof(),x.id)).status,'denied');
  assert.equal((await v.verify(a.proof({...config,keyId:'other-key'}),x.id)).status,'denied');
  const wrong=createTenantInstallationVault({writerPool:writer,verifierPool:reader,key:randomBytes(32),keyId:config.keyId});
  assert.equal((await wrong.verify(a.proof(),x.id)).status,'denied');
  const saved=(await db.query('SELECT * FROM agent_tenant.installation_credentials WHERE installation_id=$1',[x.id])).rows[0];
  assert.equal(saved.envelope.includes(Buffer.from(ga.access_token)),false);
  const m={workspaceId:ia.workspaceId,installationId:x.id,principalId:ia.principalId,ownerGeneration:saved.owner_generation,workspaceGeneration:saved.workspace_generation,teamId:a.team,appId:config.appId,keyId:config.keyId,scope:'team:read',botUserId:'UNEWBOT',botId:'BNEWBOT'};
  const sealed=sealTenantCredential(key,m,ga.access_token);
  assert.notDeepEqual(sealed,sealTenantCredential(key,m,ga.access_token));
  assert.equal(verifyTenantCredential(key,m,sealed),true);
  for(const field of ['workspaceId','installationId','principalId','ownerGeneration','workspaceGeneration'])assert.equal(verifyTenantCredential(key,{...m,[field]:ib.workspaceId},sealed),false);
  for(const [field,value] of [['teamId',b.team],['appId','AOTHER'],['keyId','other-key'],['botUserId','UOTHER'],['botId','BOTHER'],['scope','other']])assert.equal(verifyTenantCredential(key,{...m,[field]:value},sealed),false);
  for(const offset of [0,12,sealed.length-1]){const altered=Buffer.from(sealed);altered[offset]^=1;assert.equal(verifyTenantCredential(key,m,altered),false);}
  await scoped(writer,ia,c=>assert.rejects(c.query('SELECT envelope FROM agent_tenant.installation_credentials'),e=>e.code==='42501'));
  await scoped(reader,ia,c=>assert.rejects(c.query('DELETE FROM agent_tenant.installation_credentials'),e=>e.code==='42501'));
  await scoped(writer,ia,c=>assert.rejects(c.query("UPDATE agent_tenant.installation_credentials SET bot_id='BOTHER'"),e=>e.code==='42501'));
  // Tampering by a privileged lab administrator still fails authentication.
  const corrupt=Buffer.from(saved.envelope);corrupt[12]^=1;
  await db.query('UPDATE agent_tenant.installation_credentials SET envelope=$1 WHERE installation_id=$2',[corrupt,x.id]);
  assert.equal((await v.verify(a.proof(),x.id)).status,'denied');
  await db.query('UPDATE agent_tenant.installation_credentials SET envelope=$1 WHERE installation_id=$2',[saved.envelope,x.id]);
  // A direct insert without the atomic stage transition cannot commit.
  const incomplete=(await db.query('SELECT * FROM agent_tenant.installation_consent_attempts WHERE installation_id=$1',[y.id])).rows[0];
  const direct=await writer.connect();try{
   await direct.query('BEGIN');await direct.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[ib.workspaceId,ib.principalId]);
   await direct.query('INSERT INTO agent_tenant.installation_credentials(workspace_id,installation_id,owner_id,owner_generation,workspace_generation,team_id,app_id,key_id,bot_scope,bot_user_id,bot_id,envelope) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',[ib.workspaceId,y.id,ib.principalId,incomplete.owner_generation,incomplete.workspace_generation,b.team,config.appId,config.keyId,'team:read','UNEWBOT','BNEWBOT',randomBytes(52)]);
   await assert.rejects(direct.query('COMMIT'),/vault requires completed consent/);
  }finally{await direct.query('ROLLBACK');direct.release();}
  // Different owner proof cannot complete even with matching synthetic grant.
  assert.equal((await v.complete(a.proof(),y.cap,grant(b),auth(b))).status,'denied');
  assert.equal((await v.complete(b.proof(),y.cap,grant(b),auth(b))).status,'denied');
  assert.equal((await store.begin(b.proof(),consent(b))).status,'review_required');
  await db.query('GRANT SELECT ON agent_tenant.browser_sessions TO '+roles[2]);
  assert.equal((await v.verify(a.proof(),x.id)).status,'denied');
  await db.query('REVOKE SELECT ON agent_tenant.browser_sessions FROM '+roles[2]);
  const before=await v.verify(a.proof(),x.id);assert.equal(before.status,'verified_quarantine');
  assert.equal((await v.revoke(b.proof(),x.id,true)).status,'denied');
  assert.equal((await v.revoke(a.proof(),x.id,false)).status,'denied');
  assert.deepEqual(await v.revoke(a.proof(),x.id,true),{status:'locally_revoked'});
  assert.equal((await v.verify(a.proof(),x.id)).status,'denied');
  assert.equal((await v.revoke(a.proof(),x.id,true)).status,'denied');
  await scoped(reader,ia,async c=>assert.equal((await c.query('SELECT envelope FROM agent_tenant.installation_credentials')).rowCount,0));
  assert.equal((await store.begin(a.proof(),consent(a))).status,'review_required');
  const invalidCfg={...config,appId:'AINVALID'},invalid=await start(a,invalidCfg);
  assert.equal((await v.complete(a.proof(invalidCfg),invalid.cap,{...grant(a),app_id:invalidCfg.appId,scope:'team:read,chat:write'},auth(a))).status,'denied');
  assert.equal((await v.verify(a.proof(invalidCfg),invalid.id)).status,'denied');
  const cfg={...config,appId:'AOTHER'},z=await start(b,cfg),gb={...grant(b),app_id:cfg.appId};
  assert.equal((await v.complete(b.proof(cfg),z.cap,gb,auth(b))).status,'quarantined');
  assert.equal((await v.verify(b.proof(cfg),z.id)).status,'verified_quarantine');
  await db.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[ib.workspaceId,ib.principalId]);
  await db.query("UPDATE agent_tenant.memberships SET state='active' WHERE workspace_id=$1 AND principal_id=$2",[ib.workspaceId,ib.principalId]);
  assert.equal((await v.verify(b.proof(cfg),z.id)).status,'denied');
  assert.equal((await db.query("SELECT count(*)::int AS n FROM agent_tenant.installation_credentials")).rows[0].n,2);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM agent_tenant.installation_revocations")).rows[0].n,1);
 }finally{for(const p of pools)await p.end();if(db)await db.end();if(created)await admin.query('DROP DATABASE '+name);for(const r of roles)await admin.query('DROP ROLE '+r);await admin.end();}
});
