// Fixed, operator-triggered production contract checks. No member records or CRM writes.
export async function checkProduction(agent, env=process.env) {
  const checks={database:'failed',slack:'failed',groq:'failed',sheets:'not_configured',email:'not_configured'};
  try { await agent.pool.query({text:'SELECT 1',query_timeout:3000}); checks.database='passed'; } catch {}
  try { await agent.dependencies.analyzeWithAI(agent.groq,{title:'Synthetic QA engineer'},[]);checks.groq='passed'; } catch {}
  if(agent.sheetsAuth&&env.GOOGLE_SHEET_ID){
    checks.sheets='failed';
    try { await agent.verifySheet(); checks.sheets='passed'; } catch {}
  }
  // Only the service's startup-verified private Slack channel is eligible.
  try {
    const channel=await agent.webClient.conversations.info({channel:env.SLACK_PRIVATE_CHANNEL_ID});
    if(channel?.ok===true&&channel.channel?.is_private===true&&channel.channel?.is_member===true&&channel.channel?.is_ext_shared!==true){
      const result=await agent.webClient.chat.postMessage({channel:env.SLACK_PRIVATE_CHANNEL_ID,text:`[PRODUCTION CHECK] Slack AI Agent | Database: ${checks.database}; AI: ${checks.groq}; Sheets read: ${checks.sheets}. No member or CRM record was created.`,unfurl_links:false,unfurl_media:false});
      checks.slack=result?.ok===true?'passed':'uncertain';
    }
  } catch {checks.slack='uncertain';}
  if(env.RESEND_API_KEY&&env.ALERT_EMAIL_FROM&&env.ALERT_EMAIL_TO){
    checks.email='uncertain';
    try{
      const result=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${env.RESEND_API_KEY}`,'Content-Type':'application/json'},body:JSON.stringify({from:env.ALERT_EMAIL_FROM,to:[env.ALERT_EMAIL_TO],subject:'Slack AI Agent | Production integration check',text:`Production contract check: database ${checks.database}; Slack ${checks.slack}; Groq ${checks.groq}; Sheets read ${checks.sheets}. No member or CRM records were created.`}),signal:AbortSignal.timeout(10000),redirect:'error'});
      const data=await result.json();checks.email=result.ok&&typeof data.id==='string'?'accepted':'failed';
    }catch{}
  }
  return checks;
}
