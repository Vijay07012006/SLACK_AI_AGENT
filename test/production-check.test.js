import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { SlackAIAgent } from '../index.js';
import { checkProduction } from '../src/services/production-check.js';
import {renderDashboard} from '../src/dashboard/render.js';
function assertDurations(value,keys){
 assert.deepEqual(Object.keys(value).sort(),keys.sort());
 for(const elapsed of Object.values(value))assert.ok(Number.isInteger(elapsed)&&elapsed>=0&&elapsed<=60000);
}
const ledger=()=>({claimed:false,locked:false,runId:null,stored:null,failCommit:false,failFinish:false,dailyCount:0,failBudget:false});
const buildAgent=(state=ledger())=>{
 const a=Object.create(SlackAIAgent.prototype), calls=[];
 a.ready=true;a.readOnly=true;a.app=express();a.thresholds={dm:85,sales:60};
 a.pool={
  connect:async()=>{
   let ownsLock=false,inserted=false;
   return {
    query:async(q,args)=>{
     if(q==='BEGIN'||q.startsWith('SET LOCAL'))return {rows:[]};
     if(q.includes('pg_try_advisory_xact_lock')){
      if(state.locked)return {rows:[{locked:false}]};
      state.locked=true;ownsLock=true;return {rows:[{locked:true}]};
     }
     if(q.startsWith('SELECT COUNT(*)::int AS count FROM operations_qa_runs')){
      assert.equal(ownsLock,true);assert.match(q,/INTERVAL '24 hours'/);
      if(state.failBudget)throw Error('budget query unavailable');
      return {rows:[{count:state.dailyCount}],rowCount:1};
     }
     if(q.startsWith('SELECT 1 FROM operations_qa_runs'))return {rows:state.claimed?[{}]:[],rowCount:state.claimed?1:0};
     if(q.startsWith('INSERT INTO operations_qa_runs')){
      state.runId=args[0];inserted=true;return {rows:[{run_id:state.runId}],rowCount:1};
     }
     if(q==='COMMIT'){
      if(inserted){state.claimed=true;state.dailyCount++;}
      if(state.failCommit)throw Error('lost commit acknowledgement');
      return {rows:[]};
     }
     if(q==='ROLLBACK')return {rows:[]};
     assert.fail('Unexpected SQL: '+q);
    },
    release(){if(ownsLock)state.locked=false;}
   };
  },
  query:async q=>{
   if(q.text==='SELECT 1'){calls.push('db');return {rows:[]};}
   assert.match(q.text,/UPDATE operations_qa_runs/);
   if(state.failFinish)throw Error('final update lost');
   assert.equal(q.values[0],state.runId);state.stored=JSON.parse(q.values[1]);return {rowCount:1};
  }
 };
 a.dependencies={analyzeWithAI:async(_model,member)=>{assert.equal(member.title,'Synthetic QA engineer');calls.push('ai');},saveMemberAnalysis:async()=>assert.fail('Unexpected write')};
 a.sheetsAuth={};a.verifySheet=async()=>calls.push('sheets');
 a.webClient={conversations:{info:async()=>({ok:true,channel:{id:'CDUMMY',is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}})},chat:{postMessage:async p=>{assert.match(p.text,/PRODUCTION CHECK/);assert.match(p.text,/No member or CRM record was created/);assert.equal(p.blocks[0].type,'header');assert.equal(p.unfurl_links,false);assert.equal(p.unfurl_media,false);calls.push('slack');return {ok:true};}}};
 return {a,calls,state};
};
test('provider check uses fixed synthetic input, DB read, Sheet metadata, one private Slack message',async()=>{
 const {a,calls,state}=buildAgent();const result=await checkProduction(a,{GOOGLE_SHEET_ID:'DUMMY',SLACK_PRIVATE_CHANNEL_ID:'CDUMMY'});
 assert.deepEqual(result,{database:'passed',slack:'passed',groq:'passed',sheets:'passed',email:'not_configured',privateChannel:'verified'});assert.deepEqual(calls,['db','ai','sheets','slack']);assertDurations(state.stored.durationsMs,['database','groq','sheets','privateChannel','slack']);
 const blocked=buildAgent();blocked.a.webClient.conversations.info=async()=>({ok:true,channel:{is_private:false,is_member:true}});assert.equal((await checkProduction(blocked.a,{})).slack,'failed');assert.equal(blocked.calls.filter(x=>x==='slack').length,0);
});
test('production check endpoint needs auth and explicit request header; rate cap prevents repeats',async()=>{
 const {a,calls}=buildAgent();const token='x'.repeat(32),old=process.env.DASHBOARD_TOKEN,oldChannel=process.env.SLACK_PRIVATE_CHANNEL_ID;process.env.DASHBOARD_TOKEN=token;process.env.SLACK_PRIVATE_CHANNEL_ID='CDUMMY';a.setupExpress();const server=a.app.listen(0,'127.0.0.1');
 try{await new Promise(r=>server.once('listening',r));const url='http://127.0.0.1:'+server.address().port+'/ops/self-test';const auth={authorization:'Bearer '+token};
 assert.equal((await fetch(url,{method:'POST'})).status,401);assert.equal((await fetch(url,{method:'POST',headers:auth})).status,403);assert.equal(calls.length,0);
 const headers={...auth,'X-Agent-Check':'run'};const res=await fetch(url,{method:'POST',headers});assert.equal(res.status,200);assert.equal((await res.json()).checks.slack,'passed');assert.equal((await fetch(url,{method:'POST',headers})).status,429);assert.equal(calls.filter(x=>x==='slack').length,1);
 }finally{await new Promise(r=>server.close(r));if(old===undefined)delete process.env.DASHBOARD_TOKEN;else process.env.DASHBOARD_TOKEN=old;if(oldChannel===undefined)delete process.env.SLACK_PRIVATE_CHANNEL_ID;else process.env.SLACK_PRIVATE_CHANNEL_ID=oldChannel;}
});
test('read-only production rollout blocks member analysis and has live controls without demo',async()=>{
 const {a,calls}=buildAgent();assert.equal(await a.analyzeAndPostMember({id:'UTEST1',name:'Test'}),null);assert.deepEqual(calls,[]);
 const html=renderDashboard({readOnly:true,recent:[]});assert.match(html,/Read-only production rollout/);assert.match(html,/data-live="true"/);assert.match(html,/Refresh now/);assert.match(html,/Run integration check/);assert(!html.includes('scenario-lab'));
});

