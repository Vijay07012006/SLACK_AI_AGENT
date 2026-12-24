import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
const raw=process.env.SLACK_AGENT_TEST_DATABASE_URI;
if(!raw)throw Error('Dedicated test database URI required');
const uri=new URL(raw);
if(!['127.0.0.1','localhost','[::1]'].includes(uri.hostname)||!/^\/slack_agent_test_[a-z0-9_]+$/.test(uri.pathname)||uri.search||!['postgresql:','postgres:'].includes(uri.protocol))throw Error('Refusing non-local/non-test database');
process.env.DATABASE_URI=raw; process.env.DB_SSL_ENABLED='false';
const db=await import('../db.js');
test('real PostgreSQL migration, lock, durable claims and replay control',async()=>{
 const p=db.default;try{
 assert.equal((await p.query("SELECT to_regclass('member_analyses') AS relation")).rows[0].relation,null,'Database must start empty');
 await p.query(`CREATE TABLE member_analyses(id SERIAL PRIMARY KEY,member_id VARCHAR(255) UNIQUE,member_name VARCHAR(255) NOT NULL,member_email VARCHAR(255),member_title VARCHAR(255),member_timezone VARCHAR(100),fit_score INTEGER NOT NULL,insights JSONB,recommendations JSONB,research_data JSONB,analyzed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,sent_to_slack BOOLEAN DEFAULT FALSE,sent_to_slack_at TIMESTAMP,created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
 await p.query("INSERT INTO member_analyses(member_id,member_name,fit_score) VALUES('ULEGACY','Synthetic legacy',12)");
 // Verify the production read-only dashboard against the legacy schema before any migration.
 const {SlackAIAgent}=await import('../index.js');
 const express=(await import('express')).default;
 const legacyAgent=Object.create(SlackAIAgent.prototype);legacyAgent.app=express();legacyAgent.pool=p;legacyAgent.readOnly=true;legacyAgent.thresholds={dm:85,sales:60};
 process.env.DASHBOARD_TOKEN='test-private-dashboard-token-'.repeat(2);legacyAgent.setupExpress();
 const server=legacyAgent.app.listen(0,'127.0.0.1');
 try{await new Promise(r=>server.once('listening',r));const response=await fetch('http://127.0.0.1:'+server.address().port+'/dashboard',{headers:{authorization:'Bearer '+process.env.DASHBOARD_TOKEN}});assert.equal(response.status,200);assert.doesNotMatch(await response.text(),/Synthetic legacy/);assert.equal((await p.query("SELECT COUNT(*) AS count FROM information_schema.columns WHERE table_name='member_analyses' AND column_name='crm_sync_state'")).rows[0].count,'0');}finally{await new Promise(r=>server.close(r));delete process.env.DASHBOARD_TOKEN;}
 await Promise.all([db.initDatabase(),db.initDatabase()]);
 // A genuine separate login exercises the tenant authorization boundary.
 // All IDs, memberships, credentials and role changes below are disposable.
 {
  const {createTenantAccessStore,createTenantHttpAccessStore,assertTenantRuntime}=await import('../src/services/tenant-access.js');
  const {randomBytes}=await import('node:crypto');
  const {default:pg}=await import('pg');
  const a=randomUUID(),b=randomUUID(),suspended=randomUUID(),owner=randomUUID(),admin=randomUUID(),operator=randomUUID(),viewer=randomUUID(),revoked=randomUUID(),stranger=randomUUID();
  const role='tenant_lab_'+randomUUID().replaceAll('-','');
  const password=randomBytes(32).toString('hex');
  const local=new URL(raw);local.username=role;local.password=password;
  const ordinary=new pg.Pool({connectionString:local.toString(),ssl:false,max:2});
  try{
   await p.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+password+"'");
   await p.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
   await p.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+role);
   await p.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active'),($2,'active'),($3,'suspended')",[a,b,suspended]);
   await p.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$4,'owner','active'),($1,$5,'admin','active'),($1,$6,'operator','active'),($1,$7,'viewer','active'),($1,$8,'owner','revoked'),($2,$4,'viewer','active'),($3,$4,'owner','active')",[a,b,suspended,owner,admin,operator,viewer,revoked]);
   const store=createTenantAccessStore(ordinary);
   // Execute the precise HTTPS batch against disposable PostgreSQL using
   // a transaction adapter; the real driver's wire contract is tested offline.
   const httpAdapter=clientPool=>({
    query:(text,values=[])=>({text,values}),
    async transaction(statements,options){
     assert.equal(options.readOnly,true);assert.equal(options.isolationMode,'ReadCommitted');
     const c=await clientPool.connect();
     try{await c.query('BEGIN READ ONLY');const result=[];for(const statement of statements)result.push((await c.query(statement)).rows);await c.query('COMMIT');return result;}
     catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
    }
   });
   const httpStore=createTenantHttpAccessStore(httpAdapter(ordinary));
   assert.equal(await httpStore.probe(),true);
   assert.deepEqual(await httpStore.resolve(owner,a,'workflow.approve'),{allowed:true,role:'owner'});
   assert.deepEqual(await httpStore.resolve(owner,b,'workflow.approve'),{allowed:false});
   assert.deepEqual(await httpStore.resolve(owner,b,'workspace.read'),{allowed:true,role:'viewer'});
   for(const [principal,workspace] of [[revoked,a],[stranger,a],[admin,b],[owner,suspended]])assert.deepEqual(await httpStore.resolve(principal,workspace,'workspace.read'),{allowed:false});
   await assert.rejects(createTenantHttpAccessStore(httpAdapter(p)).resolve(owner,a,'workspace.read'),/privilege check failed/);
   await assert.rejects(createTenantHttpAccessStore(httpAdapter(p)).probe(),/privilege check failed/);
   const httpConcurrent=await Promise.all(Array.from({length:8},(_,i)=>httpStore.resolve(owner,i%2?a:b,'workflow.approve')));
   httpConcurrent.forEach((result,i)=>assert.equal(result.allowed,i%2===1));
   assert.deepEqual(await store.resolve(owner,a,'workflow.approve'),{allowed:true,role:'owner'});
   assert.deepEqual(await store.resolve(owner,b,'workflow.approve'),{allowed:false});
   assert.deepEqual(await store.resolve(owner,b,'workspace.read'),{allowed:true,role:'viewer'});
   assert.deepEqual(await store.resolve(admin,a,'integration.manage'),{allowed:true,role:'admin'});
   assert.deepEqual(await store.resolve(admin,a,'membership.manage'),{allowed:false});
   assert.deepEqual(await store.resolve(operator,a,'workflow.request'),{allowed:true,role:'operator'});
   assert.deepEqual(await store.resolve(operator,a,'workflow.approve'),{allowed:false});
   assert.deepEqual(await store.resolve(viewer,a,'run.read'),{allowed:true,role:'viewer'});
   assert.deepEqual(await store.resolve(viewer,a,'workflow.request'),{allowed:false});
   for(const [principal,workspace] of [[revoked,a],[stranger,a],[admin,b],[owner,suspended],[owner,randomUUID()]])assert.deepEqual(await store.resolve(principal,workspace,'workspace.read'),{allowed:false});
   await assert.rejects(createTenantAccessStore(p).resolve(owner,a,'workspace.read'),/privilege check failed/);
   const concurrent=await Promise.all(Array.from({length:20},(_,i)=>store.resolve(owner,i%2?a:b,'workflow.approve')));
   concurrent.forEach((result,i)=>assert.equal(result.allowed,i%2===1));
   const c=await ordinary.connect();
   try{
    await assertTenantRuntime(c);
    assert.equal((await c.query('SELECT count(*)::int AS n FROM agent_tenant.memberships')).rows[0].n,0);
    await c.query('BEGIN');
    await c.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[b,admin]);
    assert.equal((await c.query('SELECT count(*)::int AS n FROM agent_tenant.workspaces')).rows[0].n,0);
    assert.equal((await c.query('SELECT count(*)::int AS n FROM agent_tenant.memberships')).rows[0].n,0);
    await c.query("SELECT set_config('slack_agent.tenant_workspace',$1,true)",[a]);
    assert.deepEqual((await c.query('SELECT role FROM agent_tenant.memberships')).rows,[{role:'admin'}]);
    assert.equal((await c.query('SELECT count(*)::int AS n FROM agent_tenant.workspaces')).rows[0].n,1);
    await assert.rejects(c.query("UPDATE agent_tenant.memberships SET role='owner'"),e=>e.code==='42501');
    await c.query('ROLLBACK');
    assert.equal((await c.query('SELECT count(*)::int AS n FROM agent_tenant.memberships')).rows[0].n,0);
    await assert.rejects(c.query('SELECT count(*) FROM public.member_analyses'),e=>e.code==='42501');
   }finally{await c.query('ROLLBACK').catch(()=>{});c.release();}
   // Drift: unexpected write grants and legacy data grants are rejected.
   await p.query('GRANT UPDATE ON agent_tenant.memberships TO '+role);
   await assert.rejects(store.resolve(owner,a,'workspace.read'),/privilege check failed/);
   await assert.rejects(httpStore.resolve(owner,a,'workspace.read'),/privilege check failed/);
   await p.query('REVOKE UPDATE ON agent_tenant.memberships FROM '+role);
   await p.query('GRANT SELECT ON public.member_analyses TO '+role);
   await assert.rejects(store.resolve(owner,a,'workspace.read'),/privilege check failed/);
   await assert.rejects(httpStore.resolve(owner,a,'workspace.read'),/privilege check failed/);
   await p.query('REVOKE SELECT ON public.member_analyses FROM '+role);
   // Restrictive policies still fence rows if a permissive SELECT policy is added.
   await p.query('CREATE POLICY tenant_test_permissive ON agent_tenant.memberships FOR SELECT USING (true)');
   assert.deepEqual(await store.resolve(admin,b,'workspace.read'),{allowed:false});
   const drift=await ordinary.connect();
   try{
    await drift.query('BEGIN');
    await drift.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[b,admin]);
    assert.equal((await drift.query('SELECT count(*)::int AS n FROM agent_tenant.memberships')).rows[0].n,0);
    await drift.query('ROLLBACK');
   }finally{await drift.query('ROLLBACK').catch(()=>{});drift.release();}
   await p.query('DROP POLICY tenant_test_permissive ON agent_tenant.memberships');
   await p.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[a,owner]);
   assert.deepEqual(await store.resolve(owner,a,'workspace.read'),{allowed:false});
   assert.deepEqual(await store.resolve(owner,b,'workspace.read'),{allowed:true,role:'viewer'});
   // Verified Slack binding and explicit owner bootstrap are tested with
   // fictional Slack metadata only, never with provider credentials.
   const {verifiedSlackBootstrapIdentity,verifiedSlackCommandIdentity,provisionVerifiedOwner}=await import('../src/services/slack-tenant-identity.js');
   const fixture=(team,actor)=>{
    const env={SLACK_PRIVATE_CHANNEL_ID:'CBOOTSTRAPFIXTURE',SLACK_OPERATOR_IDS:actor};
    const command={command:'/analyze',team_id:team,user_id:actor,channel_id:env.SLACK_PRIVATE_CHANNEL_ID};
    const context={teamId:team,userId:actor,botId:'BBOOTFIXTURE',botUserId:'UBOOTFIXTURE',isEnterpriseInstall:false};
    const auth={ok:true,team_id:team,user_id:context.botUserId,bot_id:context.botId};
    const channel={ok:true,channel:{id:command.channel_id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
    const user={ok:true,user:{id:actor,team_id:team,is_owner:true,deleted:false,is_bot:false,is_restricted:false,is_ultra_restricted:false}};
    return {env,command,context,auth,channel,user,members:{ok:true,members:[actor]}};
   };
   const first=fixture('TBOOTFIXTUREA','UOWNERFIXTUREA'),other=fixture('TBOOTFIXTUREA','UOWNERFIXTUREB'),separate=fixture('TBOOTFIXTUREB','UOWNERFIXTUREA');
   const identity=f=>verifiedSlackBootstrapIdentity(f,f.command.user_id,f.env);
   const x=identity(first),y=identity(other),z=identity(separate);
   assert.ok(x&&y&&z);assert.equal(x.workspaceId,y.workspaceId);assert.notEqual(x.principalId,y.principalId);
   assert.deepEqual(await store.resolve(x.principalId,x.workspaceId,'workspace.read'),{allowed:false});
   await assert.rejects(provisionVerifiedOwner(ordinary,x),/administrator required/);
   const creates=await Promise.all(Array.from({length:5},()=>provisionVerifiedOwner(p,x)));
   assert.equal(creates.filter(r=>r.status==='created').length,1);
   assert.equal(creates.filter(r=>r.status==='already_provisioned').length,4);
   assert.deepEqual(await provisionVerifiedOwner(p,y),{status:'conflict'});
   assert.deepEqual(await provisionVerifiedOwner(p,z),{status:'created'});
   const bound=verifiedSlackCommandIdentity(first.command,first.context,first.auth,first.channel,first.env);
   assert.deepEqual(bound,x);
   assert.deepEqual(await store.resolve(bound.principalId,bound.workspaceId,'workspace.read'),{allowed:true,role:'owner'});
   assert.deepEqual(await store.resolve(y.principalId,y.workspaceId,'workspace.read'),{allowed:false});
   assert.deepEqual(await store.resolve(x.principalId,z.workspaceId,'workspace.read'),{allowed:false});
   assert.deepEqual(await store.resolve(z.principalId,z.workspaceId,'workspace.read'),{allowed:true,role:'owner'});
   await p.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[x.workspaceId,x.principalId]);
   assert.deepEqual(await provisionVerifiedOwner(p,x),{status:'conflict'});
   assert.deepEqual(await store.resolve(x.principalId,x.workspaceId,'workspace.read'),{allowed:false});
   await p.query("UPDATE agent_tenant.workspaces SET state='suspended' WHERE id=$1",[z.workspaceId]);
   assert.deepEqual(await provisionVerifiedOwner(p,z),{status:'conflict'});
   assert.deepEqual(await store.resolve(z.principalId,z.workspaceId,'workspace.read'),{allowed:false});
  }finally{
   await ordinary.end();
   await p.query('REVOKE ALL ON agent_tenant.workspaces,agent_tenant.memberships FROM '+role).catch(()=>{});
   await p.query('REVOKE ALL ON public.member_analyses FROM '+role).catch(()=>{});
   await p.query('REVOKE USAGE ON SCHEMA agent_tenant FROM '+role).catch(()=>{});
   await p.query('DROP ROLE IF EXISTS '+role).catch(()=>{});
  }
 }
 // Tenant-owned preference data: use an actual ordinary login, not SET ROLE.
 {
  const {createTenantPreferenceStore,assertTenantPreferencesRuntime}=await import('../src/services/tenant-preferences.js');
  const {randomBytes}=await import('node:crypto');const {default:pg}=await import('pg');
  const a=randomUUID(),b=randomUUID(),ownerA=randomUUID(),ownerB=randomUUID(),viewerA=randomUUID(),adminA=randomUUID(),operatorA=randomUUID(),stranger=randomUUID();
  const role='tenant_preferences_lab_'+randomUUID().replaceAll('-','');
  const local=new URL(raw);local.username=role;local.password=randomBytes(32).toString('hex');
  const ordinary=new pg.Pool({connectionString:local.toString(),ssl:false,max:2});
  const ctx=(w,u)=>({workspaceId:w,principalId:u}),one={density:'compact',observationMinutes:15},two={density:'comfortable',observationMinutes:60};
  try{
   await p.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+local.password+"'");
   await p.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
   await p.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+role);
   await p.query('GRANT SELECT,INSERT,UPDATE ON agent_tenant.workspace_preferences TO '+role);
   await p.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active'),($2,'active')",[a,b]);
   await p.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$3,'owner','active'),($2,$4,'owner','active'),($1,$5,'viewer','active'),($1,$6,'admin','active'),($1,$7,'operator','active')",[a,b,ownerA,ownerB,viewerA,adminA,operatorA]);
   const store=createTenantPreferenceStore(ordinary),privileged=createTenantPreferenceStore(p);
   await assert.rejects(privileged.read(ctx(a,ownerA)),/privilege check failed/);
   assert.deepEqual(await store.read(ctx(a,stranger)),{status:'denied'});
   assert.deepEqual(await store.read(ctx(b,ownerA)),{status:'denied'});
   assert.deepEqual(await store.read(ctx(a,ownerA)),{status:'ok',preferences:{...two,version:null}});
   assert.deepEqual(await store.save(ctx(a,viewerA),one,null),{status:'denied'});
   assert.deepEqual(await store.save(ctx(a,adminA),one,null),{status:'denied'});
   assert.deepEqual(await store.save(ctx(a,operatorA),one,null),{status:'denied'});
   assert.deepEqual(await store.save(ctx(a,ownerA),one,null),{status:'saved',preferences:{...one,version:0}});
   assert.deepEqual(await store.save(ctx(b,ownerB),two,null),{status:'saved',preferences:{...two,version:0}});
   assert.deepEqual(await store.read(ctx(a,viewerA)),{status:'ok',preferences:{...one,version:0}});
   assert.deepEqual(await store.read(ctx(a,adminA)),{status:'ok',preferences:{...one,version:0}});
   assert.deepEqual(await store.read(ctx(a,operatorA)),{status:'ok',preferences:{...one,version:0}});
   assert.deepEqual(await store.read(ctx(b,ownerB)),{status:'ok',preferences:{...two,version:0}});
   const races=await Promise.all(Array.from({length:8},()=>store.save(ctx(a,ownerA),two,0)));
   assert.equal(races.filter(x=>x.status==='saved').length,1);
   assert.equal(races.filter(x=>x.status==='conflict').length,7);
   assert.deepEqual(await store.read(ctx(a,ownerA)),{status:'ok',preferences:{...two,version:1}});
   assert.deepEqual(await store.read(ctx(b,ownerB)),{status:'ok',preferences:{...two,version:0}});
   assert.equal((await ordinary.query('SELECT count(*)::int AS n FROM agent_tenant.workspace_preferences')).rows[0].n,0);
   await p.query('CREATE POLICY tenant_preferences_lab_permissive ON agent_tenant.workspace_preferences FOR ALL USING(true) WITH CHECK(true)');
   const c=await ordinary.connect();
   try{
    await c.query('BEGIN');
    await c.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[a,viewerA]);
    assert.equal((await c.query('SELECT count(*)::int AS n FROM agent_tenant.workspace_preferences')).rows[0].n,1);
    assert.equal((await c.query("UPDATE agent_tenant.workspace_preferences SET density='compact' WHERE workspace_id=$1",[a])).rowCount,0);
    assert.equal((await c.query('SELECT * FROM agent_tenant.workspace_preferences WHERE workspace_id=$1',[b])).rowCount,0);
    await c.query('COMMIT');
    await c.query('BEGIN');
    await c.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[a,ownerA]);
    assert.equal((await c.query("UPDATE agent_tenant.workspace_preferences SET density='compact' WHERE workspace_id=$1",[b])).rowCount,0);
    await assert.rejects(c.query("UPDATE agent_tenant.workspace_preferences SET workspace_id=$1 WHERE workspace_id=$2",[b,a]),e=>e.code==='42501');
   }finally{await c.query('ROLLBACK').catch(()=>{});c.release();}
   await p.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[a,ownerA]);
   assert.deepEqual(await store.save(ctx(a,ownerA),one,1),{status:'denied'});
   await p.query("UPDATE agent_tenant.workspaces SET state='suspended' WHERE id=$1",[b]);
   assert.deepEqual(await store.read(ctx(b,ownerB)),{status:'denied'});
   await p.query('DROP POLICY tenant_preferences_lab_permissive ON agent_tenant.workspace_preferences');
   await p.query('REVOKE INSERT ON agent_tenant.workspace_preferences FROM '+role);
   await assert.rejects(store.read(ctx(a,viewerA)),/privilege check failed/);
   await p.query('GRANT INSERT ON agent_tenant.workspace_preferences TO '+role);
   await p.query('GRANT UPDATE ON agent_tenant.memberships TO '+role);
   await assert.rejects(store.read(ctx(a,viewerA)),/privilege check failed/);
   await p.query('REVOKE UPDATE ON agent_tenant.memberships FROM '+role);
   await p.query('GRANT SELECT(member_name) ON public.member_analyses TO '+role);
   await assert.rejects(store.read(ctx(a,viewerA)),/privilege check failed/);
   await p.query('REVOKE SELECT(member_name) ON public.member_analyses FROM '+role);
   const check=await ordinary.connect();try{await assertTenantPreferencesRuntime(check);}finally{check.release();}
  }finally{
   await ordinary.end();
   await p.query('REVOKE ALL ON agent_tenant.workspace_preferences,agent_tenant.workspaces,agent_tenant.memberships FROM '+role).catch(()=>{});
   await p.query('REVOKE SELECT(member_name) ON public.member_analyses FROM '+role).catch(()=>{});
   await p.query('REVOKE USAGE ON SCHEMA agent_tenant FROM '+role).catch(()=>{});
   await p.query('DROP ROLE IF EXISTS '+role).catch(()=>{});
  }
 }
 // Dormant tenant browser sessions: distinct ordinary login, fake SDK evidence,
 // two tenants, one-time browser binding and generation invalidation.
 {
  const {createTenantSessionStore,assertTenantSessionRuntime}=await import('../src/services/tenant-sessions.js');
  const {verifiedSlackCommandIdentity}=await import('../src/services/slack-tenant-identity.js');
  const {randomBytes}=await import('node:crypto');const {default:pg}=await import('pg');
  const token=()=>randomBytes(32).toString('base64url');
  const identity=(team,actor)=>{
   const env={SLACK_PRIVATE_CHANNEL_ID:'CSESSIONFIXTURE',SLACK_OPERATOR_IDS:actor};
   const command={command:'/analyze',team_id:team,user_id:actor,channel_id:env.SLACK_PRIVATE_CHANNEL_ID};
   const context={teamId:team,userId:actor,botId:'BSESSIONFIXTURE',botUserId:'USESSIONBOT',isEnterpriseInstall:false};
   const auth={ok:true,team_id:team,user_id:context.botUserId,bot_id:context.botId};
   const channel={ok:true,channel:{id:command.channel_id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
   return verifiedSlackCommandIdentity(command,context,auth,channel,env);
  };
  const a=()=>identity('TSESSIONFIXTUREA','USESSIONFIXTURE'),b=()=>identity('TSESSIONFIXTUREB','USESSIONFIXTURE'),
   missing=()=>identity('TSESSIONSTRANGER','USESSIONFIXTURE');
  const x=a(),y=b(),actor=x.principalId;
  const role='tenant_session_lab_'+randomUUID().replaceAll('-','');
  const local=new URL(raw);local.username=role;local.password=randomBytes(32).toString('hex');
  const ordinary=new pg.Pool({connectionString:local.toString(),ssl:false,max:2});
  try{
   await p.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+local.password+"'");
   await p.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
   await p.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+role);
   await p.query('GRANT SELECT,INSERT,UPDATE ON agent_tenant.login_challenges,agent_tenant.browser_sessions TO '+role);
   await p.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active'),($2,'active')",[x.workspaceId,y.workspaceId]);
   await p.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$3,'owner','active'),($2,$4,'viewer','active')",[x.workspaceId,y.workspaceId,actor,y.principalId]);
   const store=createTenantSessionStore(ordinary),binder=token(),other=token();
   await assert.rejects(createTenantSessionStore(p).resolve(token()),/privilege check failed/);
   assert.deepEqual(await store.issueChallenge({...x},binder),{status:'denied'});
   assert.deepEqual(await store.issueChallenge(missing(),binder),{status:'denied'});
   const issued=await store.issueChallenge(x,binder);assert.equal(issued.status,'issued');
   assert.deepEqual(await store.issueChallenge(x,binder),{status:'denied'});
   assert.deepEqual(await store.exchange(issued.code,other),{status:'denied'});
   const proof=await Promise.all(Array.from({length:8},()=>store.exchange(issued.code,binder)));
   assert.equal(proof.filter(r=>r.status==='issued').length,1);assert.equal(proof.filter(r=>r.status==='denied').length,7);
   const auth=proof.find(r=>r.status==='issued').token;
   assert.deepEqual(await store.resolve(auth),{status:'verified',identity:x,role:'owner'});
   const issuedB=await store.issueChallenge(y,other);assert.equal(issuedB.status,'issued');
   const authB=(await store.exchange(issuedB.code,other)).token;
   assert.deepEqual(await store.resolve(authB),{status:'verified',identity:y,role:'viewer'});
   assert.deepEqual(await store.resolve(token()),{status:'denied'});
   assert.deepEqual(await store.exchange(issued.code,binder),{status:'denied'});
   // Stored digests are not raw bearer credentials.
   const persisted=await p.query('SELECT credential_hash FROM agent_tenant.browser_sessions WHERE workspace_id=$1',[x.workspaceId]);
   assert.notEqual(persisted.rows[0].credential_hash,auth);
   assert.deepEqual(await store.resolve(persisted.rows[0].credential_hash),{status:'denied'});
   assert.equal((await ordinary.query('SELECT count(*)::int AS n FROM agent_tenant.browser_sessions')).rows[0].n,0);
   const c=await ordinary.connect();
   try{
    await c.query('BEGIN');
    await c.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[x.workspaceId,actor]);
    assert.equal((await c.query('SELECT * FROM agent_tenant.browser_sessions WHERE workspace_id=$1',[y.workspaceId])).rowCount,0);
    assert.equal((await c.query('UPDATE agent_tenant.browser_sessions SET revoked=true WHERE workspace_id=$1',[y.workspaceId])).rowCount,0);
    await c.query('COMMIT');
   }finally{await c.query('ROLLBACK').catch(()=>{});c.release();}
   // Fresh authorization and generation: role change/reversal or suspension/
   // reactivation must not resurrect old challenges or sessions.
   await p.query("UPDATE agent_tenant.memberships SET role='admin' WHERE workspace_id=$1 AND principal_id=$2",[x.workspaceId,actor]);
   assert.deepEqual(await store.resolve(auth),{status:'denied'});
   await p.query("UPDATE agent_tenant.memberships SET role='owner' WHERE workspace_id=$1 AND principal_id=$2",[x.workspaceId,actor]);
   assert.deepEqual(await store.resolve(auth),{status:'denied'});
   const beforeSuspend=await store.issueChallenge(a(),binder);
   await p.query("UPDATE agent_tenant.workspaces SET state='suspended' WHERE id=$1",[x.workspaceId]);
   await p.query("UPDATE agent_tenant.workspaces SET state='active' WHERE id=$1",[x.workspaceId]);
   assert.deepEqual(await store.exchange(beforeSuspend.code,binder),{status:'denied'});
   const next=await store.issueChallenge(a(),binder),fresh=(await store.exchange(next.code,binder)).token;
   assert.deepEqual(await store.resolve(fresh),{status:'verified',identity:x,role:'owner'});
   const replacement=await store.issueChallenge(a(),binder),replacementToken=(await store.exchange(replacement.code,binder)).token;
   assert.deepEqual(await store.resolve(fresh),{status:'denied'});
   assert.deepEqual(await store.revoke(replacementToken),{status:'revoked'});
   assert.deepEqual(await store.resolve(replacementToken),{status:'denied'});
   assert.deepEqual(await store.resolve(authB),{status:'verified',identity:y,role:'viewer'});
   const expired=await store.issueChallenge(a(),binder);
   await p.query("UPDATE agent_tenant.login_challenges SET expires_at=clock_timestamp()-INTERVAL '1 second' WHERE workspace_id=$1",[x.workspaceId]);
   assert.deepEqual(await store.exchange(expired.code,binder),{status:'denied'});
   await p.query("UPDATE agent_tenant.browser_sessions SET expires_at=clock_timestamp()-INTERVAL '1 second' WHERE workspace_id=$1",[y.workspaceId]);
   assert.deepEqual(await store.resolve(authB),{status:'denied'});
   await p.query('GRANT SELECT ON agent_tenant.workspace_preferences TO '+role);
   await assert.rejects(store.resolve(authB),/privilege check failed/);
   await p.query('REVOKE SELECT ON agent_tenant.workspace_preferences FROM '+role);
   const check=await ordinary.connect();try{await assertTenantSessionRuntime(check);}finally{check.release();}
   // Exercise the actual pairing adapter against the real ordinary-role
   // session store and a loopback Express server, with only synthetic SDK facts.
   const {createTenantPairingController,registerTenantPairingRoutes,pairingConfiguration,PAIR_COOKIE,TENANT_COOKIE}=await import('../src/services/tenant-pairing.js');
   const {SESSION_COOKIE}=await import('../src/services/dashboard-http-auth.js');
   const env={TENANT_PAIRING_ENABLED:'true',TENANT_PAIRING_TEAM_ID:'TSESSIONFIXTUREA',TENANT_PAIRING_OWNER_SLACK_ID:'USESSIONFIXTURE',TENANT_PAIRING_APP_ID:'APAIRFIXTURE',SLACK_PRIVATE_CHANNEL_ID:'CSESSIONFIXTURE',SLACK_OPERATOR_IDS:'USESSIONFIXTURE',DASHBOARD_ORIGIN:'https://agent.example.invalid'};
   const command={command:'/analyze',team_id:env.TENANT_PAIRING_TEAM_ID,user_id:env.TENANT_PAIRING_OWNER_SLACK_ID,api_app_id:env.TENANT_PAIRING_APP_ID,channel_id:env.SLACK_PRIVATE_CHANNEL_ID};
   const sdk={teamId:command.team_id,userId:command.user_id,botId:'BSESSIONFIXTURE',botUserId:'USESSIONBOT',isEnterpriseInstall:false};
   const sdkAuth={ok:true,team_id:command.team_id,user_id:sdk.botUserId,bot_id:sdk.botId};
   const channel={ok:true,channel:{id:command.channel_id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
   const agent={ready:true,privateChannelVerified:true,slackConnected:true,tenantPairingRuntime:{verified:true,config:pairingConfiguration(env),store},webClient:{auth:{test:async()=>sdkAuth},conversations:{info:async()=>channel}}};
   const ctrl=createTenantPairingController(agent,env),legacy=token(),testApp=express();
   const legacyAuth=(req,res,next)=>{if(!String(req.headers.cookie).includes(SESSION_COOKIE+'='+legacy))return res.sendStatus(401);req.dashboardSession=true;req.dashboardRole='owner';next();};
   registerTenantPairingRoutes(testApp,ctrl,legacyAuth,env);
   const server=testApp.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
   try{
    const url='http://127.0.0.1:'+server.address().port;
    const oldCookie=SESSION_COOKIE+'='+legacy;
    const post=(path,form,cookie)=>fetch(url+path,{method:'POST',headers:{origin:env.DASHBOARD_ORIGIN,'content-type':'application/x-www-form-urlencoded',cookie},body:new URLSearchParams(form),redirect:'manual'});
    const start=await post('/tenant/pair/start',{intent:'pair'},oldCookie);assert.equal(start.status,200);
    const bnd=/^__Host-slack-agent-tenant-pair=([A-Za-z0-9_-]{43});/.exec(start.headers.get('set-cookie'))?.[1];assert.ok(bnd);
    const challenge=await ctrl.slack(command,sdk,bnd);assert.ok(challenge);
    const pairCookie=oldCookie+'; '+PAIR_COOKIE+'='+bnd;
    const response=await post('/tenant/pair/exchange',{code:challenge,confirm:'yes'},pairCookie);assert.equal(response.status,303);
    const tenant=response.headers.getSetCookie().find(s=>s.startsWith(TENANT_COOKIE+'=')).split(';')[0];
    const get=()=>fetch(url+'/tenant/session/status',{headers:{cookie:tenant}});
    assert.deepEqual(await (await get()).json(),{status:'verified',role:'owner'});
    assert.equal((await post('/tenant/pair/exchange',{code:challenge,confirm:'yes'},pairCookie)).status,403);
    assert.equal((await post('/tenant/session/logout',{intent:'logout'},tenant)).status,303);
    assert.equal((await get()).status,401);
   }finally{await new Promise(r=>server.close(r));}

  }finally{
   await ordinary.end();
   await p.query('REVOKE ALL ON agent_tenant.login_challenges,agent_tenant.browser_sessions,agent_tenant.workspaces,agent_tenant.memberships,agent_tenant.workspace_preferences FROM '+role).catch(()=>{});
   await p.query('REVOKE USAGE ON SCHEMA agent_tenant FROM '+role).catch(()=>{});
   await p.query('DROP ROLE IF EXISTS '+role).catch(()=>{});
  }
 }
 // Append-only tenant workflow definitions, proposals and approvals. Same
 // resource UUID can exist in two tenants; the composite FK cannot cross them.
 {
  const {createTenantWorkflowStore,assertTenantWorkflowRuntime}=await import('../src/services/tenant-workflows.js');
  const {randomBytes}=await import('node:crypto');const {default:pg}=await import('pg');
  const a=randomUUID(),b=randomUUID(),ownerA=randomUUID(),ownerB=randomUUID(),adminA=randomUUID(),operatorA=randomUUID(),viewerA=randomUUID(),template=randomUUID(),run=randomUUID(),otherTemplate=randomUUID();
  const role='tenant_workflow_lab_'+randomUUID().replaceAll('-','');
  const local=new URL(raw);local.username=role;local.password=randomBytes(32).toString('hex');
  const ordinary=new pg.Pool({connectionString:local.toString(),ssl:false,max:2});
  const w=(workspaceId,principalId)=>({workspaceId,principalId});
  const first=['database','release_evidence'],second=['database','recorded_diagnostics'];
  try{
   await p.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+local.password+"'");
   await p.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
   await p.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+role);
   await p.query('GRANT SELECT,INSERT ON agent_tenant.workflow_templates,agent_tenant.workflow_revisions,agent_tenant.workflow_proposals,agent_tenant.workflow_approvals TO '+role);
   await p.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active'),($2,'active')",[a,b]);
   await p.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$3,'owner','active'),($2,$4,'owner','active'),($1,$5,'admin','active'),($1,$6,'operator','active'),($1,$7,'viewer','active')",[a,b,ownerA,ownerB,adminA,operatorA,viewerA]);
   const store=createTenantWorkflowStore(ordinary);
   await assert.rejects(createTenantWorkflowStore(p).list(w(a,ownerA)),/privilege check failed/);
   assert.deepEqual(await store.list(w(b,ownerA)),{status:'denied'});
   assert.deepEqual(await store.createTemplate(w(a,operatorA),template,first),{status:'denied'});
   assert.deepEqual(await store.createTemplate(w(a,viewerA),template,first),{status:'denied'});
   assert.deepEqual(await store.createTemplate(w(a,adminA),template,first),{status:'created',revision:1});
   assert.deepEqual(await store.createTemplate(w(b,ownerB),template,second),{status:'created',revision:1});
   assert.deepEqual(await store.createTemplate(w(b,ownerB),otherTemplate,second),{status:'created',revision:1});
   const edits=await Promise.all(Array.from({length:8},()=>store.appendRevision(w(a,adminA),template,1,second)));
   assert.equal(edits.filter(x=>x.status==='created').length,1);
   assert.equal(edits.filter(x=>x.status==='conflict').length,7);
   assert.deepEqual(await store.propose(w(a,viewerA),run,template,1),{status:'denied'});
   assert.deepEqual(await store.propose(w(a,operatorA),run,otherTemplate,1),{status:'conflict'});
   assert.deepEqual(await store.propose(w(a,operatorA),run,template,1),{status:'proposed'});
   assert.deepEqual(await store.propose(w(b,ownerB),run,template,1),{status:'proposed'});
   assert.deepEqual(await store.approve(w(a,adminA),run),{status:'denied'});
   assert.deepEqual(await store.approve(w(b,ownerB),run),{status:'conflict'});
   const approves=await Promise.all(Array.from({length:8},()=>store.approve(w(a,ownerA),run)));
   assert.equal(approves.filter(x=>x.status==='approved').length,1);
   assert.equal(approves.filter(x=>x.status==='conflict').length,7);
   const aa=await store.list(w(a,viewerA)),bb=await store.list(w(b,ownerB));
   assert.deepEqual(aa.templates[0].steps,second);
   assert.deepEqual(aa.proposals[0].steps,first);assert.equal(aa.proposals[0].state,'approval_recorded');
   assert.deepEqual(bb.proposals[0].steps,second);assert.equal(bb.proposals[0].state,'proposed');
   assert.equal((await ordinary.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_proposals')).rows[0].n,0);
   // RLS does not trust an extra broad permissive policy and composite FK
   // refuses references to a definition in a different workspace.
   await p.query('CREATE POLICY workflow_lab_permissive ON agent_tenant.workflow_proposals FOR ALL USING(true) WITH CHECK(true)');
   const c=await ordinary.connect();
   try{
    await c.query('BEGIN');
    await c.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[a,operatorA]);
    assert.equal((await c.query('SELECT * FROM agent_tenant.workflow_proposals WHERE workspace_id=$1',[b])).rowCount,0);
    await assert.rejects(c.query('INSERT INTO agent_tenant.workflow_proposals(workspace_id,run_id,slot,template_id,revision,requested_by) VALUES($1,$2,2,$3,1,$4)',[a,randomUUID(),otherTemplate,operatorA]),e=>e.code==='23503');
    await c.query('ROLLBACK');
    await c.query('BEGIN');
    await c.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[a,operatorA]);
    await assert.rejects(c.query('INSERT INTO agent_tenant.workflow_proposals(workspace_id,run_id,slot,template_id,revision,requested_by) VALUES($1,$2,2,$3,1,$4)',[b,randomUUID(),template,ownerB]),e=>e.code==='42501');
   }finally{await c.query('ROLLBACK').catch(()=>{});c.release();}
   await p.query('DROP POLICY workflow_lab_permissive ON agent_tenant.workflow_proposals');
   await p.query('GRANT UPDATE ON agent_tenant.workflow_revisions TO '+role);
   await assert.rejects(store.list(w(a,ownerA)),/privilege check failed/);
   await p.query('REVOKE UPDATE ON agent_tenant.workflow_revisions FROM '+role);
   for(let i=0;i<9;i++)assert.equal((await store.createTemplate(w(a,adminA),randomUUID(),first)).status,'created');
   assert.deepEqual(await store.createTemplate(w(a,ownerA),randomUUID(),first),{status:'conflict'});
   assert.equal((await store.createTemplate(w(b,ownerB),randomUUID(),first)).status,'created');
   await p.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[a,operatorA]);
   assert.deepEqual(await store.propose(w(a,operatorA),randomUUID(),template,1),{status:'denied'});
   await p.query("UPDATE agent_tenant.workspaces SET state='suspended' WHERE id=$1",[b]);
   assert.deepEqual(await store.list(w(b,ownerB)),{status:'denied'});
   const check=await ordinary.connect();try{await assertTenantWorkflowRuntime(check);}finally{check.release();}
  }finally{
   await ordinary.end();
   await p.query('REVOKE ALL ON agent_tenant.workspaces,agent_tenant.memberships,agent_tenant.workflow_templates,agent_tenant.workflow_revisions,agent_tenant.workflow_proposals,agent_tenant.workflow_approvals FROM '+role).catch(()=>{});
   await p.query('REVOKE USAGE ON SCHEMA agent_tenant FROM '+role).catch(()=>{});
   await p.query('DROP ROLE IF EXISTS '+role).catch(()=>{});
  }
 }
 // Provider binding metadata and signed release evidence; no tokens or
 // actual provider interactions. The repository IDs match existing fixtures.
 {
  const {createTenantProviderStore,verifiedSlackBindingProof,verifiedGithubBindingProof,assertTenantProviderRuntime}=await import('../src/services/tenant-provider-evidence.js');
  const {verifiedSlackCommandIdentity}=await import('../src/services/slack-tenant-identity.js');
  const {RELEASE_REPOSITORY}=await import('../src/services/github-release-events.js');
  const {randomBytes,createHmac}=await import('node:crypto');const {default:pg}=await import('pg');
  const fixture=(team,actor)=>{
   const env={SLACK_PRIVATE_CHANNEL_ID:'CPROVIDERFIXTURE',SLACK_OPERATOR_IDS:actor,SLACK_APP_ID:'APROVIDERFIXTURE'};
   const command={command:'/analyze',team_id:team,user_id:actor,channel_id:env.SLACK_PRIVATE_CHANNEL_ID,api_app_id:env.SLACK_APP_ID};
   const context={teamId:team,userId:actor,botId:'BPROVIDERFIXTURE',botUserId:'UPROVIDERBOT',isEnterpriseInstall:false};
   const auth={ok:true,team_id:team,user_id:context.botUserId,bot_id:context.botId};
   const channel={ok:true,channel:{id:command.channel_id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
   return {command,context,auth,channel,env};
  };
  const a=fixture('TPROVIDERFIXTUREA','UOWNERFIXTURE'),b=fixture('TPROVIDERFIXTUREB','UOWNERFIXTURE'),admin=fixture('TPROVIDERFIXTUREA','UADMINFIXTURE'),viewer=fixture('TPROVIDERFIXTUREA','UVIEWERFIXTURE');
  const identity=f=>verifiedSlackCommandIdentity(f.command,f.context,f.auth,f.channel,f.env);
  const slack=f=>verifiedSlackBindingProof(f.command,f.context,f.auth,f.channel,f.env);
  const x=identity(a),y=identity(b),adm=identity(admin),view=identity(viewer),bind=randomUUID(),slackId=randomUUID();
  const secret=randomBytes(32).toString('base64url');
  const iso=n=>new Date(n).toISOString().slice(0,19)+'Z',repo={id:1286910164,full_name:RELEASE_REPOSITORY,private:false};
  const payload=()=>({action:'completed',repository:repo,workflow:{id:464368925,path:'.github/workflows/ci.yml'},workflow_run:{id:90201,workflow_id:464368925,name:'Engineering verification',head_branch:'main',event:'push',status:'completed',repository:repo,head_repository:repo,run_attempt:1,head_sha:'b'.repeat(40),conclusion:'success',created_at:iso(Date.now()-6000),updated_at:iso(Date.now()-1000)}});
  const proof=(f,body=payload(),delivery=randomUUID())=>{const raw=Buffer.from(JSON.stringify(body));const sig='sha256='+createHmac('sha256',secret).update(raw).digest('hex');return verifiedGithubBindingProof(identity(f),raw,secret,sig,'workflow_run',delivery);};
  const role='tenant_provider_lab_'+randomUUID().replaceAll('-','');
  const local=new URL(raw);local.username=role;local.password=randomBytes(32).toString('hex');
  const ordinary=new pg.Pool({connectionString:local.toString(),ssl:false,max:2});
  try{
   await p.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+local.password+"'");
   await p.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
   await p.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+role);
   await p.query('GRANT SELECT,INSERT ON agent_tenant.provider_bindings,agent_tenant.provider_binding_revocations,agent_tenant.provider_release_evidence TO '+role);
   await p.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active'),($2,'active')",[x.workspaceId,y.workspaceId]);
   await p.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$3,'owner','active'),($2,$4,'owner','active'),($1,$5,'admin','active'),($1,$6,'viewer','active')",[x.workspaceId,y.workspaceId,x.principalId,y.principalId,adm.principalId,view.principalId]);
   const store=createTenantProviderStore(ordinary);
   await assert.rejects(createTenantProviderStore(p).list(x),/privilege check failed/);
   const mismatch={...a,command:{...a.command,api_app_id:'AOTHERFIXTURE'}};
   assert.equal(slack(mismatch),null);
   const s=slack(a);assert.ok(s);
   assert.deepEqual(await store.stage({...s},slackId),{status:'denied'});
   assert.deepEqual(await store.stage(slack(admin),slackId),{status:'denied'});
   assert.deepEqual(await store.stage(s,slackId),{status:'quarantined'});
   assert.deepEqual(await store.stage(s,randomUUID()),{status:'denied'});
   assert.deepEqual(await store.stage(slack(b),slackId),{status:'quarantined'});
   assert.deepEqual(await store.list(view),{status:'denied'});
   const staged=await Promise.all(Array.from({length:6},()=>store.stage(proof(a),bind)));
   assert.equal(staged.filter(r=>r.status==='quarantined').length,1);
   assert.equal(staged.filter(r=>r.status==='conflict').length,5);
   assert.deepEqual(await store.stage(proof(b),bind),{status:'conflict'});
   assert.deepEqual(await store.recordGithub(proof(b),bind),{status:'conflict'});
   const results=await Promise.all(Array.from({length:6},()=>store.recordGithub(proof(a),bind)));
   assert.equal(results.filter(r=>r.status==='stored').length,1);
   assert.equal(results.filter(r=>r.status==='duplicate').length,5);
   const changed=payload();changed.workflow_run.conclusion='failure';
   assert.deepEqual(await store.recordGithub(proof(a,changed),bind),{status:'conflict'});
   const listed=await store.list(adm),other=await store.list(y);
   assert.equal(listed.bindings.length,2);assert.equal(listed.evidence.length,1);assert.equal(listed.bindings.every(r=>r.state==='quarantined'),true);
   assert.equal(other.bindings.length,1);assert.equal(other.evidence.length,0);
   assert.deepEqual(await store.revoke(adm,bind),{status:'denied'});
   assert.deepEqual(await store.revoke(y,bind),{status:'conflict'});
   assert.deepEqual(await store.revoke(x,bind),{status:'revoked'});
   assert.deepEqual(await store.recordGithub(proof(a),bind),{status:'conflict'});
   assert.deepEqual(await store.stage(proof(b),randomUUID()),{status:'conflict'});
   assert.equal((await store.list(x)).bindings.find(r=>r.binding_id===bind).state,'revoked');
   assert.equal((await ordinary.query('SELECT count(*)::int AS n FROM agent_tenant.provider_bindings')).rows[0].n,0);
   const c=await ordinary.connect();
   try{
    await c.query('BEGIN');
    await c.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[x.workspaceId,x.principalId]);
    assert.equal((await c.query('SELECT * FROM agent_tenant.provider_bindings WHERE workspace_id=$1',[y.workspaceId])).rowCount,0);
    await assert.rejects(c.query("INSERT INTO agent_tenant.provider_binding_revocations(workspace_id,binding_id,revoked_by) VALUES($1,$2,$3)",[y.workspaceId,slackId,y.principalId]),e=>e.code==='42501');
   }finally{await c.query('ROLLBACK').catch(()=>{});c.release();}
   await p.query('GRANT SELECT ON agent_tenant.browser_sessions TO '+role);
   await assert.rejects(store.list(x),/privilege check failed/);
   await p.query('REVOKE SELECT ON agent_tenant.browser_sessions FROM '+role);
   await p.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[x.workspaceId,x.principalId]);
   assert.deepEqual(await store.stage(slack(a),randomUUID()),{status:'denied'});
   await p.query("UPDATE agent_tenant.workspaces SET state='suspended' WHERE id=$1",[y.workspaceId]);
   assert.deepEqual(await store.list(y),{status:'denied'});
   const check=await ordinary.connect();try{await assertTenantProviderRuntime(check);}finally{check.release();}
  }finally{
   await ordinary.end();await p.query('REVOKE ALL ON agent_tenant.workspaces,agent_tenant.memberships,agent_tenant.provider_bindings,agent_tenant.provider_binding_revocations,agent_tenant.provider_release_evidence,agent_tenant.browser_sessions FROM '+role).catch(()=>{});
   await p.query('REVOKE USAGE ON SCHEMA agent_tenant FROM '+role).catch(()=>{});
   await p.query('DROP ROLE IF EXISTS '+role).catch(()=>{});
  }
 }
 // Integrated tenant data API with four distinct ordinary database pools,
 // real session proof and identical workflow IDs in two fictional workspaces.
 {
  const {createTenantSessionStore}=await import('../src/services/tenant-sessions.js');
  const {createTenantPreferenceStore}=await import('../src/services/tenant-preferences.js');
  const {createTenantWorkflowStore}=await import('../src/services/tenant-workflows.js');
  const {createTenantProviderStore,assertTenantProviderRuntime}=await import('../src/services/tenant-provider-evidence.js');
  const {createTenantPairingController,pairingConfiguration,TENANT_COOKIE}=await import('../src/services/tenant-pairing.js');
  const {registerTenantDataRoutes}=await import('../src/services/tenant-data.js');
  const {verifiedSlackCommandIdentity}=await import('../src/services/slack-tenant-identity.js');
  const {randomBytes}=await import('node:crypto');const {default:pg}=await import('pg');
  const random=()=>randomBytes(32).toString('base64url'),env={TENANT_DATA_ENABLED:'true',TENANT_PAIRING_ENABLED:'true',TENANT_PAIRING_TEAM_ID:'TDATAFIXTUREA',TENANT_PAIRING_OWNER_SLACK_ID:'UDATAFIXTURE',TENANT_PAIRING_APP_ID:'ADATAFIXTURE',SLACK_PRIVATE_CHANNEL_ID:'CDATAFIXTURE',SLACK_OPERATOR_IDS:'UDATAFIXTURE',DASHBOARD_ORIGIN:'https://agent.example.invalid'};
  const sdk=(team)=>{
   const command={command:'/analyze',team_id:team,user_id:env.TENANT_PAIRING_OWNER_SLACK_ID,api_app_id:env.TENANT_PAIRING_APP_ID,channel_id:env.SLACK_PRIVATE_CHANNEL_ID};
   const context={teamId:team,userId:command.user_id,botId:'BDATAFIXTURE',botUserId:'UDATABOT',isEnterpriseInstall:false};
   const auth={ok:true,team_id:team,user_id:context.botUserId,bot_id:context.botId};
   const channel={ok:true,channel:{id:command.channel_id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
   return verifiedSlackCommandIdentity(command,context,auth,channel,env);
  };
  const a=sdk(env.TENANT_PAIRING_TEAM_ID),b=sdk('TDATAFIXTUREB'),template=randomUUID(),run=randomUUID();
  const roleSpecs=[
   ['session','SELECT,INSERT,UPDATE','agent_tenant.login_challenges,agent_tenant.browser_sessions'],
   ['pref','SELECT,INSERT,UPDATE','agent_tenant.workspace_preferences'],
   ['flow','SELECT,INSERT','agent_tenant.workflow_templates,agent_tenant.workflow_revisions,agent_tenant.workflow_proposals,agent_tenant.workflow_approvals'],
   ['provider','SELECT','agent_tenant.provider_bindings,agent_tenant.provider_binding_revocations,agent_tenant.provider_release_evidence']
  ];
  const roles=[];
  try{
   for(const [key,grants,tables] of roleSpecs){
    const name='tenant_data_'+key+'_'+randomUUID().replaceAll('-','');
    const u=new URL(raw);u.username=name;u.password=random();
    await p.query('CREATE ROLE '+name+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+u.password+"'");
    const pool=new pg.Pool({connectionString:u.toString(),ssl:false,max:2});roles.push({key,name,pool,tables});
    await p.query('GRANT USAGE ON SCHEMA agent_tenant TO '+name);
    await p.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+name);
    await p.query('GRANT '+grants+' ON '+tables+' TO '+name);
   }
   const pools=Object.fromEntries(roles.map(r=>[r.key,r.pool]));
   const sessions=createTenantSessionStore(pools.session),prefs=createTenantPreferenceStore(pools.pref),flows=createTenantWorkflowStore(pools.flow),providers=createTenantProviderStore(pools.provider,{readOnly:true});
   await p.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active'),($2,'active')",[a.workspaceId,b.workspaceId]);
   await p.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$3,'owner','active'),($2,$4,'owner','active')",[a.workspaceId,b.workspaceId,a.principalId,b.principalId]);
   const binder=random(),proof=await sessions.issueChallenge(a,binder),token=(await sessions.exchange(proof.code,binder,{expectedIdentity:a,ownerOnly:true})).token;
   assert.ok(token);
   assert.equal((await prefs.save(b,{observationMinutes:15,density:'compact'},null)).status,'saved');
   assert.equal((await flows.createTemplate(b,template,['database','recorded_diagnostics'])).status,'created');
   // Only fictional metadata, inserted under the disposable administrator.
   await p.query("INSERT INTO agent_tenant.provider_bindings(workspace_id,binding_id,slot,provider,account_id,resource_id,proof_kind,registered_by) VALUES($1,$2,1,'slack','TDATAFIXTUREB','ADATAFIXTURE','sdk_team',$3)",[b.workspaceId,randomUUID(),b.principalId]);
   const providerClient=await pools.provider.connect();
   try{await assertTenantProviderRuntime(providerClient,{readOnly:true});await assert.rejects(assertTenantProviderRuntime(providerClient),/privilege check failed/);}
   finally{providerClient.release();}
   const agent={ready:true,privateChannelVerified:true,slackConnected:true,tenantPairingRuntime:{verified:true,config:pairingConfiguration(env),store:sessions},tenantDataRuntimes:{preferences:{verified:true,store:prefs},workflows:{verified:true,store:flows},providers:{verified:true,store:providers}}};
   agent.tenantPairingController=createTenantPairingController(agent,env);
   const testApp=express();registerTenantDataRoutes(testApp,agent,env);
   const server=testApp.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
   try{
    const url='http://127.0.0.1:'+server.address().port,cookie=TENANT_COOKIE+'='+token;
    const get=path=>fetch(url+path,{headers:{cookie}});
    const post=(path,body)=>fetch(url+path,{method:'POST',headers:{cookie,origin:env.DASHBOARD_ORIGIN,'content-type':'application/json'},body:JSON.stringify(body)});
    assert.deepEqual((await (await get('/tenant/data/preferences')).json()).preferences,{observationMinutes:60,density:'comfortable',version:null});
    assert.equal((await post('/tenant/data/preferences',{observationMinutes:60,density:'compact',expectedVersion:null})).status,200);
    assert.equal((await post('/tenant/data/preferences',{observationMinutes:15,density:'comfortable',expectedVersion:null})).status,409);
    assert.deepEqual((await prefs.read(b)).preferences,{observationMinutes:15,density:'compact',version:0});
    assert.deepEqual((await (await get('/tenant/data/workflows')).json()).templates,[]);
    assert.equal((await post('/tenant/data/workflows/templates',{templateId:template,steps:['database','release_evidence']})).status,201);
    assert.equal((await post('/tenant/data/workflows/proposals',{runId:run,templateId:template,revision:1})).status,201);
    assert.equal((await post('/tenant/data/workflows/revisions',{templateId:template,expectedRevision:1,steps:['database']})).status,201);
    const listed=await (await get('/tenant/data/workflows')).json();assert.deepEqual(listed.templates[0].steps,['database']);assert.deepEqual(listed.proposals[0].steps,['database','release_evidence']);
    assert.deepEqual((await flows.list(b)).templates[0].steps,['database','recorded_diagnostics']);
    assert.deepEqual((await (await get('/tenant/data/providers')).json()).bindings,[]);
    assert.equal((await providers.list(b)).bindings.length,1);
    const html=await (await get('/tenant/data')).text();assert.match(html,/Workspace operations/);assert.doesNotMatch(html,/TDATAFIXTUREB/);
    await p.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[a.workspaceId,a.principalId]);
    assert.equal((await get('/tenant/data/preferences')).status,401);
    assert.equal((await post('/tenant/data/workflows/templates',{templateId:randomUUID(),steps:['database']})).status,401);
   }finally{await new Promise(r=>server.close(r));}
  }finally{
   for(const r of roles){await r.pool.end();await p.query('REVOKE ALL ON agent_tenant.workspaces,agent_tenant.memberships,'+r.tables+' FROM '+r.name).catch(()=>{});await p.query('REVOKE USAGE ON SCHEMA agent_tenant FROM '+r.name).catch(()=>{});await p.query('DROP ROLE IF EXISTS '+r.name).catch(()=>{});}
  }
 }
 // Signed GitHub evidence store: all fixtures are fictional and local.
 {
  const {createGithubReleaseStore,readGithubReleaseEvidence}=await import('../src/services/github-release-events.js');
  const {randomBytes}=await import('node:crypto');
  const pScope=randomBytes(32).toString('hex'),qScope=randomBytes(32).toString('hex');
  const store=createGithubReleaseStore(p),at=new Date(Date.now()-5000).toISOString().slice(0,19)+'Z';
  const record={deliveryId:randomUUID(),runId:80001,attempt:1,sha:'a'.repeat(40),conclusion:'success',updatedAt:at};
  const counts=await Promise.all(Array.from({length:8},()=>store.record(pScope,record)));
  assert.equal(counts.filter(x=>x==='stored').length,1);assert.equal(counts.filter(x=>x==='duplicate').length,7);
  assert.equal(await store.record(pScope,{...record,deliveryId:randomUUID()}),'duplicate');
  assert.equal(await store.record(pScope,{...record,deliveryId:randomUUID(),conclusion:'failure'}),'conflict');
  assert.equal(await store.record(pScope,{...record,runId:80002}),'conflict');
  assert.equal(await store.record(qScope,{...record,deliveryId:randomUUID()}),'capacity_or_conflict');
  assert.equal(await store.record(pScope,{...record,deliveryId:randomUUID(),attempt:2,conclusion:'failure'}),'stored');
  assert.equal(await store.record(qScope,{...record,deliveryId:randomUUID(),runId:80003}),'stored');
  assert.equal(await store.record(pScope,{...record,deliveryId:randomUUID(),runId:80004,updatedAt:new Date(Date.now()-25*3600000).toISOString().slice(0,19)+'Z'}),'invalid');
  const evidence=async scope=>{
   const c=await p.connect();
   try{await c.query('BEGIN READ ONLY');const r=await readGithubReleaseEvidence(c,scope);await c.query('COMMIT');return r;}
   finally{await c.query('ROLLBACK').catch(()=>{});c.release();}
  };
  const a=await evidence(pScope),b=await evidence(qScope);
  assert.equal(a.length,2);assert.deepEqual(a.map(x=>x.attempt),[2,1]);assert.equal(b.length,1);assert.equal(b[0].runId,80003);
  assert.doesNotMatch(JSON.stringify(a),/deliveryId|namespace/);
  const role='release_lab_'+randomUUID().replaceAll('-','');const c=await p.connect();
  try{
   await c.query('CREATE ROLE '+role+' NOLOGIN NOSUPERUSER NOBYPASSRLS');
   await c.query('GRANT USAGE ON SCHEMA public TO '+role);
   await c.query('GRANT SELECT,INSERT,DELETE ON public.github_release_events TO '+role);
   await c.query('SET ROLE '+role);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.github_release_events')).rows[0].n,0);
   await c.query('BEGIN');
   await c.query("SELECT set_config('slack_agent.github_release_namespace',$1,true)",[pScope]);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.github_release_events')).rows[0].n,2);
   assert.equal((await c.query('DELETE FROM public.github_release_events WHERE namespace=$1',[qScope])).rowCount,0);
   await assert.rejects(c.query("INSERT INTO public.github_release_events(slot,namespace,delivery_id,run_id,attempt,head_sha,conclusion,updated_at) VALUES(400,$1,$2,90000,1,$3,'success',now())",[qScope,randomUUID(),'b'.repeat(40)]),e=>e.code==='42501');
   await c.query('ROLLBACK');
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.github_release_events')).rows[0].n,0);
  }finally{
   await c.query('ROLLBACK').catch(()=>{});await c.query('RESET ROLE').catch(()=>{});
   await c.query('REVOKE ALL ON public.github_release_events FROM '+role).catch(()=>{});
   await c.query('REVOKE USAGE ON SCHEMA public FROM '+role).catch(()=>{});
   await c.query('DROP ROLE IF EXISTS '+role).catch(()=>{});c.release();
  }
  // A global slot cap cannot be bypassed by changing namespace or delivery ID.
  await p.query(`INSERT INTO public.github_release_events(slot,namespace,delivery_id,run_id,attempt,head_sha,conclusion,updated_at)
   SELECT n,$1,md5('release-fixture-'||n)::uuid,100000+n,1,$2,'success',clock_timestamp()
   FROM generate_series(1,500) n WHERE NOT EXISTS(SELECT 1 FROM public.github_release_events e WHERE e.slot=n)`,[pScope,'b'.repeat(40)]);
  assert.equal((await p.query('SELECT count(*)::int AS n FROM public.github_release_events')).rows[0].n,500);
  const newEvent={...record,deliveryId:randomUUID(),runId:80005};
  assert.equal(await store.record(qScope,newEvent),'capacity_or_conflict');
  assert.equal(await store.record(pScope,record),'duplicate');
  // Only expired dedicated evidence is pruned, never a fresh replay fence.
  await p.query("UPDATE public.github_release_events SET updated_at=clock_timestamp()-INTERVAL '8 days' WHERE slot=500");
  assert.equal(await store.record(qScope,newEvent),'stored');
  assert.equal((await p.query('SELECT count(*)::int AS n FROM public.github_release_events')).rows[0].n,500);
  assert.equal((await evidence(qScope)).length,2);
  assert.equal((await p.query('SELECT count(*)::int AS n FROM public.member_analyses')).rows[0].n,1);
 }
 // Durable workflow state machine with actual scoped SQL, fencing and
 // recovery. No provider requests or production records are used.
 {
  const {createWorkflowStore,executeWorkflow,WORKFLOW_STEPS,evaluateWorkflowStep}=await import('../src/services/workflow-engine.js');
  const {randomBytes}=await import('node:crypto');
  const a=randomBytes(32).toString('hex'),b=randomBytes(32).toString('hex'),store=createWorkflowStore(p);
  const id=randomUUID(),proposal={id,steps:[...WORKFLOW_STEPS],dueAt:null};
  assert.deepEqual(await store.get(a,id),null);assert.equal((await store.propose(a,{...proposal,steps:['database','unsafe']})).status,'invalid');
  const created=await Promise.all(Array.from({length:8},()=>store.propose(a,proposal)));
  assert.equal(created.filter(x=>x.status==='created').length,1);assert.equal(created.filter(x=>x.status==='existing').length,7);
  assert.equal((await store.propose(a,{...proposal,steps:['database']})).status,'conflict');
  assert.equal((await store.propose(b,proposal)).status,'capacity_or_conflict');
  assert.equal(await store.get(b,id),null);assert.equal((await store.transition(b,id,0,'approve')).status,'conflict');
  assert.equal(await store.claim(a,id,0),null);
  const approvals=await Promise.all(Array.from({length:5},()=>store.transition(a,id,0,'approve')));
  assert.equal(approvals.filter(x=>x.status==='changed').length,1);assert.equal((await store.get(a,id)).state,'approved');
  assert.equal(await store.claim(a,id,1),null);assert.equal((await store.transition(a,id,0,'confirm')).status,'conflict');
  assert.equal((await store.transition(a,id,1,'confirm')).status,'changed');
  const claimed=await Promise.all(Array.from({length:8},()=>store.claim(a,id,2)));
  const first=claimed.find(Boolean);assert.equal(claimed.filter(Boolean).length,1);assert.equal(first.step,'database');assert.equal(first.attempt,1);
  assert.equal(await store.settle(b,first,'passed'),false);assert.equal(await store.settle(a,{...first,token:randomUUID()},'passed'),false);
  assert.equal(await store.settle(a,first,'failure'),false);
  await p.query("UPDATE public.workspace_workflow_runs SET lease_until=clock_timestamp()-INTERVAL '1 second' WHERE run_id=$1",[id]);
  assert.equal((await store.get(a,id)).state,'recoverable');assert.equal(await store.claim(a,id,2),null);
  const recovered=await store.claim(a,id,3);assert.ok(recovered);assert.equal(recovered.attempt,2);
  assert.equal(await store.settle(a,first,'passed'),false);
  assert.equal(await store.settle(a,recovered,await evaluateWorkflowStep({pool:p},a,'database',{})),true);
  const partial=await store.get(a,id);assert.equal(partial.currentStep,1);assert.deepEqual(partial.results,['passed']);
  const done=await executeWorkflow(store,{pool:p},a,id,partial.version,{env:{},scopeNow:()=>a});
  assert.equal(done.run.state,'completed');assert.deepEqual(done.run.results,['passed','not_configured','none']);assert.equal(done.run.totalAttempts,4);
  assert.equal((await executeWorkflow(store,{pool:p},a,id,partial.version,{env:{},scopeNow:()=>a})).status,'conflict');
  assert.doesNotMatch(JSON.stringify(await store.list(a)),/claim_token|claimToken|namespace|lease_until/);
  assert.deepEqual(await store.list(b),[]);
  // Future due time cannot claim early; fixture-only clock advancement.
  const scheduled=randomUUID(),future=new Date(Date.now()+3600000).toISOString();
  assert.equal((await store.propose(a,{id:scheduled,steps:['database'],dueAt:future})).status,'created');
  await store.transition(a,scheduled,0,'approve');await store.transition(a,scheduled,1,'confirm');
  assert.equal((await store.get(a,scheduled)).due,false);assert.equal(await store.claim(a,scheduled,2),null);
  await p.query("UPDATE public.workspace_workflow_runs SET due_at=created_at,requested_due_at=created_at,expires_at=created_at+INTERVAL '24 hours' WHERE run_id=$1",[scheduled]);
  const attempt1=await store.claim(a,scheduled,2);assert.ok(attempt1);
  assert.equal(await store.settle(a,attempt1,null),true);let run=await store.get(a,scheduled);assert.equal(run.state,'queued');assert.equal(run.stepAttempts,1);
  const attempt2=await store.claim(a,scheduled,run.version);assert.ok(attempt2);
  assert.equal(await store.settle(a,attempt2,null),true);run=await store.get(a,scheduled);assert.equal(run.state,'failed');assert.equal(run.totalAttempts,2);assert.equal(await store.claim(a,scheduled,run.version),null);
  // An expired second lease yields a terminal effective failure, no third claim.
  const crash=randomUUID();await store.propose(a,{id:crash,steps:['database'],dueAt:null});await store.transition(a,crash,0,'approve');await store.transition(a,crash,1,'confirm');
  const c1=await store.claim(a,crash,2);await store.settle(a,c1,null);const c2=await store.claim(a,crash,4);assert.ok(c2);
  await p.query("UPDATE public.workspace_workflow_runs SET lease_until=clock_timestamp()-INTERVAL '1 second' WHERE run_id=$1",[crash]);
  assert.equal((await store.get(a,crash)).state,'failed');assert.equal(await store.claim(a,crash,5),null);assert.equal(await store.settle(a,c2,'passed'),false);
  const cancel=randomUUID();await store.propose(a,{id:cancel,steps:['database'],dueAt:null});await store.transition(a,cancel,0,'cancel');assert.equal((await p.query('SELECT state FROM public.workspace_workflow_runs WHERE run_id=$1',[crash])).rows[0].state,'failed');assert.equal((await store.get(a,cancel)).state,'cancelled');assert.equal(await store.claim(a,cancel,1),null);
  // Real non-bypass RLS verifies missing context and scope mismatch.
  const role='workflow_lab_'+randomUUID().replaceAll('-',''),c=await p.connect();
  try{
   await c.query('CREATE ROLE '+role+' NOLOGIN NOSUPERUSER NOBYPASSRLS');
   await c.query('GRANT USAGE ON SCHEMA public TO '+role);await c.query('GRANT SELECT,UPDATE ON public.workspace_workflow_runs TO '+role);
   await c.query('SET ROLE '+role);assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_workflow_runs')).rows[0].n,0);
   await c.query('BEGIN');await c.query("SELECT set_config('slack_agent.workflow_namespace',$1,true)",[b]);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_workflow_runs')).rows[0].n,0);
   assert.equal((await c.query("UPDATE public.workspace_workflow_runs SET version=version+1 WHERE run_id=$1",[id])).rowCount,0);await c.query('ROLLBACK');
   await c.query('BEGIN');await c.query("SELECT set_config('slack_agent.workflow_namespace',$1,true)",[a]);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_workflow_runs')).rows[0].n,4);await c.query('COMMIT');
  }finally{await c.query('ROLLBACK').catch(()=>{});await c.query('RESET ROLE').catch(()=>{});await c.query('REVOKE ALL ON public.workspace_workflow_runs FROM '+role).catch(()=>{});await c.query('REVOKE USAGE ON SCHEMA public FROM '+role).catch(()=>{});await c.query('DROP ROLE IF EXISTS '+role).catch(()=>{});c.release();}
  const capped=await Promise.all(Array.from({length:12},()=>store.propose(b,{id:randomUUID(),steps:['database'],dueAt:null})));
  assert.equal(capped.filter(x=>x.status==='created').length,10);assert.equal(capped.filter(x=>x.status==='capacity').length,2);
  assert.equal((await store.list(b)).length,10);assert.equal((await p.query('SELECT count(*)::int AS n FROM public.member_analyses')).rows[0].n,1);
 }
 // Reusable visual workflow templates are isolated and versioned; saved
 // designs never rewrite existing approved/run definitions.
 {
  const {createWorkflowTemplateStore}=await import('../src/services/workflow-templates.js');
  const {createWorkflowStore,executeWorkflow}=await import('../src/services/workflow-engine.js');
  const {randomBytes}=await import('node:crypto');
  const a=randomBytes(32).toString('hex'),b=randomBytes(32).toString('hex'),store=createWorkflowTemplateStore(p),runs=createWorkflowStore(p);
  const id=randomUUID(),steps=['database','recorded_diagnostics','release_evidence'],first={id,expectedVersion:null,steps};
  const saved=await Promise.all(Array.from({length:5},()=>store.save(a,first)));
  assert.equal(saved.filter(r=>r.status==='created').length,1);assert.equal(saved.filter(r=>r.status==='existing').length,4);
  const original=(await store.list(a))[0];assert.deepEqual(original.steps,steps);assert.equal(original.version,0);
  assert.equal((await store.save(a,{...first,steps:['database']})).status,'conflict');
  assert.equal((await store.save(b,first)).status,'capacity_or_conflict');assert.deepEqual(await store.list(b),[]);
  assert.equal((await store.save(b,{id,expectedVersion:0,steps:['database']})).status,'conflict');
  const runId=randomUUID();await runs.propose(a,{id:runId,steps:original.steps,dueAt:null});
  const edits=await Promise.all([store.save(a,{id,expectedVersion:0,steps:['database']}),store.save(a,{id,expectedVersion:0,steps:['database','release_evidence']})]);
  assert.equal(edits.filter(r=>r.status==='updated').length,1);assert.equal(edits.filter(r=>r.status==='conflict').length,1);
  assert.equal((await store.list(a))[0].version,1);assert.deepEqual((await runs.get(a,runId)).steps,steps);
  assert.equal((await store.archive(b,{id,expectedVersion:1})).status,'conflict');
  assert.equal((await store.archive(a,{id,expectedVersion:0})).status,'conflict');
  assert.equal((await store.archive(a,{id,expectedVersion:1})).status,'archived');assert.deepEqual(await store.list(a),[]);
  assert.equal((await store.save(a,{id,expectedVersion:2,steps:['database']})).status,'conflict');
  await runs.transition(a,runId,0,'approve');await runs.transition(a,runId,1,'confirm');
  const actualOrder=[];const executed=await executeWorkflow(runs,{pool:p},a,runId,2,{scopeNow:()=>a,evaluate:async step=>{actualOrder.push(step);return step==='database'?'passed':step==='recorded_diagnostics'?'recent':'not_configured';}});
  assert.equal(executed.run.state,'completed');assert.deepEqual(actualOrder,steps);assert.deepEqual(executed.run.results,['passed','recent','not_configured']);
  const templates=await Promise.all(Array.from({length:12},()=>store.save(b,{id:randomUUID(),expectedVersion:null,steps:['database']})));
  assert.equal(templates.filter(r=>r.status==='created').length,10);assert.equal(templates.filter(r=>r.status==='capacity').length,2);
  // Ordinary RLS role cannot read/alter another namespace, even with grants.
  const role='template_lab_'+randomUUID().replaceAll('-',''),c=await p.connect();
  try{
   await c.query('CREATE ROLE '+role+' NOLOGIN NOSUPERUSER NOBYPASSRLS');
   await c.query('GRANT USAGE ON SCHEMA public TO '+role);await c.query('GRANT SELECT,UPDATE ON public.workspace_workflow_templates TO '+role);
   await c.query('SET ROLE '+role);assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_workflow_templates')).rows[0].n,0);
   await c.query('BEGIN');await c.query("SELECT set_config('slack_agent.workflow_template_namespace',$1,true)",[b]);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_workflow_templates')).rows[0].n,10);
   assert.equal((await c.query('UPDATE public.workspace_workflow_templates SET version=version+1 WHERE template_id=$1',[id])).rowCount,0);await c.query('COMMIT');
  }finally{await c.query('ROLLBACK').catch(()=>{});await c.query('RESET ROLE').catch(()=>{});await c.query('REVOKE ALL ON public.workspace_workflow_templates FROM '+role).catch(()=>{});await c.query('REVOKE USAGE ON SCHEMA public FROM '+role).catch(()=>{});await c.query('DROP ROLE IF EXISTS '+role).catch(()=>{});c.release();}
  assert.equal((await p.query('SELECT count(*)::int AS n FROM public.member_analyses')).rows[0].n,1);
 }
 // Owner knowledge retrieval is local and uses actual scoped rows; public
 // documentation results never read these records.
 {
  const {createWorkflowStore}=await import('../src/services/workflow-engine.js');
  const {createWorkflowTemplateStore}=await import('../src/services/workflow-templates.js');
  const {verifiedWorkspaceNamespace}=await import('../src/services/workspace-preferences.js');
  const {searchWorkspace,searchReviewedDocs}=await import('../src/services/grounded-search.js');
  const meta=id=>({ok:true,channel:{id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}});
  const env={SLACK_PRIVATE_CHANNEL_ID:'CKNOWLEDGEA'},scopeA=verifiedWorkspaceNamespace(meta('CKNOWLEDGEA'),'CKNOWLEDGEA'),scopeB=verifiedWorkspaceNamespace(meta('CKNOWLEDGEB'),'CKNOWLEDGEB');
  const runs=createWorkflowStore(p),templates=createWorkflowTemplateStore(p),one=randomUUID(),other=randomUUID(),otherTwo=randomUUID();
  await runs.propose(scopeA,{id:one,steps:['database'],dueAt:null});
  await runs.propose(scopeB,{id:other,steps:['database'],dueAt:null});await runs.propose(scopeB,{id:otherTwo,steps:['database'],dueAt:null});
  await templates.save(scopeA,{id:randomUUID(),expectedVersion:null,steps:['database']});
  const agent={pool:p,ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scopeA};
  const result=await searchWorkspace(agent,scopeA,'workflow run status',env);
  assert.equal(result.status,'found');assert.match(result.results[0].excerpt,/1 of at most 20 runs; proposed 1/);
  assert.doesNotMatch(JSON.stringify(result),new RegExp(one+'|'+other+'|'+scopeA));
  assert.equal((await searchWorkspace(agent,scopeB,'workflow run status',env)).status,'denied');
  const design=await searchWorkspace(agent,scopeA,'saved designs',env);assert.equal(design.status,'found');assert.match(design.results[0].excerpt,/workspace: 1/);
  const broad=await searchWorkspace(agent,scopeA,'workspace status',env);assert.equal(broad.results.length,3);
  assert.ok(searchReviewedDocs('workflow lease recovery').results.every(x=>x.kind==='public-reviewed'&&x.source.includes('github.com/')));
 }
 // Fixed evaluation summaries: durable cooldown, isolated history and no raw inputs.
 {
  const {createEvaluationStore}=await import('../src/services/evaluation-history.js');
  const store=createEvaluationStore(p),a='a'.repeat(64),b='b'.repeat(64);
  const results=await Promise.all(Array.from({length:6},()=>store.record(a)));
  assert.equal(results.filter(r=>r.status==='recorded').length,1);
  assert.equal(results.filter(r=>r.status==='cooldown').length,5);
  assert.equal((await store.list(a)).length,1);assert.deepEqual(await store.list(b),[]);
  const other=await store.record(b);assert.equal(other.status,'recorded');
  const history=await store.list(a);assert.deepEqual(history[0].categories.map(x=>x.passed),[17,7,8,5,10]);
  assert.doesNotMatch(JSON.stringify(history),/register a second passkey|fictional-a/);
  // Previously captured v1 summaries remain readable with their original provenance and counts.
  const legacyScope='ab'.repeat(32);
  await p.query("INSERT INTO public.workspace_evaluations(slot,namespace,bucket,suite,dataset_hash,catalog_revision,totals,passes) VALUES(100,$1,0,'contracts.v1',$2,$3,ARRAY[11,5,8,5,10],ARRAY[11,5,8,5,10])",[legacyScope,'45bc867eb7a444c744d5b212fa317632ec0ea63debc883c7ccedcc25f1237d37','5c3b780474f121bfaf6a70da68f0b7c5a83b8d3c']);
  const legacy=(await store.list(legacyScope))[0];assert.equal(legacy.version,'contracts.v1');assert.deepEqual(legacy.categories.map(x=>x.passed),[11,5,8,5,10]);

  const role='evaluation_lab_'+randomUUID().replaceAll('-',''),c=await p.connect();
  try{
   await c.query('CREATE ROLE '+role+' NOLOGIN NOSUPERUSER NOBYPASSRLS');
   await c.query('GRANT USAGE ON SCHEMA public TO '+role);await c.query('GRANT SELECT ON public.workspace_evaluations TO '+role);
   await c.query('SET ROLE '+role);assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_evaluations')).rows[0].n,0);
   await c.query('BEGIN');await c.query("SELECT set_config('slack_agent.evaluation_namespace',$1,true)",[a]);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_evaluations')).rows[0].n,1);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_evaluations WHERE namespace=$1',[b])).rows[0].n,0);
   await c.query('COMMIT');
  }finally{await c.query('ROLLBACK').catch(()=>{});await c.query('RESET ROLE').catch(()=>{});await c.query('REVOKE ALL ON public.workspace_evaluations FROM '+role).catch(()=>{});await c.query('REVOKE USAGE ON SCHEMA public FROM '+role).catch(()=>{});await c.query('DROP ROLE IF EXISTS '+role).catch(()=>{});c.release();}
 }
 // Durable incident grouping and append-only lifecycle, with actual scoped evidence.
 {
  const {createIncidentStore}=await import('../src/services/incident-management.js');
  const {createWorkflowStore}=await import('../src/services/workflow-engine.js');
  const {createEvaluationStore}=await import('../src/services/evaluation-history.js');
  const a='c'.repeat(64),b='d'.repeat(64),store=createIncidentStore(p),runs=createWorkflowStore(p),evals=createEvaluationStore(p);
  const failRun=async scope=>{
   const id=randomUUID();await runs.propose(scope,{id,steps:['database'],dueAt:null});await runs.transition(scope,id,0,'approve');await runs.transition(scope,id,1,'confirm');
   const first=await runs.claim(scope,id,2);assert.ok(await runs.settle(scope,first,null));
   const second=await runs.claim(scope,id,4);assert.ok(await runs.settle(scope,second,null));return id;
  };
  await failRun(a);await failRun(b);
  await evals.record(a);await p.query("UPDATE public.workspace_evaluations SET passes[1]=0 WHERE namespace=$1",[a]);
  const concurrent=await Promise.all(Array.from({length:4},()=>store.refresh(a)));
  assert.equal(concurrent.reduce((s,x)=>s+x.changed,0),2);
  const initial=await store.list(a);assert.deepEqual(initial.map(x=>x.group),['evaluation_failure','workflow_failed']);assert.ok(initial.every(x=>x.state==='open'&&x.version===0&&x.timeline.length===1));
  assert.deepEqual(await store.list(b),[]);
  const request={action:'acknowledge',group:'workflow_failed',version:0};
  const races=await Promise.all([store.transition(a,request),store.transition(a,request)]);assert.equal(races.filter(x=>x.status==='changed').length,1);
  assert.equal((await store.transition(b,request)).status,'conflict');
  assert.equal((await store.transition(a,{action:'resolve',group:'workflow_failed',version:1})).status,'changed');
  assert.equal((await store.refresh(a)).changed,0);assert.equal((await store.list(a)).find(x=>x.group==='workflow_failed').state,'resolved');
  await new Promise(r=>setTimeout(r,5));await failRun(a);
  assert.equal((await store.refresh(a)).changed,1);
  const reopened=(await store.list(a)).find(x=>x.group==='workflow_failed');assert.equal(reopened.state,'open');assert.equal(reopened.evidenceCount,2);assert.deepEqual(reopened.timeline.map(x=>x.event),['created','acknowledged','resolved','reopened']);
  assert.equal((await store.refresh(b)).changed,1);assert.equal((await store.list(b)).length,1);
  const cScope='e'.repeat(64),{createGithubReleaseStore}=await import('../src/services/github-release-events.js');
  const release=createGithubReleaseStore(p);
  // Earlier tests fill the disposable receiver ledger; age one synthetic slot out.
  await p.query("UPDATE public.github_release_events SET updated_at=clock_timestamp()-INTERVAL '8 days' WHERE slot=500");
  assert.equal(await release.record(cScope,{deliveryId:randomUUID(),runId:987654321,attempt:1,sha:'1'.repeat(40),conclusion:'failure',updatedAt:new Date().toISOString().slice(0,19)+'Z'}),'stored');
  const recoverId=randomUUID();await runs.propose(cScope,{id:recoverId,steps:['database'],dueAt:null});await runs.transition(cScope,recoverId,0,'approve');await runs.transition(cScope,recoverId,1,'confirm');await runs.claim(cScope,recoverId,2);
  await p.query("UPDATE public.workspace_workflow_runs SET lease_until=clock_timestamp()-INTERVAL '1 second' WHERE run_id=$1",[recoverId]);
  assert.equal((await store.refresh(cScope)).changed,2);assert.deepEqual((await store.list(cScope)).map(x=>x.group),['ci_failure','workflow_recovery']);
  assert.equal((await store.transition(cScope,{action:'resolve',group:'ci_failure',version:0})).status,'conflict');
  assert.equal((await store.transition(cScope,{action:'acknowledge',group:'ci_failure',version:0})).status,'changed');
  assert.equal((await store.transition(cScope,{action:'resolve',group:'ci_failure',version:1})).status,'changed');
  assert.equal((await store.transition(cScope,{action:'reopen',group:'ci_failure',version:2})).status,'changed');
  assert.deepEqual((await store.list(cScope))[0].timeline.map(x=>x.event),['created','acknowledged','resolved','manual_reopened']);

  assert.doesNotMatch(JSON.stringify(await store.list(a)),/namespace|run_id|member_email|claim_token/);
  const role='incident_lab_'+randomUUID().replaceAll('-',''),c=await p.connect();
  try{
   await c.query('CREATE ROLE '+role+' NOLOGIN NOSUPERUSER NOBYPASSRLS');
   await c.query('GRANT USAGE ON SCHEMA public TO '+role);
   await c.query('GRANT SELECT ON public.workspace_incidents,public.workspace_incident_timeline TO '+role);
   await c.query('SET ROLE '+role);assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_incidents')).rows[0].n,0);
   await c.query('BEGIN');await c.query("SELECT set_config('slack_agent.incident_namespace',$1,true)",[a]);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_incidents')).rows[0].n,2);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_incident_timeline WHERE namespace=$1',[b])).rows[0].n,0);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_incident_timeline')).rows[0].n,5);
   await c.query('COMMIT');
  }finally{await c.query('ROLLBACK').catch(()=>{});await c.query('RESET ROLE').catch(()=>{});await c.query('REVOKE ALL ON public.workspace_incidents,public.workspace_incident_timeline FROM '+role).catch(()=>{});await c.query('REVOKE USAGE ON SCHEMA public FROM '+role).catch(()=>{});await c.query('DROP ROLE IF EXISTS '+role).catch(()=>{});c.release();}
 }
 // Real scoped aggregate history, durable cooldown and ordinary-role RLS.
 {
  const {createObservationStore}=await import('../src/services/observation-history.js');
  const {createObservability}=await import('../src/services/observability.js');
  const a='a1'.repeat(32),b='b1'.repeat(32),store=createObservationStore(p),t=createObservability({clock:()=>0});
  t.record('slack_docs','handled',15);t.record('workflow_execution','error',25);
  let invoked=0;const snapshot=()=>{invoked++;return t.snapshot();};
  const results=await Promise.all(Array.from({length:6},()=>store.capture(a,snapshot)));
  assert.equal(results.filter(r=>r.status==='recorded').length,1);assert.equal(results.filter(r=>r.status==='cooldown').length,5);assert.equal(invoked,1);
  const history=await store.list(a);assert.equal(history.length,1);assert.equal(history[0].count,2);assert.equal(history[0].meanMs,20);assert.equal(history[0].maxMs,25);assert.deepEqual(await store.list(b),[]);
  assert.equal((await store.capture(b,()=>createObservability({clock:()=>0}).snapshot())).status,'recorded');assert.equal((await store.list(b))[0].meanMs,null);
  assert.equal((await store.capture('f1'.repeat(32),()=>null)).status,'unavailable');
  assert.doesNotMatch(JSON.stringify(history),/namespace|slack_docs|workflow_execution/);
  const role='observation_lab_'+randomUUID().replaceAll('-',''),c=await p.connect();
  try{
   await c.query('CREATE ROLE '+role+' NOLOGIN NOSUPERUSER NOBYPASSRLS');await c.query('GRANT USAGE ON SCHEMA public TO '+role);await c.query('GRANT SELECT ON public.workspace_observation_history TO '+role);
   await c.query('SET ROLE '+role);assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_observation_history')).rows[0].n,0);
   await c.query('BEGIN');await c.query("SELECT set_config('slack_agent.observation_namespace',$1,true)",[a]);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_observation_history')).rows[0].n,1);
   assert.equal((await c.query('SELECT count(*)::int AS n FROM public.workspace_observation_history WHERE namespace=$1',[b])).rows[0].n,0);
   await c.query('COMMIT');
  }finally{await c.query('ROLLBACK').catch(()=>{});await c.query('RESET ROLE').catch(()=>{});await c.query('REVOKE ALL ON public.workspace_observation_history FROM '+role).catch(()=>{});await c.query('REVOKE USAGE ON SCHEMA public FROM '+role).catch(()=>{});await c.query('DROP ROLE IF EXISTS '+role).catch(()=>{});c.release();}
 }
 // Actual read-only connector catalog projection with scoped recorded evidence.
 {
  const {buildConnectorCatalog}=await import('../src/services/connector-catalog.js');
  const {verifiedWorkspaceNamespace}=await import('../src/services/workspace-preferences.js');
  const {createWorkflowStore}=await import('../src/services/workflow-engine.js');
  const {createGithubReleaseStore}=await import('../src/services/github-release-events.js');
  const meta=id=>({ok:true,channel:{id,is_private:true,is_member:true,is_shared:false,is_ext_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}});
  const channel='CCATALOGREAL',scope=verifiedWorkspaceNamespace(meta(channel),channel),other='CCATALOGOTHER',otherScope=verifiedWorkspaceNamespace(meta(other),other);
  const env={SLACK_PRIVATE_CHANNEL_ID:channel,OPERATIONS_QA_ENABLED:'true'};
  const runs=createWorkflowStore(p),id=randomUUID();await runs.propose(scope,{id,steps:['database'],dueAt:null});await runs.transition(scope,id,0,'approve');await runs.transition(scope,id,1,'confirm');const claim=await runs.claim(scope,id,2);assert.ok(await runs.settle(scope,claim,'passed'));
  // Earlier fixture populated every receiver slot; expire one disposable row.
  await p.query("UPDATE public.github_release_events SET updated_at=clock_timestamp()-INTERVAL '8 days' WHERE slot=500");
  const release=createGithubReleaseStore(p);assert.equal(await release.record(scope,{deliveryId:randomUUID(),runId:887654321,attempt:1,sha:'2'.repeat(40),conclusion:'success',updatedAt:new Date().toISOString().slice(0,19)+'Z'}),'stored');
  const agent={pool:p,ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scope};
  const rows=await buildConnectorCatalog(agent,scope,env);assert.equal(rows.find(x=>x.id==='postgres').recordedEvidence,'recorded_success');assert.equal(rows.find(x=>x.id==='github_signed').recordedEvidence,'recorded_success');assert.doesNotMatch(JSON.stringify(rows),new RegExp(id+'|'+scope+'|887654321'));
  assert.equal(await buildConnectorCatalog(agent,otherScope,env),null);
  agent.workspacePreferenceNamespace=otherScope;const otherwise=await buildConnectorCatalog(agent,otherScope,{...env,SLACK_PRIVATE_CHANNEL_ID:other});
  assert.equal(otherwise.find(x=>x.id==='postgres').recordedEvidence,'recorded_none');assert.equal(otherwise.find(x=>x.id==='github_signed').recordedEvidence,'recorded_none');
 }
 // Isolated OAuth quarantine: real local session binding, state replay, expiry,
 // encrypted staging, atomic claim, cross-scope RLS, no Slack network request.
 {
  const {createSlackOAuthStore,oauthConfiguration,openOAuthValue}=await import('../src/services/slack-oauth-readiness.js');
  const {createDashboardSessionStore}=await import('../src/services/dashboard-sessions.js');
  const {randomBytes,createHash}=await import('node:crypto');
  const rand=()=>randomBytes(32).toString('base64url'),a='aa1b'.repeat(16),b='bb2c'.repeat(16),cScope='cc3d'.repeat(16);
  const env={DASHBOARD_ORIGIN:'https://fixture.example.invalid',DASHBOARD_TOKEN:rand(),SLACK_OAUTH_INSTALL_ENABLED:'true',SLACK_OAUTH_CLIENT_ID:'123.456',SLACK_OAUTH_CLIENT_SECRET:rand(),SLACK_OAUTH_APP_ID:'AFIXTURE',SLACK_OAUTH_ALLOWED_TEAM_ID:'TFIXTURE',SLACK_OAUTH_ENCRYPTION_KEY:rand()};
  const cfg=oauthConfiguration(env),sessions=createDashboardSessionStore(p),raw=await sessions.issue('owner',env.DASHBOARD_TOKEN),other=await sessions.issue('owner',env.DASHBOARD_TOKEN),store=createSlackOAuthStore(p);
  const begins=await Promise.all(Array.from({length:4},()=>store.begin(a,cfg,raw)));assert.equal(begins.filter(Boolean).length,1);const attempt=begins.find(Boolean),code='fictional-code-'+rand();
  assert.equal(await store.status(a,cfg,raw,attempt.browser),'awaiting_callback');assert.equal(await store.stage(b,cfg,attempt.state,attempt.browser,code),false);assert.equal(await store.stage(a,cfg,rand(),attempt.browser,code),false);assert.equal(await store.stage(a,cfg,attempt.state,rand(),code),false);
  const stages=await Promise.all(Array.from({length:4},()=>store.stage(a,cfg,attempt.state,attempt.browser,code)));assert.equal(stages.filter(Boolean).length,1);
  const encrypted=(await p.query('SELECT encrypted_code FROM public.workspace_oauth_attempts WHERE namespace=$1',[a])).rows[0].encrypted_code;assert.ok(!encrypted.includes(Buffer.from(code)));
  assert.equal(await store.status(a,cfg,other,attempt.browser),'pending_other_session');assert.equal(await store.claim(a,cfg,other,attempt.browser),null);
  const claims=await Promise.all(Array.from({length:4},()=>store.claim(a,cfg,raw,attempt.browser)));assert.equal(claims.filter(Boolean).length,1);const claim=claims.find(Boolean);assert.equal(claim.code,code);
  assert.equal((await p.query('SELECT encrypted_code FROM public.workspace_oauth_attempts WHERE namespace=$1',[a])).rows[0].encrypted_code,null);assert.equal(await store.begin(a,cfg,raw),null);
  const token='xo'+'xb-'+randomBytes(24).toString('hex');assert.equal(await store.complete(b,cfg,raw,claim.reference,token),false);
  assert.equal(await store.complete(a,cfg,raw,claim.reference,token),true);assert.equal(await store.complete(a,cfg,raw,claim.reference,token),false);
  assert.equal(await store.status(a,cfg,raw,attempt.browser),'quarantined');assert.equal(await store.status(a,oauthConfiguration({...env,SLACK_OAUTH_ENCRYPTION_KEY:rand()}),raw,attempt.browser),'configuration_changed');
  const encryptedToken=(await p.query('SELECT encrypted_token FROM public.workspace_oauth_quarantine WHERE namespace=$1',[a])).rows[0].encrypted_token;assert.ok(!encryptedToken.includes(Buffer.from(token)));
  const ref=createHash('sha256').update('slack-agent:oauth:installation:v1\0').update(cfg.appId+':'+cfg.teamId).digest('hex');assert.equal(openOAuthValue(cfg,'bot-token',a,ref,encryptedToken),token);
  const expired=await store.begin(b,cfg,raw);await p.query("UPDATE public.workspace_oauth_attempts SET created_at=clock_timestamp()-INTERVAL '8 minutes',expires_at=clock_timestamp()-INTERVAL '1 minute' WHERE namespace=$1",[b]);
  assert.equal(await store.stage(b,cfg,expired.state,expired.browser,code),false);const next=await store.begin(b,cfg,raw);assert.ok(next);assert.equal(await store.stage(b,cfg,next.state,next.browser,code),true);
  await p.query("UPDATE public.workspace_oauth_attempts SET encrypted_code=set_byte(encrypted_code,0,(get_byte(encrypted_code,0)+1)%256) WHERE namespace=$1",[b]);await assert.rejects(store.claim(b,cfg,raw,next.browser),/Installation unavailable/);
  const third=await store.begin(cScope,cfg,other);assert.equal(await store.stage(cScope,cfg,third.state,third.browser,code),true);const thirdClaim=await store.claim(cScope,cfg,other,third.browser);assert.ok(thirdClaim);await sessions.revoke(other);assert.equal(await store.complete(cScope,cfg,other,thirdClaim.reference,token),false);
  assert.equal(await store.quarantineUncertain(cScope,cfg,thirdClaim.reference),true);assert.equal(await store.begin(cScope,cfg,raw),null);
  const role='oauth_lab_'+randomUUID().replaceAll('-',''),client=await p.connect();
  try{
   await client.query('CREATE ROLE '+role+' NOLOGIN NOSUPERUSER NOBYPASSRLS');await client.query('GRANT USAGE ON SCHEMA public TO '+role);await client.query('GRANT SELECT ON public.workspace_oauth_attempts,public.workspace_oauth_quarantine TO '+role);await client.query('SET ROLE '+role);
   assert.equal((await client.query('SELECT count(*)::int AS n FROM public.workspace_oauth_attempts')).rows[0].n,0);await client.query('BEGIN');await client.query("SELECT set_config('slack_agent.oauth_namespace',$1,true)",[b]);assert.equal((await client.query('SELECT count(*)::int AS n FROM public.workspace_oauth_quarantine')).rows[0].n,0);assert.equal((await client.query('SELECT count(*)::int AS n FROM public.workspace_oauth_attempts')).rows[0].n,1);await client.query('COMMIT');
  }finally{await client.query('ROLLBACK').catch(()=>{});await client.query('RESET ROLE').catch(()=>{});await client.query('REVOKE ALL ON public.workspace_oauth_attempts,public.workspace_oauth_quarantine FROM '+role).catch(()=>{});await client.query('REVOKE USAGE ON SCHEMA public FROM '+role).catch(()=>{});await client.query('DROP ROLE IF EXISTS '+role).catch(()=>{});client.release();}
 }
 // Dedicated display-preference namespace and ordinary-role RLS proof.
 {
  const {createWorkspacePreferenceStore,verifiedWorkspaceNamespace}=await import('../src/services/workspace-preferences.js');
  const meta=id=>({ok:true,channel:{id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}});
  const scopeA=verifiedWorkspaceNamespace(meta('CFIXTUREA'),'CFIXTUREA'),scopeB=verifiedWorkspaceNamespace(meta('GFIXTUREB'),'GFIXTUREB'),scopeC=verifiedWorkspaceNamespace(meta('CFIXTUREC'),'CFIXTUREC');
  const store=createWorkspacePreferenceStore(p),compact={observationMinutes:15,density:'compact'},comfortable={observationMinutes:60,density:'comfortable'};
  assert.equal((await p.query('SELECT COUNT(*) AS count FROM public.workspace_preferences')).rows[0].count,'0');
  assert.deepEqual(await store.get(scopeA),{...comfortable,saved:false});
  assert.deepEqual(await store.get(scopeB),{...comfortable,saved:false});
  assert.equal((await p.query('SELECT COUNT(*) AS count FROM public.workspace_preferences')).rows[0].count,'0');
  await Promise.all(Array.from({length:12},()=>store.save(scopeA,compact)));
  await store.save(scopeB,comfortable);
  assert.deepEqual(await store.get(scopeA),{...compact,saved:true});
  assert.deepEqual(await store.get(scopeB),{...comfortable,saved:true});
  assert.equal((await p.query('SELECT COUNT(*) AS count FROM public.workspace_preferences')).rows[0].count,'2');
  assert.equal((await p.query('SELECT COUNT(*) AS count FROM member_analyses')).rows[0].count,'1');
  // This database is explicitly disposable and local, as checked above.
  // Exercise an ordinary non-superuser, non-BYPASSRLS role: no changes to a
  // production role. Random role name prevents collision with concurrent CI.
  const role='workspace_lab_'+randomUUID().replaceAll('-','');
  const client=await p.connect();
  try{
   await client.query('CREATE ROLE '+role+' NOLOGIN NOSUPERUSER NOBYPASSRLS');
   await client.query('GRANT USAGE ON SCHEMA public TO '+role);
   await client.query('GRANT SELECT,INSERT,UPDATE ON public.workspace_preferences TO '+role);
   await client.query('SET ROLE '+role);
   assert.deepEqual((await client.query("SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user")).rows,[{rolsuper:false,rolbypassrls:false}]);
   assert.equal((await client.query('SELECT COUNT(*) AS count FROM public.workspace_preferences')).rows[0].count,'0');
   await client.query('BEGIN');
   await client.query("SELECT set_config('slack_agent.workspace_namespace',$1,true)",[scopeA]);
   assert.deepEqual((await client.query('SELECT observation_minutes,density FROM public.workspace_preferences')).rows,[{observation_minutes:15,density:'compact'}]);
   assert.equal((await client.query('UPDATE public.workspace_preferences SET observation_minutes=15 WHERE namespace=$1',[scopeB])).rowCount,0);
   await assert.rejects(client.query("INSERT INTO public.workspace_preferences(namespace,observation_minutes,density) VALUES($1,60,'comfortable')",[scopeC]),error=>error.code==='42501');
   await client.query('ROLLBACK');
   assert.equal((await client.query('SELECT COUNT(*) AS count FROM public.workspace_preferences')).rows[0].count,'0');
   await client.query('BEGIN');
   await client.query("SELECT set_config('slack_agent.workspace_namespace',$1,true)",[scopeB]);
   assert.deepEqual((await client.query('SELECT observation_minutes,density FROM public.workspace_preferences')).rows,[{observation_minutes:60,density:'comfortable'}]);
   await client.query('COMMIT');
   assert.equal((await client.query('SELECT COUNT(*) AS count FROM public.workspace_preferences')).rows[0].count,'0');
  }finally{
   await client.query('ROLLBACK').catch(()=>{});await client.query('RESET ROLE').catch(()=>{});
   await client.query('REVOKE ALL ON TABLE public.workspace_preferences FROM '+role).catch(()=>{});
   await client.query('REVOKE USAGE ON SCHEMA public FROM '+role).catch(()=>{});
   await client.query('DROP ROLE IF EXISTS '+role).catch(()=>{});
   client.release();
  }
  assert.deepEqual(await store.get(scopeA),{...compact,saved:true});
  assert.deepEqual(await store.get(scopeB),{...comfortable,saved:true});
 }

 // Actual additive Action Center migration and durable decision fences: no
 // provider calls, one fixed kind/day, replay and contradictory decisions.
 {
  const {createOperationsActionStore}=await import('../src/services/operations-actions.js');
  const store=createOperationsActionStore(p);
  const initial=await store.list();assert.deepEqual(initial.proposals,[]);
  const today=initial.today;
  const stale=(await p.query("SELECT to_char((clock_timestamp() AT TIME ZONE 'UTC')::date-45,'YYYY-MM-DD') AS day")).rows[0].day;
  assert.deepEqual(await store.propose(stale),{state:'conflict'});
  const proposals=await Promise.all(Array.from({length:8},()=>store.propose(today)));
  assert.ok(proposals.every(r=>r.state==='pending'));
  assert.equal((await store.list()).proposals.length,1);
  const decisions=await Promise.all([store.decide(today,'approved'),store.decide(today,'rejected')]);
  assert.equal(decisions.filter(r=>r.state==='conflict').length,1);
  const final=decisions.find(r=>r.state!=='conflict').state;
  assert.ok(['approved','rejected'].includes(final));
  assert.deepEqual(await store.decide(today,final),{state:final});
  assert.deepEqual(await store.propose(today),{state:final});
  await p.query("INSERT INTO operations_action_proposals(proposal_day,state,created_at,expires_at) SELECT (t AT TIME ZONE 'UTC')::date,'pending',t,t+INTERVAL '24 hours' FROM (SELECT clock_timestamp()-INTERVAL '2 days' AS t) x");
  const expired=(await store.list()).proposals.find(r=>r.state==='expired');
  assert.ok(expired);assert.deepEqual(await store.decide(expired.day,'approved'),{state:'expired'});
  await p.query("INSERT INTO operations_action_proposals(proposal_day,state,created_at,expires_at) SELECT (t AT TIME ZONE 'UTC')::date,'expired',t,t+INTERVAL '24 hours' FROM (SELECT clock_timestamp()-INTERVAL '45 days' AS t) x");
  assert.equal((await store.list()).proposals.length,2);await store.propose(today);
  assert.equal((await p.query('SELECT COUNT(*)::int AS count FROM operations_action_proposals')).rows[0].count,2);
  assert.equal((await p.query('SELECT COUNT(*)::int AS count FROM member_analyses')).rows[0].count,1);
  assert.equal((await p.query('SELECT COUNT(*)::int AS count FROM operations_qa_runs')).rows[0].count,0);
  assert.equal((await p.query("SELECT COUNT(*)::int AS count FROM operations_action_proposals WHERE state='pending'")).rows[0].count,0);
  // Separate explicit execution permission: prior approval alone never queues.
  const {createOperationsExecutionStore,runReadOnlyDiagnostic}=await import('../src/services/operations-executions.js');
  const execution=createOperationsExecutionStore(p);
  assert.equal((await p.query('SELECT COUNT(*)::int AS count FROM operations_action_executions')).rows[0].count,0);
  assert.equal(await execution.enqueue(expired.day),false);
  // Even a genuinely approved historical plan cannot begin after its original expiry.
  await p.query("UPDATE operations_action_proposals SET state='approved',decided_at=created_at+INTERVAL '1 minute' WHERE proposal_day=$1::date",[expired.day]);
  assert.equal(await execution.enqueue(expired.day),false);

  // Controlled fixture adjustment after prior conflicting-decision invariant:
  // this disposable same-day row is the explicit approved-plan test case.
  await p.query("UPDATE operations_action_proposals SET state='approved',decided_at=clock_timestamp() WHERE proposal_day=$1::date",[today]);
  const enqueues=await Promise.all(Array.from({length:8},()=>execution.enqueue(today)));
  assert.equal(enqueues.filter(Boolean).length,1);assert.equal((await execution.get(today)).state,'queued');
  const claims=await Promise.all(Array.from({length:8},()=>execution.claim(today,0)));
  const first=claims.find(Boolean);assert.equal(claims.filter(Boolean).length,1);assert.equal(first.attempts,1);
  // Process crash/expiring lease simulation on disposable DB only.
  await p.query("UPDATE operations_action_executions SET lease_until=clock_timestamp()-INTERVAL '1 second' WHERE proposal_day=$1::date",[today]);
  const restarted=createOperationsExecutionStore(p);
  assert.equal((await restarted.get(today)).state,'recoverable');assert.equal(await restarted.claim(today,0),null);
  const recovered=await restarted.claim(today,1);assert.ok(recovered);assert.equal(recovered.attempts,2);
  const evidence=await runReadOnlyDiagnostic(p);assert.deepEqual(evidence,{historyStatus:'none',historyCount:0,pendingCount:0,reviewCount:0});
  assert.equal(await execution.settle(first,evidence),false);assert.equal(await restarted.settle(recovered,evidence),true);
  assert.equal((await restarted.get(today)).state,'completed');assert.equal((await restarted.get(today)).attempts,2);
  assert.equal(await restarted.enqueue(today),false);assert.equal(await restarted.claim(today,1),null);
  assert.equal(await restarted.settle(recovered,evidence),false);
  const exposed=(await store.list()).proposals.find(row=>row.day===today);
  assert.equal(exposed.execution.state,'completed');assert.equal(exposed.execution.historyCount,0);
  assert.doesNotMatch(JSON.stringify(exposed),/claim_token|claimToken/);
  // Reset only this disposable execution fixture to exercise terminal failure.
  // Production exposes no deletion/reset endpoint.
  await p.query('DELETE FROM operations_action_executions WHERE proposal_day=$1::date',[today]);
  assert.equal(await execution.enqueue(today),true);
  const failedFirst=await execution.claim(today,0);assert.ok(failedFirst);
  assert.equal(await execution.settle(failedFirst,null),true);
  assert.equal((await execution.get(today)).state,'queued');
  assert.equal(await execution.enqueue(today),false);
  assert.equal(await execution.claim(today,0),null);
  const failedLast=await execution.claim(today,1);assert.ok(failedLast);
  assert.equal(await execution.settle(failedLast,null),true);
  assert.equal((await execution.get(today)).state,'failed');
  assert.equal(await execution.claim(today,1),null);
  assert.equal(await execution.claim(today,2),null);

  assert.equal((await p.query('SELECT COUNT(*)::int AS count FROM durable_jobs')).rows[0].count,0);
  assert.equal((await p.query('SELECT COUNT(*)::int AS count FROM member_analyses')).rows[0].count,1);
  assert.equal((await p.query('SELECT COUNT(*)::int AS count FROM operations_qa_runs')).rows[0].count,0);

 }

 // Durable session state and role login budget, real isolated PostgreSQL.
 {
 const {createDashboardSessionStore}=await import('../src/services/dashboard-sessions.js');
 const sessions=createDashboardSessionStore(p);
 const env={DASHBOARD_TOKEN:'a'.repeat(43),DASHBOARD_VIEWER_TOKEN:'b'.repeat(43)};
 const ownerSession=await sessions.issue('owner',env.DASHBOARD_TOKEN);
 const viewerSession=await sessions.issue('viewer',env.DASHBOARD_VIEWER_TOKEN);
 assert.match(ownerSession,/^[A-Za-z0-9_-]{43}$/);assert.notEqual(ownerSession,viewerSession);
 assert.equal(await sessions.resolve(ownerSession,env),'owner');
 assert.equal(await sessions.resolve(viewerSession,env),'viewer');
 // Additive passkey challenge/budget/owner session binding, no crypto mock
 // enrollment. Actual virtual authenticator verified separately in browser.
 {
  const {createDashboardPasskeyStore,passkeyConfiguration}=await import('../src/services/dashboard-passkeys.js');
  const passkeys=createDashboardPasskeyStore(p),cfg=passkeyConfiguration({...env,DASHBOARD_ORIGIN:'https://owner.example.invalid'});
  assert.equal(await passkeys.count(cfg),0);
  assert.equal(await passkeys.registrationOptions(cfg,viewerSession),null);
  const registration=await passkeys.registrationOptions(cfg,ownerSession);assert.ok(registration);
  assert.equal(registration.options.authenticatorSelection.userVerification,'required');assert.equal(registration.options.authenticatorSelection.residentKey,'required');
  assert.equal(await passkeys.consume('register',cfg,viewerSession,registration.raw),null);
  assert.equal(await passkeys.consume('login',cfg,ownerSession,registration.raw),null);
  const claims=await Promise.all(Array.from({length:8},()=>passkeys.consume('register',cfg,ownerSession,registration.raw)));
  assert.equal(claims.filter(Boolean).length,1);
  assert.equal(await passkeys.register(cfg,ownerSession,claims.find(Boolean),{response:{clientDataJSON:'invalid'}}),false);
  const login=await passkeys.authenticationOptions(cfg,null);assert.ok(login);assert.equal(login.options.userVerification,'required');
  assert.ok(!login.options.allowCredentials||!login.options.allowCredentials.length);
  assert.equal(await passkeys.consume('login',cfg,ownerSession,login.raw),null);
  const other=passkeyConfiguration({...env,DASHBOARD_ORIGIN:'https://other.example.invalid'});
  assert.equal(await passkeys.consume('login',other,null,login.raw),null);
  const rotated=passkeyConfiguration({...env,DASHBOARD_TOKEN:'c'.repeat(43),DASHBOARD_ORIGIN:'https://owner.example.invalid'});
  assert.equal(await passkeys.consume('login',rotated,null,login.raw),null);
  assert.ok(await passkeys.consume('login',cfg,null,login.raw));assert.equal(await passkeys.consume('login',cfg,null,login.raw),null);
  const expiring=await passkeys.authenticationOptions(cfg,null);assert.ok(expiring);
  await p.query("UPDATE dashboard_passkey_challenges SET expires_at=clock_timestamp()-INTERVAL '1 second'");
  assert.equal(await passkeys.consume('login',cfg,null,expiring.raw),null);
  const limits=await Promise.all(Array.from({length:15},()=>passkeys.reserve('login')));assert.equal(limits.filter(Boolean).length,12);
  assert.equal(await sessions.resolve(ownerSession,env),'owner');assert.equal(await sessions.resolve(viewerSession,env),'viewer');
  assert.deepEqual(await passkeys.revokeAll(cfg,ownerSession),{currentRevoked:false});
  assert.equal(await sessions.resolve(ownerSession,env),'owner');assert.equal(await sessions.resolve(viewerSession,env),'viewer');
 }

 const persisted=JSON.stringify((await p.query('SELECT * FROM dashboard_sessions')).rows);
 for(const secret of [ownerSession,viewerSession,env.DASHBOARD_TOKEN,env.DASHBOARD_VIEWER_TOKEN])assert(!persisted.includes(secret));
 assert.equal(await sessions.resolve(ownerSession,{...env,DASHBOARD_TOKEN:'c'.repeat(43)}),null);
 assert.equal(await sessions.resolve(viewerSession,{...env,DASHBOARD_VIEWER_TOKEN:env.DASHBOARD_TOKEN}),null);
 assert.equal(await sessions.resolve(viewerSession,{DASHBOARD_TOKEN:env.DASHBOARD_TOKEN}),null);
 // Database time governs idle expiry and touches, without changing creation time.
 const old=(await p.query("UPDATE dashboard_sessions SET created_at=NOW()-INTERVAL '1 day',last_seen_at=NOW()-INTERVAL '6 minutes' WHERE role='owner' RETURNING created_at,last_seen_at")).rows[0];
 assert.equal(await sessions.resolve(ownerSession,env),'owner');
 const touched=(await p.query("SELECT created_at,last_seen_at FROM dashboard_sessions WHERE role='owner'")).rows[0];
 assert.equal(+touched.created_at,+old.created_at);assert(+touched.last_seen_at>+old.last_seen_at);
 assert.equal(await sessions.resolve(ownerSession,env),'owner');
 const unchanged=(await p.query("SELECT last_seen_at FROM dashboard_sessions WHERE role='owner'")).rows[0];
 assert.equal(+unchanged.last_seen_at,+touched.last_seen_at);
 await p.query("UPDATE dashboard_sessions SET created_at=NOW()-INTERVAL '1 day',last_seen_at=NOW()-INTERVAL '13 hours' WHERE role='viewer'");
 assert.equal(await sessions.resolve(viewerSession,env),null);
 await p.query("UPDATE dashboard_sessions SET created_at=NOW()-INTERVAL '8 days' WHERE role='owner'");
 assert.equal(await sessions.resolve(ownerSession,env),null);
 const revoked=await sessions.issue('owner',env.DASHBOARD_TOKEN);
 assert.equal(await sessions.revoke(revoked),true);assert.equal(await sessions.resolve(revoked,env),null);assert.equal(await sessions.revoke(revoked),false);
 // Concurrent issuance uses one role lock and maintains a fixed active cap.
 const concurrentSessions=await Promise.all(Array.from({length:14},()=>sessions.issue('owner',env.DASHBOARD_TOKEN)));
 assert.equal((await p.query("SELECT COUNT(*)::int AS count FROM dashboard_sessions WHERE role='owner'")).rows[0].count,10);
 const validSessions=await Promise.all(concurrentSessions.map(id=>sessions.resolve(id,env)));
 assert.equal(validSessions.filter(role=>role==='owner').length,10);
 // Concurrent budget consumes at most 20 attempts; denied attempts never extend the window.
 const attempt=await Promise.all(Array.from({length:28},()=>sessions.reserveLoginAttempt('owner')));
 assert.equal(attempt.filter(Boolean).length,20);
 const budget=(await p.query("SELECT started_at,attempts FROM dashboard_login_budget WHERE role='owner'")).rows[0];
 assert.equal(budget.attempts,20);assert.equal(await sessions.reserveLoginAttempt('owner'),false);
 const blocked=(await p.query("SELECT started_at,attempts FROM dashboard_login_budget WHERE role='owner'")).rows[0];
 assert.deepEqual(blocked,budget);
 assert.equal(await sessions.reserveLoginAttempt('viewer'),true);
 await p.query("UPDATE dashboard_login_budget SET started_at=NOW()-INTERVAL '2 minutes' WHERE role='owner'");
 assert.equal(await sessions.reserveLoginAttempt('owner'),true);
 assert.equal((await p.query("SELECT attempts FROM dashboard_login_budget WHERE role='owner'")).rows[0].attempts,1);
 assert.equal((await p.query('SELECT COUNT(*)::int AS count FROM dashboard_login_budget')).rows[0].count,2);
 }


 // Actual HTTP session routes + real migrated PostgreSQL store together.
 // Cookie is carried manually over loopback HTTP: the synthetic HTTPS Origin
 // exercises server checks; browser HTTPS/Secure behavior is not simulated.
 {
 const keys=['DASHBOARD_TOKEN','DASHBOARD_VIEWER_TOKEN','DASHBOARD_ORIGIN'];
 const previous=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 const origin='https://dashboard.example.invalid';
 Object.assign(process.env,{DASHBOARD_TOKEN:'http-fixture-owner-token-'.repeat(2),DASHBOARD_VIEWER_TOKEN:'d'.repeat(43),DASHBOARD_ORIGIN:origin});
 const agent=Object.create(SlackAIAgent.prototype);agent.app=express();agent.pool=p;agent.readOnly=false;agent.ready=true;
 agent.setupExpress();
 const httpServer=agent.app.listen(0,'127.0.0.1');
 try {
  await new Promise((resolve,reject)=>{httpServer.once('listening',resolve);httpServer.once('error',reject);});
  const base='http://127.0.0.1:'+httpServer.address().port;
  const before=(await p.query("SELECT member_id,member_name,fit_score FROM member_analyses ORDER BY member_id")).rows;
  const signIn=await fetch(base+'/login');assert.equal(signIn.status,200);assert.match(await signIn.text(),/name="password"/);
  for(const [username,password] of [['admin',process.env.DASHBOARD_TOKEN],['viewer',process.env.DASHBOARD_VIEWER_TOKEN]]){
   const login=await fetch(base+'/login',{method:'POST',redirect:'manual',headers:{Origin:origin,'Sec-Fetch-Site':'same-origin','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username,password})});
   assert.equal(login.status,303);assert.equal(login.headers.get('location'),'/dashboard');
   const setCookie=login.headers.get('set-cookie')??'';
   assert.ok(/^__Host-slack-agent-session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=604800; HttpOnly; Secure; SameSite=Strict$/.test(setCookie),'Expected secure session cookie attributes');
   const cookie=setCookie.split(';')[0],sessionValue=cookie.split('=')[1];
   const headers={Cookie:cookie,'Sec-Fetch-Site':'same-origin',Accept:'text/html'};
   const page=await fetch(base+'/dashboard',{headers,redirect:'manual'});assert.equal(page.status,200);
   const html=await page.text();
   assert.ok(!html.includes(password)&&!html.includes(sessionValue),'Credentials and session values must not appear in HTML');
   assert.doesNotMatch(html,/Synthetic legacy/);
   if(username==='admin')assert.match(html,/Run integration check/);
   else {assert.doesNotMatch(html,/Run integration check|audit-history-data/);const forbidden=await fetch(base+'/status',{headers,redirect:'manual'});assert.equal(forbidden.status,403);}
   const signOut=await fetch(base+'/logout',{method:'POST',headers:{Cookie:cookie,Origin:origin,'Sec-Fetch-Site':'same-origin'},redirect:'manual'});
   assert.equal(signOut.status,303);assert.equal(signOut.headers.get('location'),'/login');
   assert.ok((signOut.headers.get('set-cookie')??'').includes('Max-Age=0'),'Expected cookie clearing after logout');
   const oldCookie=await fetch(base+'/dashboard',{headers,redirect:'manual'});
   // Fetch is a simulated client, not a browser navigation (mode=cors).
   assert.equal(oldCookie.status,401);
  }
  assert.deepEqual((await p.query("SELECT member_id,member_name,fit_score FROM member_analyses ORDER BY member_id")).rows,before);
 }finally{
  await new Promise(resolve=>httpServer.close(resolve));
  for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
 }
 }

 // Real queue claims across independent pools; only synthetic metadata, no providers.
 const {createDurableQueue,JOB_TYPE}=await import('../src/services/durable-queue.js');
 const {Pool}= (await import('pg')).default;
 const workerPoolA=new Pool({connectionString:raw,ssl:false,max:3});
 const workerPoolB=new Pool({connectionString:raw,ssl:false,max:3});
 try {
   const queueA=createDurableQueue(workerPoolA),queueB=createDurableQueue(workerPoolB);
   const ownerA=randomUUID(),ownerB=randomUUID(),jobId=randomUUID();
   const input={id:jobId,type:JOB_TYPE,payload:{seed:7},maxAttempts:2};
   const enqueues=await Promise.all([queueA.enqueue(input),queueB.enqueue(input)]);
   assert.deepEqual(enqueues.map(j=>j.id),[jobId,jobId]);
   await assert.rejects(queueB.enqueue({...input,payload:{seed:8}}),/Idempotency key conflict/);
   await assert.rejects(queueA.enqueue({...input,type:'slack.send'}),TypeError);
   const claims=await Promise.all([queueA.claim(ownerA,1),queueB.claim(ownerB,1)]);
   assert.equal(claims.filter(Boolean).length,1);
   const first=claims.find(Boolean);
   assert.equal(first.attempts,1);
   // Lease expiry is controlled in the disposable database, simulating a restart.
   await p.query("UPDATE durable_jobs SET lease_until=clock_timestamp()-INTERVAL '1 second' WHERE id=$1",[jobId]);
   const stale={id:jobId,owner:first.lease_owner,token:first.claim_token,outcome:'completed'};
   assert.equal(await queueA.settle(stale),null);
   const reclaimer=createDurableQueue(workerPoolB);
   const second=await reclaimer.claim(ownerB,30);
   assert.equal(second.id,jobId);assert.equal(second.attempts,2);
   assert.notEqual(second.claim_token,first.claim_token);
   assert.equal(await queueA.settle(stale),null);
   assert.equal(await queueA.settle({id:jobId,owner:ownerA,token:second.claim_token,outcome:'completed'}),null);
   const finished=await reclaimer.settle({id:jobId,owner:ownerB,token:second.claim_token,outcome:'completed'});
   assert.equal(finished.result,49);assert.equal(finished.state,'completed');
   assert.equal((await queueA.enqueue(input)).state,'completed');
   assert.equal(await queueA.claim(ownerA),null);
   const uncertainId=randomUUID();
   await queueB.enqueue({...input,id:uncertainId});
   const u=await queueB.claim(ownerB);
   assert.equal((await queueB.settle({id:u.id,owner:ownerB,token:u.claim_token,outcome:'uncertain'})).state,'uncertain');
   assert.equal(await queueA.claim(ownerA),null);
   const retryId=randomUUID();
   await queueA.enqueue({...input,id:retryId});
   const r=await queueA.claim(ownerA);
   assert.equal((await queueA.settle({id:r.id,owner:ownerA,token:r.claim_token,outcome:'retry'})).state,'queued');
   const r2=await queueB.claim(ownerB);
   assert.equal(r2.attempts,2);
   assert.equal((await queueB.settle({id:r2.id,owner:ownerB,token:r2.claim_token,outcome:'retry'})).state,'failed');
   const expiredId=randomUUID();
   await queueA.enqueue({...input,id:expiredId,maxAttempts:1});
   await queueA.claim(ownerA);
   await p.query("UPDATE durable_jobs SET lease_until=clock_timestamp()-INTERVAL '1 second' WHERE id=$1",[expiredId]);
   assert.equal(await queueB.claim(ownerB),null);
   assert.equal((await p.query('SELECT state FROM durable_jobs WHERE id=$1',[expiredId])).rows[0].state,'failed');
   assert.equal((await p.query("SELECT COUNT(*) FROM durable_jobs WHERE job_type <> 'synthetic.square.v1'")).rows[0].count,'0');
 } finally {await Promise.all([workerPoolA.end(),workerPoolB.end()]);}

 // Exercise the real transaction-scoped advisory lock across multiple DB clients.
 // All external providers are explicitly stubbed/disabled; this never sends mail.
 const {checkProduction}=await import('../src/services/production-check.js');
 let qaPosts=0;
 const qaAgent=()=>({pool:p,dependencies:{analyzeWithAI:async()=>({fitScore:0})},webClient:{
  conversations:{info:async()=>({ok:true,channel:{id:'CDUMMY',is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}})},
  chat:{postMessage:async({channel})=>{assert.equal(channel,'CDUMMY');qaPosts++;return {ok:true};}}
 }});
 const qaEnv={SLACK_PRIVATE_CHANNEL_ID:'CDUMMY'};
 const concurrent=await Promise.all(Array.from({length:12},()=>checkProduction(qaAgent(),qaEnv)));
 assert.equal(concurrent.filter(r=>r.slack==='passed').length,1);
 assert.equal(concurrent.filter(r=>r.slack==='not_attempted').length,11);
 assert.equal(qaPosts,1);
 assert.equal((await checkProduction(qaAgent(),qaEnv)).slack,'not_attempted');
 const qaRows=await p.query("SELECT run_id,finished_at,results FROM operations_qa_runs WHERE run_id LIKE 'integration-check-%'");
 assert.equal(qaRows.rowCount,1);
 assert.match(qaRows.rows[0].run_id,/^integration-check-[0-9a-f-]{36}$/);
 assert.ok(qaRows.rows[0].finished_at);
 const {durationsMs,...persistedStatuses}=qaRows.rows[0].results;
 assert.deepEqual(persistedStatuses,{database:'passed',slack:'passed',groq:'passed',sheets:'not_configured',email:'not_configured',privateChannel:'verified'});
 assert.deepEqual(Object.keys(durationsMs).sort(),['database','groq','privateChannel','slack']);
 for(const ms of Object.values(durationsMs)) assert(Number.isInteger(ms) && ms>=0 && ms<=60000);
 // Validate the production history query on the disposable DB: stable tie order,
 // bounded rows, fixed statuses and separation from synthetic QA runs.
 const {readIntegrationHistory}=await import('../src/dashboard/integration-history.js');
 await p.query("INSERT INTO operations_qa_runs(run_id,started_at,finished_at,results) SELECT 'integration-check-history-'||LPAD(i::text,2,'0'),NOW()-INTERVAL '2 days',CASE WHEN i=24 THEN NULL ELSE NOW()-INTERVAL '2 days'+INTERVAL '1 minute' END,jsonb_build_object('database',CASE WHEN i=6 THEN 'failed' ELSE 'passed' END,'email','accepted','slack','passed','groq','INVALID_VALUE','providerId','FORBIDDEN') FROM generate_series(0,24) i");
 await p.query("INSERT INTO operations_qa_runs(run_id,started_at,finished_at,results) VALUES('synthetic-qa-history',NOW()+INTERVAL '1 minute',NOW()+INTERVAL '1 minute','{}'::jsonb)");
 const history=await readIntegrationHistory(p);
 assert.equal(history.length,20);
 assert.equal(history[0].results.groq,'passed');assert.equal(history[1].finished_at,null);
 assert.equal(history[19].results.database,'failed'); // newest actual + IDs 24 through 06
 assert.equal(history[1].results.groq,null);
 assert(!Object.hasOwn(history[1],'run_id'));assert(!Object.hasOwn(history[1].results,'providerId'));
 assert(!JSON.stringify(history).includes('FORBIDDEN'));assert(!JSON.stringify(history).includes('INVALID_VALUE'));
 // Actual incident-triage transaction against disposable ledger only.
 const {createIncidentTriage,incidentTriageResponse}=await import('../src/services/incident-triage.js');
 const snapshot=async()=>JSON.stringify((await p.query('SELECT run_id,started_at,finished_at,results FROM operations_qa_runs ORDER BY run_id')).rows);
 const beforeTriage=await snapshot();
 const triage=await createIncidentTriage()({ready:true,stopping:false,readOnly:false,pool:p,webClient:{conversations:{info:async()=>({ok:true,channel:{id:'CDUMMY',name:'agent-operations',is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}})}}},{text:'triage',userId:'UDUMMY',channelId:'CDUMMY'},{OPERATIONS_QA_ENABLED:'true',SLACK_OPERATOR_IDS:'UDUMMY',SLACK_PRIVATE_CHANNEL_ID:'CDUMMY'});
 assert.equal(triage.status,'found');assert.equal(triage.pending,1);assert.equal(triage.freshness,'recent');
 const triageText=incidentTriageResponse(triage).text;
 assert.match(triageText,/Pending claim/);assert.match(triageText,/not configured/);assert.doesNotMatch(triageText,/FORBIDDEN|INVALID_VALUE|integration-check-history/);
 assert.equal(await snapshot(),beforeTriage);
 // Existing fresh claim + 19 ten-minute-old claims reaches the rolling budget.
 // Pending and completed rows count; the 2-day-old history cannot affect it.
 await p.query("INSERT INTO operations_qa_runs(run_id,started_at,finished_at,results) SELECT 'integration-check-budget-fixture-'||i,NOW()-INTERVAL '10 minutes',CASE WHEN i%2=0 THEN NULL ELSE NOW()-INTERVAL '9 minutes' END,'{}'::jsonb FROM generate_series(1,19) i");
 const budgetResult=await checkProduction(qaAgent(),qaEnv);
 assert.equal(budgetResult.skipReason,'daily_budget');
 assert.equal(qaPosts,1);
 assert.equal((await p.query("SELECT COUNT(*)::int AS count FROM operations_qa_runs WHERE run_id LIKE 'integration-check-%' AND started_at >= NOW()-INTERVAL '24 hours'")).rows[0].count,20);



 const old=await db.getMemberById('ULEGACY');assert.equal(old.fit_score,12);for(const k of ['auto_action','crm_sync_state','review_state','follow_up_claimed_at','follow_up_notified_at'])assert.ok(k in old,k);
 const member={id:'USYNTHETIC',name:'Synthetic member',email:'not-real@example.invalid',title:'QA'};
 const a={fitScore:0,insights:['test'],recommendations:['test']};
 const id=await db.saveMemberAnalysis(member,a,[]);assert.equal((await db.getAnalysisById(id)).fit_score,0);
 await db.markAsSentToSlack(id);assert.equal((await db.getAnalysisById(id)).sent_to_slack,true);
 const same=await db.saveMemberAnalysis(member,{...a,fitScore:85},[]);assert.equal(same,id);assert.equal((await db.getAnalysisById(id)).sent_to_slack,false);
 let release,started;const gate=new Promise(r=>release=r);const acquired=new Promise(r=>started=r);
 const first=db.withMemberAnalysisLock(member.id,async()=>{started();await gate;return 'held';});await acquired;
 try{assert.equal(await db.withMemberAnalysisLock(member.id,async()=>{throw Error('overlapping task ran')}),null);}finally{release();}
 assert.equal(await first,'held');
 assert.equal(await db.withMemberAnalysisLock(member.id,async()=>42),42);await assert.rejects(db.withMemberAnalysisLock(member.id,async()=>{throw Error('synthetic rollback')}));assert.equal(await db.withMemberAnalysisLock(member.id,async()=>43),43);
 const claims=await Promise.all(Array.from({length:12},()=>db.claimAutomaticAction(id,'tag_sales')));assert.equal(claims.filter(Boolean).length,1);assert.equal((await db.getAnalysisById(id)).auto_action,'tag_sales_pending');
 await db.markAutomaticAction(id,'tag_sales_uncertain','test provider ambiguity');assert.equal(await db.claimAutomaticAction(id,'tag_sales'),false);
 const crm=await Promise.all(Array.from({length:12},()=>db.claimCRMSync(id)));assert.equal(crm.filter(Boolean).length,1);await db.markCRMSync(id,'sent');await db.markCRMSync(id,'uncertain');assert.equal((await db.getAnalysisById(id)).crm_sync_state,'sent');assert.equal(await db.claimCRMSync(id),false);
 const ignoredId=await db.saveMemberAnalysis({...member,id:'UIGNORE'},a,[]);await db.markReviewed(ignoredId,'UOPERATOR');assert.equal(await db.claimAutomaticAction(ignoredId,'tag_sales'),false);assert.equal(await db.claimCRMSync(ignoredId),false);
 assert.equal(Number((await p.query("SELECT COUNT(*) FROM member_analyses WHERE member_id='USYNTHETIC'")).rows[0].count),1);
 // Member operations remain disabled even in writable production mode.
 // The existing database fixture exercises persistence primitives only.
 const agent=Object.create(SlackAIAgent.prototype);
 agent.readOnly=false;
 const deny=()=>{throw Error('Unexpected member-data access');};
 for(const key of ['dependencies','pool','webClient','sheetsAuth','groq','queue'])Object.defineProperty(agent,key,{get:deny});
 assert.equal(await agent.syncCRM(id,'UOPERATOR'),'consent_required');
 assert.equal(await agent.analyzeAndPostMember({...member,id:'UE2ESYNTH'}),null);
 assert.equal(await agent.sendDailyDigest(),false);
 assert.equal(await db.getMemberById('UE2ESYNTH'),null);
 const preserved=await db.getMemberById('USYNTHETIC');
 assert.equal(preserved.fit_score,85);
 assert.equal(preserved.crm_sync_state,'sent');

 }finally{await db.closeDatabase();}
});
