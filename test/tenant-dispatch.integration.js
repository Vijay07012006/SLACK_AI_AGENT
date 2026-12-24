import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes,createHash} from 'node:crypto';
import pg from 'pg';
import {initTenantAccess} from '../src/services/tenant-access.js';
import {initTenantSessions} from '../src/services/tenant-sessions.js';
import {initTenantWorkflows,createTenantWorkflowStore} from '../src/services/tenant-workflows.js';
import {initTenantExecutionIntents,createTenantExecutionIntentStore} from '../src/services/tenant-execution-intents.js';
import {initTenantDispatch,createTenantDispatchStore,assertTenantDispatchRuntime} from '../src/services/tenant-dispatch.js';
import {createTenantReadinessWorker} from '../src/services/tenant-readiness-worker.js';
const root=new URL(process.env.SLACK_AGENT_TEST_DATABASE_URI??'invalid:');
if(!['postgres:','postgresql:'].includes(root.protocol)||root.hostname!=='127.0.0.1'||!/^\/slack_agent_test_[a-z0-9_]+$/.test(root.pathname)||root.search||root.hash)throw Error('Dedicated literal loopback test database required');
const pool=u=>new pg.Pool({connectionString:u.toString(),ssl:false,max:5,connectionTimeoutMillis:3000});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
test('real tenant dispatch scoped fencing, retry, cancellation, revocation, budget and uncertain lease',async()=>{
 const stamp=randomBytes(8).toString('hex'),name='slack_agent_test_dispatch_'+stamp,admin=pool(root),uri=new URL(root);uri.pathname='/'+name;
 let db,created=false;const roles=[],pools=[];
 try{
  assert.equal((await admin.query('SELECT current_database() AS db')).rows[0].db,root.pathname.slice(1));
  await admin.query('CREATE DATABASE '+name+' TEMPLATE template0');created=true;db=pool(uri);
  const c=await db.connect();try{await c.query('BEGIN');await initTenantAccess(c);await initTenantSessions(c);await initTenantWorkflows(c);await initTenantExecutionIntents(c);await initTenantDispatch(c);await c.query('COMMIT');}finally{c.release();}
  const a=randomUUID(),b=randomUUID(),requester=randomUUID(),requester2=randomUUID(),approver=randomUUID(),otherRequester=randomUUID(),otherOwner=randomUUID(),template=randomUUID(),oneStep=randomUUID(),sameRun=randomUUID();
  const who=(w,p)=>({workspaceId:w,principalId:p}),wa=who(a,requester),wa2=who(a,requester2),ao=who(a,approver),wb=who(b,otherRequester),bo=who(b,otherOwner);
  for(const workspace of [a,b])await db.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active')",[workspace]);
  for(const [workspace,principal,role] of [[a,requester,'operator'],[a,requester2,'operator'],[a,approver,'owner'],[b,otherRequester,'operator'],[b,otherOwner,'owner']])await db.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$2,$3,'active')",[workspace,principal,role]);
  const makeRole=async(key,read,write,update=false)=>{
   const role='dispatch_lab_'+key+'_'+stamp,password=randomBytes(32).toString('hex'),u=new URL(uri);u.username=role;u.password=password;
   await db.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+password+"'");roles.push(role);
   await db.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
   await db.query('GRANT SELECT ON '+read.split(',').map(t=>'agent_tenant.'+t).join(',')+' TO '+role);
   await db.query('GRANT SELECT,INSERT'+(update?',UPDATE':'')+' ON '+write.split(',').map(t=>'agent_tenant.'+t).join(',')+' TO '+role);
   const p=pool(u);pools.push(p);return {p,role};
  };
  const flowRole=await makeRole('flow','workspaces,memberships','workflow_templates,workflow_revisions,workflow_proposals,workflow_approvals');
  const intentRole=await makeRole('intent','workspaces,memberships,workflow_proposals,workflow_revisions,workflow_approvals','workflow_execution_intents');
  const dispatchRole=await makeRole('dispatch','workspaces,memberships,workflow_execution_intents,workflow_revisions','workflow_dispatch_state,workflow_dispatch_budget',true);
  const flow=createTenantWorkflowStore(flowRole.p),intents=createTenantExecutionIntentStore(intentRole.p),store=createTenantDispatchStore(dispatchRole.p);
  for(const owner of [ao,bo]){
   assert.equal((await flow.createTemplate(owner,template,['database','release_evidence'])).status,'created');
   assert.equal((await flow.createTemplate(owner,oneStep,['database'])).status,'created');
  }
  const prepare=async(req,owner,def=oneStep,run=randomUUID(),scheduledAt=null)=>{
   assert.equal((await flow.propose(req,run,def,1)).status,'proposed');
   assert.equal((await flow.approve(owner,run)).status,'approved');
   assert.equal((await intents.confirm(req,{runId:run,templateId:def,revision:1,scheduledAt,confirm:true})).status,'confirmed');
   assert.equal((await store.enqueue(req,run)).status,'queued');
   return run;
  };
  await prepare(wa,ao,template,sameRun);await prepare(wb,bo,template,sameRun);
  assert.equal((await store.enqueue(wa,sameRun)).status,'queued');
  assert.equal((await store.claim(wa2,sameRun)).status,'denied');
  const claims=await Promise.all(Array.from({length:4},()=>store.claim(wa,sameRun)));
  assert.equal(claims.filter(x=>x.status==='claimed').length,1);
  const first=claims.find(x=>x.status==='claimed');
  assert.equal(first.step,'database');
  const digest=(await db.query('SELECT claim_hash FROM agent_tenant.workflow_dispatch_state WHERE workspace_id=$1 AND run_id=$2',[a,sameRun])).rows[0].claim_hash;
  assert.equal(digest,createHash('sha256').update('slack-agent:tenant-dispatch-lease:v1\0').update(first.lease).digest('hex'));
  assert.notEqual(digest,first.lease);
  assert.equal((await store.settle(wa,sameRun,{lease:randomBytes(32).toString('base64url'),version:first.version},'passed')).status,'denied');
  assert.equal((await store.settle(wa,sameRun,{...first,version:first.version+1},'passed')).status,'denied');
  assert.equal((await store.settle(wa,sameRun,first,'retryable')).status,'queued');
  assert.equal((await store.claim(wa,sameRun)).status,'not_due');
  const future=await prepare(wa,ao,oneStep,randomUUID(),new Date(Date.now()+60000).toISOString());
  assert.equal((await store.claim(wa,future)).status,'not_due');assert.equal((await store.cancel(ao,future)).status,'cancelled');
  // Start a separate claim that will be abandoned. Other checks continue
  // while its actual 30-second database lease expires.
  const abandoned=await prepare(wa,ao),abandonedClaim=await store.claim(wa,abandoned);
  assert.equal(abandonedClaim.status,'claimed');const leaseStart=Date.now();
  await delay(5100);
  const retry=await store.claim(wa,sameRun);assert.equal(retry.status,'claimed');assert.equal(retry.attempt,2);
  assert.equal((await store.settle(wa,sameRun,first,'passed')).status,'denied');
  assert.equal((await store.settle(wa,sameRun,retry,'passed')).status,'queued');
  const second=await store.claim(wa,sameRun);assert.equal(second.step,'release_evidence');
  assert.deepEqual(await store.settle(wa,sameRun,second,'passed'),{status:'succeeded',stepIndex:2,attemptsUsed:3,stepAttempt:0});
  assert.equal((await store.claim(wa,sameRun)).status,'succeeded');assert.equal((await store.settle(wa,sameRun,second,'passed')).status,'denied');
  const other=await store.claim(wb,sameRun);assert.equal(other.status,'claimed');assert.equal((await store.cancel(bo,sameRun)).status,'cancelled');
  assert.equal((await store.settle(wb,sameRun,other,'passed')).status,'denied');
  const cancelled=await prepare(wa,ao);const cancelledClaim=await store.claim(wa,cancelled);assert.equal(cancelledClaim.status,'claimed');
  assert.equal((await store.cancel(ao,cancelled)).status,'cancelled');assert.equal((await store.settle(wa,cancelled,cancelledClaim,'passed')).status,'denied');
  const uncertain=await prepare(wa,ao);const uc=await store.claim(wa,uncertain);
  assert.equal((await store.settle(wa,uncertain,uc,'uncertain')).status,'uncertain');assert.equal((await store.claim(wa,uncertain)).status,'uncertain');
  const exhausted=await prepare(wa,ao);let ec=await store.claim(wa,exhausted);
  assert.equal((await store.settle(wa,exhausted,ec,'retryable')).status,'queued');
  await delay(5100);ec=await store.claim(wa,exhausted);assert.equal(ec.attempt,2);
  assert.equal((await store.settle(wa,exhausted,ec,'retryable')).status,'failed');
  // A real lease expires without a worker result; do not reclaim or repeat it.
  await delay(Math.max(0,31000-(Date.now()-leaseStart)));
  assert.equal((await store.claim(wa,abandoned)).status,'uncertain');
  assert.equal((await store.settle(wa,abandoned,abandonedClaim,'passed')).status,'denied');
  // An actual fixed worker only returns bounded state, not its raw lease.
  const worker=createTenantReadinessWorker(dispatchRole.p);
  const realRun=await prepare(wa,ao,template);
  const evaluated=await worker.runOnce(wa,realRun);
  assert.deepEqual(evaluated,{status:'queued',stepIndex:1,stepAttempt:0,attemptsUsed:1});
  assert.equal(Object.hasOwn(evaluated,'lease'),false);
  assert.deepEqual(await worker.runOnce(wa,realRun),{status:'failed',stepIndex:1,stepAttempt:1,attemptsUsed:2,reason:'tenant_evidence_unavailable'});
  assert.equal((await worker.runOnce(wa,realRun)).status,'failed');
  const one=await prepare(wb,bo);assert.deepEqual(await worker.runOnce(wb,one),{status:'succeeded',stepIndex:1,stepAttempt:0,attemptsUsed:1});
  const diag=randomUUID();assert.equal((await flow.createTemplate(ao,diag,['database','recorded_diagnostics'])).status,'created');
  const diagRun=await prepare(wa,ao,diag);
  assert.equal((await worker.runOnce(wa,diagRun)).status,'queued');
  assert.equal((await worker.runOnce(wa,diagRun)).reason,'tenant_evidence_unavailable');
  const before=await prepare(wa,ao);const beforeClaim=await store.claim(wa,before);
  assert.equal((await store.evaluateAndSettle(wa,before,{...beforeClaim,version:beforeClaim.version+1})).status,'denied');
  assert.equal((await store.evaluateAndSettle(wb,before,beforeClaim)).status,'denied');
  assert.equal((await store.cancel(ao,before)).status,'cancelled');
  assert.equal((await store.evaluateAndSettle(wa,before,beforeClaim)).status,'denied');
  assert.equal((await store.evaluateAndSettle(wa,abandoned,abandonedClaim)).status,'denied');
  const derived=await prepare(wa,ao);const derivedClaim=await store.claim(wa,derived);
  // The claimed step is not caller-selected: even an adversarial extra field
  // cannot change the immutable database-only evaluator.
  assert.equal((await store.evaluateAndSettle(wa,derived,{...derivedClaim,step:'external_write'})).status,'succeeded');
  const revoked=await prepare(wa,ao);const rv=await store.claim(wa,revoked);
  await db.query("UPDATE agent_tenant.memberships SET state='revoked' WHERE workspace_id=$1 AND principal_id=$2",[a,approver]);
  assert.equal((await store.evaluateAndSettle(wa,revoked,rv)).status,'revoked');
  assert.equal((await store.settle(wa,revoked,rv,'passed')).status,'denied');
  await db.query("UPDATE agent_tenant.memberships SET state='active' WHERE workspace_id=$1 AND principal_id=$2",[a,approver]);
  assert.equal((await store.claim(wa,revoked)).status,'revoked');
  const connection=await dispatchRole.p.connect();
  try{
   await assertTenantDispatchRuntime(connection);
   assert.equal((await connection.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_dispatch_budget')).rows[0].n,0);
   await connection.query('BEGIN');await connection.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[a,requester2]);
   assert.equal((await connection.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_dispatch_budget WHERE workspace_id=$1',[b])).rows[0].n,0);
   assert.equal((await connection.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_dispatch_state WHERE workspace_id=$1',[a])).rows[0].n,0);
   assert.equal((await connection.query('SELECT count(*)::int AS n FROM agent_tenant.workflow_dispatch_budget WHERE workspace_id=$1',[a])).rows[0].n,1);
   await connection.query('ROLLBACK');
   await assert.rejects(connection.query('DELETE FROM agent_tenant.workflow_dispatch_budget'),e=>e.code==='42501');
   await assert.rejects(connection.query('SELECT * FROM agent_tenant.workflow_approvals'),e=>e.code==='42501');
  }finally{connection.release();}
  // Real claims by distinct requesters share one workspace's actual counter.
  let used=(await db.query('SELECT used_attempts FROM agent_tenant.workflow_dispatch_budget WHERE workspace_id=$1',[a])).rows[0].used_attempts;
  for(let n=used;n<30;n++){
   const req=n%2?wa:wa2,run=await prepare(req,ao),claim=await store.claim(req,run);
   assert.equal(claim.status,'claimed');assert.equal((await store.settle(req,run,claim,'passed')).status,'succeeded');
  }
  assert.equal((await db.query('SELECT used_attempts FROM agent_tenant.workflow_dispatch_budget WHERE workspace_id=$1',[a])).rows[0].used_attempts,30);
  const over=await prepare(wa2,ao);assert.equal((await store.claim(wa2,over)).status,'workspace_budget_exhausted');
  // Direct ordinary-role SQL cannot bypass debit coupling even if the
  // caller skips the application store.
  const direct=await dispatchRole.p.connect();
  try{
   await direct.query('BEGIN');
   await direct.query("SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[a,requester2]);
   await assert.rejects(direct.query("UPDATE agent_tenant.workflow_dispatch_state SET state='running',step_attempt=1,attempts_used=1,version=1,claim_hash=$3,lease_until=clock_timestamp()+INTERVAL '20 seconds',updated_at=clock_timestamp() WHERE workspace_id=$1 AND run_id=$2",[a,over,'a'.repeat(64)]),/workspace budget exhausted/);
   await direct.query('ROLLBACK');
  }finally{direct.release();}
  assert.equal((await store.inspect(wa2,over)).status,'queued');
  const still=await prepare(wb,bo);assert.equal((await store.claim(wb,still)).status,'claimed');
  assert.equal((await db.query('SELECT used_attempts FROM agent_tenant.workflow_dispatch_budget WHERE workspace_id=$1',[b])).rows[0].used_attempts,3);
  await db.query('GRANT SELECT ON agent_tenant.workflow_approvals TO '+dispatchRole.role);
  await assert.rejects(store.claim(wa2,over),/privilege check failed/);
  await db.query('REVOKE SELECT ON agent_tenant.workflow_approvals FROM '+dispatchRole.role);
  console.log('PASS distinct scope, concurrent claim, hashed lease, retry, stale lease, cancellation, uncertain expiry, revocation, real shared workspace budget, role drift, fixed scoped database worker and evidence abstention; no external call');
 }finally{
  for(const p of pools.reverse())await p.end();if(db)await db.end();
  if(created)await admin.query('DROP DATABASE '+name);
  for(const role of roles.reverse())await admin.query('DROP ROLE '+role);
  await admin.end();
 }
});
