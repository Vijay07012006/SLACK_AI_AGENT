import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import pg from 'pg';
import {initTenantAccess} from '../src/services/tenant-access.js';
import {initTenantSessions} from '../src/services/tenant-sessions.js';
import {initTenantWorkflows,createTenantWorkflowStore} from '../src/services/tenant-workflows.js';
import {initTenantExecutionIntents,createTenantExecutionIntentStore,assertTenantExecutionIntentRuntime} from '../src/services/tenant-execution-intents.js';
const root=new URL(process.env.SLACK_AGENT_TEST_DATABASE_URI??'invalid:');
if(!['postgres:','postgresql:'].includes(root.protocol)||root.hostname!=='127.0.0.1'||!/^\/slack_agent_test_[a-z0-9_]+$/.test(root.pathname)||root.search||root.hash)throw Error('Dedicated literal loopback test database required');
const pool=u=>new pg.Pool({connectionString:u.toString(),ssl:false,max:4,connectionTimeoutMillis:3000});
test('actual PostgreSQL immutable distinct approval, exact execution intent, generation revocation and isolation',async()=>{
 const stamp=randomBytes(8).toString('hex'),name='slack_agent_test_intent_'+stamp,admin=pool(root),uri=new URL(root);uri.pathname='/'+name;
 let db,created=false;const roles=[],pools=[];
 try{
  assert.equal((await admin.query('SELECT current_database() AS db')).rows[0].db,root.pathname.slice(1));
  await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');created=true;db=pool(uri);
  const c=await db.connect();try{await c.query('BEGIN');await initTenantAccess(c);await initTenantSessions(c);await initTenantWorkflows(c);await c.query('COMMIT');}finally{c.release();}
  const a=randomUUID(),b=randomUUID(),requester=randomUUID(),approver=randomUUID(),otherRequester=randomUUID(),otherOwner=randomUUID(),viewer=randomUUID(),template=randomUUID(),sameRun=randomUUID();
  const who=(w,p)=>({workspaceId:w,principalId:p});
  for(const workspace of [a,b])await db.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active')",[workspace]);
  for(const [workspace,principal,role] of [[a,requester,'operator'],[a,approver,'owner'],[a,viewer,'viewer'],[b,otherRequester,'operator'],[b,otherOwner,'owner']])await db.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$2,$3,'active')",[workspace,principal,role]);
  const makeRole=async(key,read,write)=>{
   const role='execution_lab_'+key+'_'+stamp,password=randomBytes(32).toString('hex'),u=new URL(uri);u.username=role;u.password=password;
   await db.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+password+"'");roles.push(role);
   await db.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
   await db.query('GRANT SELECT ON '+read.split(',').map(t=>'agent_tenant.'+t).join(',')+' TO '+role);
   await db.query('GRANT SELECT,INSERT ON '+write.split(',').map(t=>'agent_tenant.'+t).join(',')+' TO '+role);
   const p=pool(u);pools.push(p);return {p,role};
  };
  const flowRole=await makeRole('flow','workspaces,memberships','workflow_templates,workflow_revisions,workflow_proposals,workflow_approvals');
  const flow=createTenantWorkflowStore(flowRole.p);
  for(const [workspace,owner] of [[a,approver],[b,otherOwner]])assert.equal((await flow.createTemplate(who(workspace,owner),template,['database','release_evidence'])).status,'created');
  const historical=randomUUID();
  assert.equal((await flow.propose(who(a,requester),historical,template,1)).status,'proposed');
  assert.equal((await flow.approve(who(a,approver),historical)).status,'approved');
  // Existing rows are not retroactively stamped, so cannot become executable.
  const setup=await db.connect();try{await setup.query('BEGIN');await initTenantExecutionIntents(setup);await setup.query('COMMIT');}finally{setup.release();}
  const intentRole=await makeRole('intent','workspaces,memberships,workflow_proposals,workflow_revisions,workflow_approvals','workflow_execution_intents');
  const store=createTenantExecutionIntentStore(intentRole.p);
  const input=(runId,opts={})=>({runId,templateId:template,revision:1,scheduledAt:null,confirm:true,...opts});
  assert.deepEqual(await store.confirm(who(a,requester),input(historical)),{status:'denied'});
  assert.equal((await db.query('SELECT actor_generation FROM agent_tenant.workflow_proposals WHERE workspace_id=$1 AND run_id=$2',[a,historical])).rows[0].actor_generation,null);
  const prepare=async(w,req,owner,run= randomUUID())=>{
   assert.equal((await flow.propose(who(w,req),run,template,1)).status,'proposed');
   assert.equal((await flow.approve(who(w,owner),run)).status,'approved');return run;
  };
  await prepare(a,requester,approver,sameRun);await prepare(b,otherRequester,otherOwner,sameRun);
  assert.deepEqual(await store.confirm(who(a,approver),input(sameRun)),{status:'denied'});
  assert.deepEqual(await store.confirm(who(a,viewer),input(sameRun)),{status:'denied'});
  assert.deepEqual(await store.confirm(who(a,otherRequester),input(sameRun)),{status:'denied'});
  assert.deepEqual(await store.confirm(who(a,requester),input(sameRun,{revision:2})),{status:'denied'});
  const outcomes=await Promise.all(Array.from({length:4},()=>store.confirm(who(a,requester),input(sameRun))));
  assert.equal(outcomes.filter(x=>x.status==='confirmed').length,1);
  assert.deepEqual(outcomes.find(x=>x.status==='confirmed'),{status:'confirmed',stepCount:2,attemptBudget:4});
  assert.equal((await store.confirm(who(b,otherRequester),input(sameRun,{scheduledAt:new Date(Date.now()+60000).toISOString()}))).status,'confirmed');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_execution_intents WHERE run_id=$1',[sameRun])).rows[0].n,2);
  const own=await intentRole.p.connect();try{
   await assertTenantExecutionIntentRuntime(own);assert.equal((await own.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_execution_intents')).rows[0].n,0);
   await own.query('BEGIN');await own.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[a,requester]);
   assert.equal((await own.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_execution_intents')).rows[0].n,1);
   assert.equal((await own.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_execution_intents WHERE workspace_id=$1',[b])).rows[0].n,0);
   await own.query('ROLLBACK');await assert.rejects(own.query('UPDATE agent_tenant.workflow_execution_intents SET attempt_budget=2'),e=>e.code==='42501');
   await assert.rejects(own.query('DELETE FROM agent_tenant.workflow_execution_intents'),e=>e.code==='42501');
   await assert.rejects(own.query('SELECT * FROM agent_tenant.workflow_templates'),e=>e.code==='42501');
  }finally{own.release();}
  const unapproved=randomUUID();await flow.propose(who(a,requester),unapproved,template,1);
  assert.equal((await flow.approve(who(a,requester),unapproved)).status,'denied');
  assert.equal((await store.confirm(who(a,requester),input(unapproved))).status,'denied');
  const staleApprover=await prepare(a,requester,approver);
  await db.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[a,approver]);
  await db.query("UPDATE agent_tenant.memberships SET state='active' WHERE workspace_id=$1 AND principal_id=$2",[a,approver]);
  assert.equal((await store.confirm(who(a,requester),input(staleApprover))).status,'denied');
  const staleRequester=await prepare(a,requester,approver);
  await db.query("UPDATE agent_tenant.memberships SET role='viewer' WHERE workspace_id=$1 AND principal_id=$2",[a,requester]);
  await db.query("UPDATE agent_tenant.memberships SET role='operator' WHERE workspace_id=$1 AND principal_id=$2",[a,requester]);
  assert.equal((await store.confirm(who(a,requester),input(staleRequester))).status,'denied');
  const future=await prepare(a,requester,approver);
  assert.equal((await store.confirm(who(a,requester),input(future,{scheduledAt:new Date(Date.now()+48*3600000).toISOString()}))).status,'conflict');
  assert.equal((await store.confirm(who(a,requester),input(future,{scheduledAt:new Date(Date.now()-10000).toISOString()}))).status,'conflict');
  await db.query('GRANT SELECT ON agent_tenant.workflow_templates TO '+intentRole.role);
  await assert.rejects(store.confirm(who(a,requester),input(future)),/privilege check failed/);
  await db.query('REVOKE SELECT ON agent_tenant.workflow_templates FROM '+intentRole.role);
  await db.query("UPDATE agent_tenant.workspaces SET state='suspended' WHERE id=$1",[a]);
  await db.query("UPDATE agent_tenant.workspaces SET state='active' WHERE id=$1",[a]);
  assert.equal((await store.confirm(who(a,requester),input(future))).status,'denied');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_execution_intents')).rows[0].n,2);
  console.log('PASS tenant-composite execution intents, distinct approval, historical denial, replay, generation revocation, scheduling, isolation and privilege drift; no execution');
 }finally{
  for(const p of pools.reverse())await p.end();if(db)await db.end();
  if(created)await admin.query('DROP DATABASE '+name);
  for(const role of roles.reverse())await admin.query('DROP ROLE '+role);
  await admin.end();
 }
});
