import { isVerifiedPrivateChannel } from './private-channel.js';
// Fixed, operator-triggered production contract checks. No member records or CRM writes.
import {randomUUID} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import {buildProductionSlackAlert,buildProductionEmailAlert} from './production-alert-templates.js';
import {validMemberId,parseIds} from './safety.service.js';

// Reserved prefix: dashboard QA evidence must exclude these operator-check rows.
const CHECK_PREFIX='integration-check-';
const MAX_DAILY_CHECKS=20;
// This is a per-app operator check budget, not an account-wide provider/spend quota.
export function dailyCheckLimit(env){
  const raw=env.PRODUCTION_CHECK_DAILY_LIMIT;
  if(raw===undefined)return MAX_DAILY_CHECKS;
  if(typeof raw!=='string'||! /^(?:[0-9]|1[0-9]|20)$/.test(raw))return null;
  return Number(raw);
}
const skipped=(database,skipReason)=>({database,slack:'not_attempted',groq:'not_attempted',sheets:'not_attempted',email:'not_attempted',privateChannel:'not_verified',skipReason});
const elapsedMs=start=>Math.max(0,Math.min(60000,Math.round(performance.now()-start)));
const safeSlackErrors=new Set(['channel_not_found','not_in_channel','missing_scope','invalid_auth','account_inactive','not_authed','rate_limited','ratelimited','restricted_action','token_revoked','is_archived','no_permission','posting_to_general_channel_denied','unknown']);

// Keep the global rolling cooldown independent of worker instances. Commit the
// claim before any network side effect. A lost claim/commit acknowledgement
// must never cause us to send; a crash after a send leaves a durable claim.
async function claimCheck(pool,limit){
  let client,committed=false;
  try{
    client=await pool.connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    const lock=await client.query("SELECT pg_try_advisory_xact_lock(hashtext('slack-agent-integration-check-v1')) AS locked");
    if(lock.rows[0]?.locked!==true)return {status:lock.rows[0]?.locked===false?'cooldown':'unavailable'};
    // Check the rolling 24-hour limit first so exhausted users receive the
    // correct reason even when the short minimum-interval gate also applies.
    const budget=await client.query("SELECT COUNT(*)::int AS count FROM operations_qa_runs WHERE run_id LIKE 'integration-check-%' AND started_at > NOW() - INTERVAL '24 hours'");
    const count=budget.rows[0]?.count;
    if(!Number.isSafeInteger(count)||count<0)return {status:'unavailable'};
    if(count>=limit)return {status:'daily_budget'};
    const recent=await client.query("SELECT 1 FROM operations_qa_runs WHERE run_id LIKE 'integration-check-%' AND started_at > NOW() - INTERVAL '5 minutes' LIMIT 1");
    if(recent.rowCount>0)return {status:'cooldown'};
    const runId=CHECK_PREFIX+randomUUID();
    const inserted=await client.query('INSERT INTO operations_qa_runs(run_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING run_id',[runId]);
    if(inserted.rowCount!==1)return {status:'unavailable'};
    await client.query('COMMIT');committed=true;
    return {status:'claimed',runId};
  }catch{return {status:'unavailable'};}
  finally{
    if(client){
      if(!committed)try{await client.query('ROLLBACK');}catch{}
      // A connection whose transaction state is uncertain must not be reused.
      client.release(committed?undefined:true);
    }
  }
}

export async function checkProduction(agent, env=process.env) {
  const limit=dailyCheckLimit(env);
  if(limit===null)return skipped('failed','claim_unavailable');
  const claim=await claimCheck(agent.pool,limit);
  if(claim.status!=='claimed')return skipped(claim.status==='unavailable'?'failed':'passed',claim.status==='unavailable'?'claim_unavailable':claim.status);
  const at=new Date();
  const durationsMs={};
  let started=performance.now();
  const checks={database:'failed',slack:'failed',groq:'failed',sheets:'not_configured',email:'not_configured',privateChannel:'not_verified'};
  try { await agent.pool.query({text:'SELECT 1',query_timeout:3000}); checks.database='passed'; } catch {} finally{durationsMs.database=elapsedMs(started);}
  started=performance.now();
  try { await agent.dependencies.analyzeWithAI(agent.groq,{title:'Synthetic QA engineer'},[]);checks.groq='passed'; } catch {} finally{durationsMs.groq=elapsedMs(started);}
  if(agent.sheetsAuth&&env.GOOGLE_SHEET_ID){
    checks.sheets='failed';started=performance.now();
    try { await agent.verifySheet(); checks.sheets='passed'; } catch {} finally{durationsMs.sheets=elapsedMs(started);}
  }
  // Verify the operations channel independently. A test DM may only target the owner
  // explicitly configured by an authorized operator, not a profile or arbitrary request value.
  started=performance.now();
  try {
    const channel=await agent.webClient.conversations.info({channel:env.SLACK_PRIVATE_CHANNEL_ID});
    if(isVerifiedPrivateChannel(channel,env.SLACK_PRIVATE_CHANNEL_ID))checks.privateChannel='verified';
  } catch {} finally{durationsMs.privateChannel=elapsedMs(started);}
  let slackStarted;
  try {
    let destination;
    if(validMemberId(env.PRODUCTION_CHECK_USER_ID)&&parseIds(env.SLACK_OPERATOR_IDS).has(env.PRODUCTION_CHECK_USER_ID)){
      // Slack explicitly supports sending to the user's App Home via user ID.
      destination=env.PRODUCTION_CHECK_USER_ID;
    } else if(checks.privateChannel==='verified')destination=env.SLACK_PRIVATE_CHANNEL_ID;
    if(destination){
      slackStarted=performance.now();
      const result=await agent.webClient.chat.postMessage({channel:destination,...buildProductionSlackAlert(checks,at),unfurl_links:false,unfurl_media:false});
      checks.slack=result?.ok===true?'passed':'uncertain';
    }
  } catch(error) {checks.slack='uncertain';const code=String(error?.data?.error??error?.code??'unknown');if(safeSlackErrors.has(code))checks.slackError=code;}
  finally{if(slackStarted!==undefined)durationsMs.slack=elapsedMs(slackStarted);}
  if(env.RESEND_API_KEY&&env.ALERT_EMAIL_FROM&&env.ALERT_EMAIL_TO){
    checks.email='uncertain';started=performance.now();
    try{
      const result=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${env.RESEND_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':claim.runId},body:JSON.stringify({from:env.ALERT_EMAIL_FROM,to:[env.ALERT_EMAIL_TO],...buildProductionEmailAlert(checks,at)}),signal:AbortSignal.timeout(10000),redirect:'error'});
      const data=await result.json();checks.email=result.ok&&typeof data.id==='string'?'accepted':'failed';
    }catch{}finally{durationsMs.email=elapsedMs(started);}
  }
  // Only the fixed status fields and bounded local elapsed times are persisted, never provider payloads, IDs,
  // addresses, credentials, response bodies or raw errors. A lost final update
  // leaves the original claim in place and does not trigger a resend.
  const {slackError:_safeCode,...statuses}=checks;
  try{await agent.pool.query({text:'UPDATE operations_qa_runs SET finished_at=NOW(), results=$2::jsonb WHERE run_id=$1',values:[claim.runId,JSON.stringify({...statuses,durationsMs})],query_timeout:5000});}catch{}
  return checks;
}
