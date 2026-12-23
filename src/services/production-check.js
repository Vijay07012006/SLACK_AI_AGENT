// Fixed, operator-triggered production contract checks. No member records or CRM writes.
import {randomUUID} from 'node:crypto';
import {validMemberId,parseIds} from './safety.service.js';

// Reserved prefix: dashboard QA evidence must exclude these operator-check rows.
const CHECK_PREFIX='integration-check-';
const skipped=database=>({database,slack:'not_attempted',groq:'not_attempted',sheets:'not_attempted',email:'not_attempted',privateChannel:'not_verified'});
const safeSlackErrors=new Set(['channel_not_found','not_in_channel','missing_scope','invalid_auth','account_inactive','not_authed','rate_limited','ratelimited','restricted_action','token_revoked','is_archived','no_permission','posting_to_general_channel_denied','unknown']);

// Keep the global rolling cooldown independent of worker instances. Commit the
// claim before any network side effect. A lost claim/commit acknowledgement
// must never cause us to send; a crash after a send leaves a durable claim.
async function claimCheck(pool){
  let client,committed=false;
  try{
    client=await pool.connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '5000ms'");
    const lock=await client.query("SELECT pg_try_advisory_xact_lock(hashtext('slack-agent-integration-check-v1')) AS locked");
    if(lock.rows[0]?.locked!==true)return {status:'cooldown'};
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
  const claim=await claimCheck(agent.pool);
  if(claim.status!=='claimed')return skipped(claim.status==='cooldown'?'passed':'failed');
  const checks={database:'failed',slack:'failed',groq:'failed',sheets:'not_configured',email:'not_configured',privateChannel:'not_verified'};
  try { await agent.pool.query({text:'SELECT 1',query_timeout:3000}); checks.database='passed'; } catch {}
  try { await agent.dependencies.analyzeWithAI(agent.groq,{title:'Synthetic QA engineer'},[]);checks.groq='passed'; } catch {}
  if(agent.sheetsAuth&&env.GOOGLE_SHEET_ID){
    checks.sheets='failed';
    try { await agent.verifySheet(); checks.sheets='passed'; } catch {}
  }
  // Verify the operations channel independently. A test DM may only target the owner
  // explicitly configured by an authorized operator, not a profile or arbitrary request value.
  try {
    const channel=await agent.webClient.conversations.info({channel:env.SLACK_PRIVATE_CHANNEL_ID});
    if(channel?.ok===true&&channel.channel?.is_private===true&&channel.channel?.is_member===true&&channel.channel?.is_ext_shared!==true)checks.privateChannel='verified';
  } catch {}
  try {
    let destination;
    if(validMemberId(env.PRODUCTION_CHECK_USER_ID)&&parseIds(env.SLACK_OPERATOR_IDS).has(env.PRODUCTION_CHECK_USER_ID)){
      // Slack explicitly supports sending to the user's App Home via user ID.
      destination=env.PRODUCTION_CHECK_USER_ID;
    } else if(checks.privateChannel==='verified')destination=env.SLACK_PRIVATE_CHANNEL_ID;
    if(destination){
      const result=await agent.webClient.chat.postMessage({channel:destination,text:`[PRODUCTION CHECK] Slack AI Agent | Database: ${checks.database}; AI: ${checks.groq}; Sheets read: ${checks.sheets}. No member or CRM record was created.`,unfurl_links:false,unfurl_media:false});
      checks.slack=result?.ok===true?'passed':'uncertain';
    }
  } catch(error) {checks.slack='uncertain';const code=String(error?.data?.error??error?.code??'unknown');if(safeSlackErrors.has(code))checks.slackError=code;}
  if(env.RESEND_API_KEY&&env.ALERT_EMAIL_FROM&&env.ALERT_EMAIL_TO){
    checks.email='uncertain';
    try{
      const result=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${env.RESEND_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':claim.runId},body:JSON.stringify({from:env.ALERT_EMAIL_FROM,to:[env.ALERT_EMAIL_TO],subject:'Slack AI Agent | Production integration check',text:`Production contract check: database ${checks.database}; Slack ${checks.slack}; Groq ${checks.groq}; Sheets read ${checks.sheets}. No member or CRM records were created.`}),signal:AbortSignal.timeout(10000),redirect:'error'});
      const data=await result.json();checks.email=result.ok&&typeof data.id==='string'?'accepted':'failed';
    }catch{}
  }
  // Only the fixed status fields are persisted, never provider payloads, IDs,
  // addresses, credentials, response bodies or raw errors. A lost final update
  // leaves the original claim in place and does not trigger a resend.
  const {slackError:_safeCode,...statuses}=checks;
  try{await agent.pool.query({text:'UPDATE operations_qa_runs SET finished_at=NOW(), results=$2::jsonb WHERE run_id=$1',values:[claim.runId,JSON.stringify(statuses)],query_timeout:5000});}catch{}
  return checks;
}