test('production check sends only to specifically configured allowlisted owner DM when ops channel is public',async()=>{
 const {a,calls}=buildAgent();a.webClient.conversations.info=async()=>({ok:true,channel:{is_private:false,is_member:true}});a.webClient.conversations.open=async({users})=>{assert.equal(users,'UOWNER');return {ok:true,channel:{id:'DOWNER'}};};a.webClient.chat.postMessage=async({channel})=>{assert.equal(channel,'UOWNER');calls.push('ownerDM');return {ok:true};};
 const env={SLACK_OPERATOR_IDS:'UOWNER',PRODUCTION_CHECK_USER_ID:'UOWNER'};const checked=await checkProduction(a,env);assert.equal(checked.slack,'passed');assert.equal(checked.privateChannel,'not_verified');assert.equal(calls.filter(x=>x==='ownerDM').length,1);const blocked=buildAgent();blocked.a.webClient.conversations.info=a.webClient.conversations.info;const denied=await checkProduction(blocked.a,{...env,SLACK_OPERATOR_IDS:'UOTHER'});assert.equal(denied.slack,'failed');assert.equal(blocked.calls.filter(x=>x==='slack').length,0);
});

test('Groq client factory accepts upgraded model and supplies runnable contract without provider call',async()=>{
 const {createGroqRunnable}=await import('../src/services/ai.service.js');const model=createGroqRunnable('dummy','openai/gpt-oss-120b');assert.equal(typeof model.invoke,'function');
});


test('durable claim blocks overlapping workers, process restart, and ambiguous result update without repeating email or Slack',async()=>{
 const state=ledger();state.failFinish=true;
 const first=buildAgent(state),second=buildAgent(state),restart=buildAgent(state);
 let emails=0;const originalFetch=globalThis.fetch;
 const env={GOOGLE_SHEET_ID:'DUMMY',SLACK_PRIVATE_CHANNEL_ID:'CDUMMY',RESEND_API_KEY:'fake_key',ALERT_EMAIL_FROM:'test@example.invalid',ALERT_EMAIL_TO:'owner@example.invalid'};
 globalThis.fetch=async(url,config)=>{
  assert.equal(url,'https://api.resend.com/emails');
  assert.match(config.headers['Idempotency-Key'],/^integration-check-[0-9a-f-]{36}$/);
  assert.equal(config.headers['Idempotency-Key'],state.runId);
  const body=JSON.parse(config.body);
  assert.deepEqual(body.to,['owner@example.invalid']);
  assert.match(body.text,/Slack message submission: API accepted/);
  assert.match(body.html,/Production integration check/);
  assert.match(body.html,/Email delivery must be confirmed separately/);
  assert.doesNotMatch(body.html,/owner@example.invalid|fake_key|private-provider-id/);
  emails++;
  return {ok:true,json:async()=>({id:'private-provider-id'})};
 };
 try{
  const results=await Promise.all([checkProduction(first.a,env),checkProduction(second.a,env)]);
  assert.equal(results.filter(r=>r.slack==='passed').length,1);
  assert.equal(results.filter(r=>r.slack==='not_attempted').length,1);
  assert.equal(results.filter(r=>r.email==='accepted').length,1);
  assert.equal((await checkProduction(restart.a,env)).email,'not_attempted');
  assert.equal(emails,1);assert.equal([...first.calls,...second.calls,...restart.calls].filter(x=>x==='slack').length,1);
  assert.equal(state.stored,null);
 }finally{globalThis.fetch=originalFetch;}
});

