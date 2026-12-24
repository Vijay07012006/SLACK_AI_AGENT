import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {createMigrationScope,planLegacyMigration,confirmReviewedTemplateImport} from '../src/services/tenant-migration-plan.js';
import {initTenantMigrationReceipts,createTenantMigrationStore,assertTenantMigrationRuntime} from '../src/services/tenant-migration-receipts.js';
import {initTenantAccess} from '../src/services/tenant-access.js';
import {initTenantPreferences,createTenantPreferenceStore} from '../src/services/tenant-preferences.js';
import {initTenantWorkflows,createTenantWorkflowStore} from '../src/services/tenant-workflows.js';
import {initWorkspacePreferences} from '../src/services/workspace-preferences.js';
import {initWorkflowTemplates} from '../src/services/workflow-templates.js';

// This lab creates fresh disposable databases on a loopback-only test server.
// It never accepts a production URL, database name, files or external provider.
const root=new URL(process.env.SLACK_AGENT_TEST_DATABASE_URI??'invalid:');
if(!['postgres:','postgresql:'].includes(root.protocol)||root.hostname!=='127.0.0.1'||!/^\/slack_agent_test_[a-z0-9_]+$/.test(root.pathname)||root.search||root.hash)throw Error('Dedicated literal loopback test database required');
const owner='ULIFECYCLE',channel='CLIFECYCLE',team='TLIFECYCLE';
const env={SLACK_PRIVATE_CHANNEL_ID:channel,SLACK_OPERATOR_IDS:owner};
const facts={auth:{ok:true,team_id:team,user_id:'UBOT',bot_id:'BLIFECYCLE'},user:{ok:true,user:{id:owner,team_id:team,is_owner:true,deleted:false,is_bot:false,is_restricted:false,is_ultra_restricted:false}},channel:{ok:true,channel:{id:channel,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}},members:{ok:true,members:[owner]}};
const proof=()=>createMigrationScope(facts,owner,env);
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const pool=uri=>new pg.Pool({connectionString:uri.toString(),ssl:false,max:2,connectionTimeoutMillis:3000});
const uriFor=name=>{const u=new URL(root);u.pathname='/'+name;return u;};
const sessionIdentity=p=>({workspaceId:p.workspaceId,principalId:p.principalId});

