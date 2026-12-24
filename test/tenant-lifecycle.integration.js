import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {createMigrationScope,planLegacyMigration} from '../src/services/tenant-migration-plan.js';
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
    await c.query('BEGIN');await initWorkspacePreferences(c);await initWorkflowTemplates(c);await initTenantAccess(c);await initTenantPreferences(c);await initTenantWorkflows(c);await c.query('COMMIT');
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
  const audit={status:'synthetic_rehearsal_passed',reviewedPreferences:1,reviewedTemplates:1,retainedUnmapped:2,retainedArchived:1,sourceUnchanged:true,restored:true,scopeIsolation:true,replayDenied:true};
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