test('claim or commit ambiguity fails closed and stores no secret or provider identifier',async()=>{
 const state=ledger();state.failCommit=true;const {a,calls}=buildAgent(state);
 assert.equal((await checkProduction(a,{})).slack,'not_attempted');assert.deepEqual(calls,[]);
 assert.equal((await checkProduction(buildAgent(state).a,{})).groq,'not_attempted');
 const next=buildAgent();next.a.webClient.chat.postMessage=async()=>{throw {data:{error:'PRIVATE_SECRET_VALUE'}}};
 const env={SLACK_PRIVATE_CHANNEL_ID:'CDUMMY'};
 const result=await checkProduction(next.a,env);
 assert.equal(result.slack,'uncertain');assert.equal(result.slackError,undefined);
 assert.equal(JSON.stringify(next.state.stored).includes('PRIVATE_SECRET_VALUE'),false);
 assert.equal(next.state.stored.slack,'uncertain');
});


test('rolling 24-hour check budget includes pending claims and cannot be bypassed by concurrent workers',async()=>{
 const state=ledger();state.dailyCount=19;
 const first=buildAgent(state),second=buildAgent(state);
 const env={SLACK_PRIVATE_CHANNEL_ID:'CDUMMY'};
 const results=await Promise.all([checkProduction(first.a,env),checkProduction(second.a,env)]);
 assert.equal(results.filter(r=>r.slack==='passed').length,1);
 assert.equal(results.filter(r=>r.skipReason==='cooldown'||r.skipReason==='daily_budget').length,1);
 assert.equal(state.dailyCount,20);
 // Simulate expiration of short cooldown, but not the rolling budget.
 state.claimed=false;
 const restarted=buildAgent(state);const blocked=await checkProduction(restarted.a,env);
 assert.equal(blocked.skipReason,'daily_budget');assert.equal(blocked.slack,'not_attempted');
 assert.deepEqual(restarted.calls,[]);assert.equal(state.dailyCount,20);
});
test('lower limits, zero, invalid budget config, and uncertain DB count fail closed with fixed reasons',async()=>{
 for(const [limit,count,expected] of [['2',2,'daily_budget'],['0',0,'daily_budget'],['21',0,'claim_unavailable'],['-1',0,'claim_unavailable'],['abc',0,'claim_unavailable'],['',0,'claim_unavailable'],[undefined,null,'claim_unavailable'],[undefined,-1,'claim_unavailable'],[undefined,'20','claim_unavailable']]){
  const state=ledger();state.dailyCount=count;const {a,calls}=buildAgent(state);
  const result=await checkProduction(a,{PRODUCTION_CHECK_DAILY_LIMIT:limit,SLACK_PRIVATE_CHANNEL_ID:'CDUMMY'});
  assert.equal(result.skipReason,expected,JSON.stringify([limit,count]));
  assert.equal(result.email,'not_attempted');assert.deepEqual(calls,[]);assert.equal(state.runId,null);
 }
 const state=ledger();state.failBudget=true;const {a,calls}=buildAgent(state);
 const result=await checkProduction(a,{SLACK_PRIVATE_CHANNEL_ID:'CDUMMY'});
 assert.equal(result.skipReason,'claim_unavailable');assert.deepEqual(calls,[]);
});
test('failed and uncertain providers record bounded latency without storing payloads or certifying receipt',async()=>{
 const {a,state}=buildAgent();
 a.dependencies.analyzeWithAI=async()=>{throw Error('SECRET_AI_PAYLOAD');};
 a.verifySheet=async()=>{throw Error('SECRET_SHEET_PAYLOAD');};
 a.webClient.chat.postMessage=async()=>({ok:false,error:'SECRET_SLACK_PAYLOAD'});
 const originalFetch=globalThis.fetch;globalThis.fetch=async()=>{throw Error('SECRET_EMAIL_PAYLOAD');};
 try{
  const env={GOOGLE_SHEET_ID:'DUMMY',SLACK_PRIVATE_CHANNEL_ID:'CDUMMY',RESEND_API_KEY:'fake_key',ALERT_EMAIL_FROM:'test@example.invalid',ALERT_EMAIL_TO:'owner@example.invalid'};
  const result=await checkProduction(a,env);
  assert.deepEqual(result,{database:'passed',slack:'uncertain',groq:'failed',sheets:'failed',email:'uncertain',privateChannel:'verified'});
  assertDurations(state.stored.durationsMs,['database','groq','sheets','privateChannel','slack','email']);
  assert.doesNotMatch(JSON.stringify(state.stored),/SECRET_|fake_key|owner@example.invalid/);
 }finally{globalThis.fetch=originalFetch;}
});

test('integration check never posts to shared, mismatched or incomplete channel metadata',async()=>{
 const valid={id:'CDUMMY',is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false};
 for(const invalid of [{...valid,id:'COTHER'},{...valid,is_org_shared:true},{...valid,is_shared:true},{...valid,is_ext_shared:undefined},{...valid,is_archived:true}]){
  const {a,calls}=buildAgent();a.webClient.conversations.info=async()=>({ok:true,channel:invalid});
  const result=await checkProduction(a,{SLACK_PRIVATE_CHANNEL_ID:'CDUMMY'});
  assert.equal(result.privateChannel,'not_verified');assert.equal(result.slack,'failed');
  assert(!calls.includes('slack'));
 }
});
