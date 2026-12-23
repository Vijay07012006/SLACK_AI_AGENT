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
 try{await new Promise(r=>server.once('listening',r));const response=await fetch('http://127.0.0.1:'+server.address().port+'/dashboard',{headers:{authorization:'Bearer '+process.env.DASHBOARD_TOKEN}});assert.equal(response.status,200);assert.match(await response.text(),/Synthetic legacy/);assert.equal((await p.query("SELECT COUNT(*) AS count FROM information_schema.columns WHERE table_name='member_analyses' AND column_name='crm_sync_state'")).rows[0].count,'0');}finally{await new Promise(r=>server.close(r));delete process.env.DASHBOARD_TOKEN;}
 await Promise.all([db.initDatabase(),db.initDatabase()]);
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
  conversations:{info:async()=>({ok:true,channel:{is_private:true,is_member:true,is_ext_shared:false}})},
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
 const agent=Object.create(SlackAIAgent.prototype);
 agent.dependencies={getAnalysisById:db.getAnalysisById,claimCRMSync:db.claimCRMSync,markCRMSync:db.markCRMSync};
 const second=await db.saveMemberAnalysis({...member,id:'UCRMSYNTH'},a,[]);let writes=0;
 agent.appendCRM=async(row,operator)=>{assert.equal(row.member_id,'UCRMSYNTH');assert.equal(operator,'UOPERATOR');writes++;return true;};
 const results=await Promise.all([agent.syncCRM(second,'UOPERATOR'),agent.syncCRM(second,'UOPERATOR')]);
 assert.deepEqual(results.sort(),['claimed','sent']);assert.equal(writes,1);assert.equal((await db.getAnalysisById(second)).crm_sync_state,'sent');
 // End-to-end analysis pipeline: real PostgreSQL, actual LangChain prompt and Slack payload builder, fake provider adapters.
 const {RunnableLambda}=await import('@langchain/core/runnables');
 const {analyzeWithAI}=await import('../src/services/ai.service.js');
 const {postAnalysisToChannel}=await import('../src/services/slack.service.js');
 const end=Object.create(SlackAIAgent.prototype);
 end.autonomousEnabled=false;let providerPosts=0;
 process.env.SLACK_PRIVATE_CHANNEL_ID='CDUMMY';
 end.groq=RunnableLambda.from(async()=>({content:'{"fitScore":90,"insights":["Fictional evidence"],"recommendations":["Manual review only"]}'}));
 end.webClient={chat:{postMessage:async message=>{assert.equal(message.channel,'CDUMMY');providerPosts++;return {ok:true};}}};
 end.dependencies={...db,doBasicResearch:async()=>[],analyzeWithAI,postAnalysisToChannel};
 const synthetic={...member,id:'UE2ESYNTH'};
 const [r1,r2]=await Promise.all([end.analyzeAndPostMember(synthetic),end.analyzeAndPostMember(synthetic)]);
 assert.equal([r1,r2].filter(Boolean).length,1);assert.equal(providerPosts,1);
 const saved=await db.getMemberById('UE2ESYNTH');assert.equal(saved.fit_score,90);assert.equal(saved.sent_to_slack,true);

 }finally{await db.closeDatabase();}
});