test('synthetic legacy review, isolated logical backup/restore, scope isolation and replay controls',async()=>{
 const stamp=randomBytes(8).toString('hex'),sourceName='slack_agent_test_lifecycle_src_'+stamp,targetName='slack_agent_test_lifecycle_dst_'+stamp;
 const admin=pool(root),databases=[],roles=[],pools=[];let dir;
 try{
  const actual=(await admin.query("SELECT current_database() AS db")).rows[0].db;
  assert.equal(actual,root.pathname.slice(1)); // Exact protected test namespace.
  for(const name of [sourceName,targetName]){
   await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');databases.push(name);
  }
  const source=pool(uriFor(sourceName)),restore=pool(uriFor(targetName));pools.push(source,restore);
  for(const [db,name] of [[source,sourceName],[restore,targetName]]){
   const c=await db.connect();
   try{assert.equal((await c.query('SELECT current_database() AS db')).rows[0].db,name);
    assert.equal((await c.query("SELECT to_regclass('public.workspace_preferences') AS table")).rows[0].table,null);
    await c.query('BEGIN');await initWorkspacePreferences(c);await initWorkflowTemplates(c);await initTenantAccess(c);await initTenantPreferences(c);await initTenantWorkflows(c);await initTenantMigrationReceipts(c);await c.query('COMMIT');
   }catch(e){await c.query('ROLLBACK').catch(()=>{});throw e;}finally{c.release();}
  }
  const p=proof(),identity=sessionIdentity(p),unknown='a'.repeat(64),good=randomUUID(),archived=randomUUID(),foreign=randomUUID(),other={workspaceId:randomUUID(),principalId:randomUUID()};
  await source.query("INSERT INTO public.workspace_preferences(namespace,observation_minutes,density) VALUES($1,15,'compact'),($2,60,'comfortable')",[p.namespace,unknown]);
  await source.query("INSERT INTO public.workspace_workflow_templates(slot,namespace,template_id,definition_version,steps,version,archived_at) VALUES(1,$1,$2,'readiness.v1',ARRAY['database','release_evidence'],3,NULL),(2,$1,$3,'readiness.v1',ARRAY['database'],1,clock_timestamp()+INTERVAL '1 second'),(3,$4,$5,'readiness.v1',ARRAY['database'],0,NULL)",[p.namespace,good,archived,unknown,foreign]);
  const sc=await source.connect();let snapshot;
  try{
   await sc.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
   snapshot={preferences:(await sc.query('SELECT namespace,observation_minutes AS "observationMinutes",density FROM public.workspace_preferences ORDER BY namespace')).rows,
    templates:(await sc.query('SELECT namespace,template_id AS id,definition_version AS "definitionVersion",steps,version,archived_at IS NOT NULL AS archived FROM public.workspace_workflow_templates ORDER BY template_id')).rows};
   await sc.query('COMMIT');
  }finally{sc.release();}
  const plan=planLegacyMigration(p,snapshot,{preferencesPresent:false,templateIds:[]});
  assert.equal(plan.status,'review_required');assert.equal(plan.imports.templates.length,1);assert.equal(plan.imports.templates[0].id,good);
  assert.equal(plan.counts.unmappedTemplates,1);assert.equal(plan.counts.archivedTemplates,1);assert.equal(plan.counts.unmappedPreferences,1);
  // Minimal logical backup of the explicitly reviewed synthetic proposal, not
  // a full cluster dump. No session, provider, member or OAuth tables exported.
  dir=await mkdtemp(join(tmpdir(),'tenant-lifecycle-lab-'));
  const file=join(dir,'reviewed-fixture.json'),bytes=Buffer.from(JSON.stringify(plan));
  const checksum=digest(bytes);
  await writeFile(file,bytes,{mode:0o600,flag:'wx'});
  assert.equal((await stat(file)).mode&0o777,0o600);
  const restoredBytes=await readFile(file);assert.equal(digest(restoredBytes),checksum);
  const reviewed=JSON.parse(restoredBytes);assert.deepEqual(reviewed,JSON.parse(JSON.stringify(plan)));
  // Synthetic explicit approval occurs here, only inside a disposable test.
  assert.equal(reviewed.digest,plan.digest);
  for(const who of [identity,other]){
   await restore.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active')",[who.workspaceId]);
   await restore.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$2,'owner','active')",[who.workspaceId,who.principalId]);
  }
  for(const [key,grants,tables] of [['pref','SELECT,INSERT,UPDATE','workspace_preferences'],['wf','SELECT,INSERT','workflow_templates,workflow_revisions,workflow_proposals,workflow_approvals']]){
   const role='lifecycle_lab_'+key+'_'+stamp,password=randomBytes(32).toString('hex'),u=uriFor(targetName);u.username=role;u.password=password;
   await restore.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+password+"'");
   roles.push(role);
   await restore.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
   await restore.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+role);
   await restore.query('GRANT '+grants+' ON '+tables.split(',').map(t=>'agent_tenant.'+t).join(',')+' TO '+role);
   pools.push(pool(u));
  }
  const prefs=createTenantPreferenceStore(pools[2]),workflows=createTenantWorkflowStore(pools[3]);
  assert.equal((await prefs.save(identity,reviewed.imports.preferences,null)).status,'saved');
  for(const t of reviewed.imports.templates)assert.deepEqual(await workflows.createTemplate(identity,t.id,t.steps),{status:'created',revision:1});
  const actualPrefs=await prefs.read(identity);
  assert.deepEqual(actualPrefs.preferences,{...reviewed.imports.preferences,version:0});
  const list=await workflows.list(identity);assert.equal(list.templates.length,1);assert.equal(list.templates[0].template_id,good);assert.equal(list.templates[0].revision,1);assert.deepEqual(list.templates[0].steps,reviewed.imports.templates[0].steps);assert.deepEqual(list.proposals,[]);
  assert.equal((await prefs.read(other)).preferences.version,null);
  assert.deepEqual((await workflows.list(other)).templates,[]);
  assert.equal((await workflows.list({workspaceId:other.workspaceId,principalId:identity.principalId})).status,'denied');
  assert.equal((await prefs.save(identity,reviewed.imports.preferences,null)).status,'conflict');
  assert.equal((await workflows.createTemplate(identity,good,['database'])).status,'conflict');
  const replay=planLegacyMigration(proof(),snapshot,{preferencesPresent:true,templateIds:[good]});
  assert.equal(replay.imports.preferences,null);assert.equal(replay.imports.templates.length,0);
  assert.equal(replay.counts.preferenceConflict,1);assert.equal(replay.counts.templateConflicts,1);
  assert.equal((await source.query('SELECT count(*)::int AS n FROM public.workspace_workflow_templates')).rows[0].n,3);
  assert.equal((await source.query('SELECT count(*)::int AS n FROM public.workspace_preferences')).rows[0].n,2);
  // A distinct, target-only ordinary role cannot read legacy or preferences,
  // cannot propose, approve, execute, rewrite or delete. Actual atomic apply
  // uses a fresh reviewed snapshot and records its first revision and receipt.
  const migrationRole='lifecycle_lab_migrate_'+stamp, migrationPassword=randomBytes(32).toString('hex'),migrationUri=uriFor(targetName);
  migrationUri.username=migrationRole;migrationUri.password=migrationPassword;
  await restore.query('CREATE ROLE '+migrationRole+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+migrationPassword+"'");
  roles.push(migrationRole);
  await restore.query('GRANT USAGE ON SCHEMA agent_tenant TO '+migrationRole);
  await restore.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+migrationRole);
  await restore.query('GRANT SELECT,INSERT ON agent_tenant.workflow_templates,agent_tenant.workflow_revisions,agent_tenant.migration_receipts TO '+migrationRole);
  const migrationPool=pool(migrationUri);pools.push(migrationPool);
  const migration=createTenantMigrationStore(migrationPool);
  const mClient=await migrationPool.connect();
  try{
   await assertTenantMigrationRuntime(mClient);
   assert.equal((await mClient.query('SELECT count(*)::int AS n FROM agent_tenant.migration_receipts')).rows[0].n,0);
   await assert.rejects(mClient.query('SELECT namespace FROM public.workspace_preferences'),e=>e.code==='42501');
   await assert.rejects(mClient.query('SELECT * FROM agent_tenant.workflow_proposals'),e=>e.code==='42501');
  }finally{mClient.release();}
  const candidate=randomUUID(),dup=randomUUID(),rollbackId=randomUUID(),staleId=randomUUID();
  await source.query("INSERT INTO public.workspace_workflow_templates(slot,namespace,template_id,definition_version,steps,version) VALUES(4,$1,$2,'readiness.v1',ARRAY['database','recorded_diagnostics'],9),(5,$1,$3,'readiness.v1',ARRAY['database','release_evidence'],1),(6,$1,$4,'readiness.v1',ARRAY['database'],0)",[p.namespace,candidate,dup,rollbackId]);
  const workflowSnapshot={preferences:[],templates:(await source.query('SELECT namespace,template_id AS id,definition_version AS "definitionVersion",steps,version,archived_at IS NOT NULL AS archived FROM public.workspace_workflow_templates WHERE namespace=$1 ORDER BY template_id',[p.namespace])).rows};
  const issue=async(id,forcedIds)=>{
   const target=(await workflows.list(identity)).templates.map(t=>t.template_id);
   const plan=planLegacyMigration(proof(),workflowSnapshot,{preferencesPresent:true,templateIds:forcedIds??target});
   return confirmReviewedTemplateImport(plan,proof(),{digest:plan.digest,templateId:id,confirm:true});
  };
  const approved=await issue(candidate);
  assert.ok(approved);assert.deepEqual(await migration.apply({...approved}),{status:'denied'});
  assert.deepEqual(await migration.apply(approved),{status:'created',revision:1});
  assert.deepEqual(await migration.apply(approved),{status:'denied'});
  const receipts=await restore.query('SELECT template_id,revision,reviewed_by,legacy_version FROM agent_tenant.migration_receipts');
  assert.deepEqual(receipts.rows,[{template_id:candidate,revision:1,reviewed_by:identity.principalId,legacy_version:9}]);
  assert.equal((await workflows.list(identity)).templates.filter(x=>x.template_id===candidate)[0].revision,1);
  assert.equal((await workflows.list(other)).templates.length,0);
  assert.equal((await migration.apply(await issue(dup))).status,'duplicate');
  const stale=await issue(rollbackId);assert.ok(stale);
  assert.equal((await workflows.createTemplate(identity,staleId,['database','release_evidence','recorded_diagnostics'])).status,'created');
  assert.deepEqual(await migration.apply(stale),{status:'conflict'});
  const rollback=await issue(rollbackId);assert.ok(rollback);
  // A failure at the final audited receipt insert must roll back root and
  // revision too, not leave a half-import. Only disposable test DDL.
  await restore.query("CREATE FUNCTION agent_tenant.lab_reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture failure'; END $$");
  await restore.query("CREATE TRIGGER lab_reject_receipt BEFORE INSERT ON agent_tenant.migration_receipts FOR EACH ROW EXECUTE FUNCTION agent_tenant.lab_reject_receipt()");
  await assert.rejects(migration.apply(rollback),/fixture failure/);
  assert.equal((await workflows.list(identity)).templates.some(x=>x.template_id===rollbackId),false);
  assert.equal((await restore.query('SELECT count(*)::int AS n FROM agent_tenant.migration_receipts')).rows[0].n,1);
  await restore.query('DROP TRIGGER lab_reject_receipt ON agent_tenant.migration_receipts');
  await restore.query('DROP FUNCTION agent_tenant.lab_reject_receipt()');
  const revoked=await issue(rollbackId);assert.ok(revoked);
  await restore.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[identity.workspaceId,identity.principalId]);
  assert.equal((await migration.apply(revoked)).status,'denied');
  await restore.query("UPDATE agent_tenant.memberships SET state='active' WHERE workspace_id=$1 AND principal_id=$2",[identity.workspaceId,identity.principalId]);
  const drift=await issue(rollbackId);assert.ok(drift);
  await restore.query('GRANT SELECT ON agent_tenant.workflow_proposals TO '+migrationRole);
  await assert.rejects(migration.apply(drift),/privilege check failed/);
  await restore.query('REVOKE SELECT ON agent_tenant.workflow_proposals FROM '+migrationRole);
  const mc=await migrationPool.connect();
  try{
   await mc.query('BEGIN');await mc.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[other.workspaceId,other.principalId]);
   assert.equal((await mc.query('SELECT count(*)::int AS n FROM agent_tenant.migration_receipts')).rows[0].n,0);
   await mc.query('ROLLBACK');
   await assert.rejects(mc.query('DELETE FROM agent_tenant.migration_receipts'),e=>e.code==='42501');
   await assert.rejects(mc.query('UPDATE agent_tenant.migration_receipts SET legacy_version=0'),e=>e.code==='42501');
  }finally{mc.release();}
  // Concurrent append: a prior lock holder changes a definition without
  // changing template IDs. Apply must see that commit after acquiring the
  // shared lock, and reject the now-duplicate reviewed candidate.
  const concurrent=await issue(rollbackId);assert.ok(concurrent);
  const appender=await pools[3].connect();let pending;
  try{
   await appender.query('BEGIN');
   await appender.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[identity.workspaceId,identity.principalId]);
   await appender.query("SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-workflow-v1:' || $1))",[identity.workspaceId]);
   await appender.query("INSERT INTO agent_tenant.workflow_revisions(workspace_id,template_id,revision,definition_version,steps,created_by) VALUES($1,$2,2,'readiness.v1',ARRAY['database'],$3)",[identity.workspaceId,good,identity.principalId]);
   pending=migration.apply(concurrent);
   // Detect the actual lock wait rather than assume timing.
   let waiting=false;
   for(let i=0;i<50&&!waiting;i++){
    waiting=(await restore.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename=$1 AND wait_event_type='Lock' AND wait_event='advisory') AS waiting",[migrationRole])).rows[0].waiting;
    if(!waiting)await new Promise(r=>setTimeout(r,20));
   }
   assert.equal(waiting,true);
   await appender.query('COMMIT');
   assert.deepEqual(await pending,{status:'duplicate'});
  }finally{await appender.query('ROLLBACK').catch(()=>{});appender.release();if(pending)await pending.catch(()=>{});}
  assert.equal((await workflows.list(identity)).templates.some(x=>x.template_id===rollbackId),false);
  assert.equal((await restore.query('SELECT count(*)::int AS n FROM agent_tenant.migration_receipts')).rows[0].n,1);
  assert.equal((await source.query('SELECT count(*)::int AS n FROM public.workspace_workflow_templates')).rows[0].n,6);
  const audit={status:'synthetic_rehearsal_passed',reviewedPreferences:1,reviewedTemplates:1,retainedUnmapped:2,retainedArchived:1,sourceUnchanged:true,restored:true,scopeIsolation:true,replayDenied:true,atomicReceipt:true,staleInventoryDenied:true,duplicateDenied:true,rollbackVerified:true,revocationDenied:true,privilegeDriftDenied:true,concurrentAppendDenied:true};
  assert.equal(audit.status,'synthetic_rehearsal_passed');
  console.log(JSON.stringify(audit));
 }finally{
  for(const p of pools.reverse())await p.end();
  // Only the two cryptographically unique databases created above are removed.
  for(const name of databases.reverse())await admin.query('DROP DATABASE '+name);
  for(const role of roles.reverse())await admin.query('DROP ROLE '+role);
  await admin.end();if(dir)await rm(dir,{recursive:true,force:true});
 }
});
