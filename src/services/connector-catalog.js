import {oauthConfiguration} from './slack-oauth-readiness.js';
import {buildSecurityCenterStatus} from '../dashboard/security-center.js';
import {activeWorkspaceNamespace} from './workspace-preferences.js';
import {releaseEventConfig,readGithubReleaseEvidence} from './github-release-events.js';
import {workflowRequestGuards} from './workflow-engine.js';

const registry=Object.freeze([
 {id:'postgres',name:'PostgreSQL',category:'storage',capability:'Scoped records, durable workflows and read-only connectivity step.',boundary:'Readiness is reported by this process. A recorded workflow database pass is historical, not a live probe.',anchor:'#workflow-engine'},
 {id:'slack',name:'Slack Socket Mode',category:'messaging',capability:'Private operator commands and explicitly authorized diagnostic message.',boundary:'Socket and private-channel observation do not prove recipient delivery. Member outreach is paused.',anchor:'#security-center'},
 {id:'groq',name:'Groq inference',category:'ai',capability:'Explicit ranking of fixed reviewed project evidence; fictional diagnostic input.',boundary:'No request is made by this catalog. Key presence and adapter initialization do not prove model quality.',anchor:'#knowledge-search'},
 {id:'sheets',name:'Google Sheets',category:'storage',capability:'Operator-approved spreadsheet metadata verification.',boundary:'Local client initialization does not prove provider authorization. CRM writes remain paused.',anchor:'#security-center'},
 {id:'email',name:'Resend email',category:'messaging',capability:'One explicitly confirmed, bounded diagnostic email when configured.',boundary:'Presence of sender/recipient/key is not a delivery receipt. No email is sent from the catalog.',anchor:'#security-center'},
 {id:'github_public',name:'GitHub public evidence',category:'engineering',capability:'Explicit read-only release evidence command for the fixed project repository.',boundary:'No GitHub request is made here. The public evidence command is separate from signed CI ingestion.',anchor:'#github-release'},
 {id:'github_signed',name:'GitHub signed CI receiver',category:'engineering',capability:'Receive authenticated completed main CI evidence with replay protection.',boundary:'Requires explicit webhook setup and a private shared secret. Recorded conclusions are not deployment health.',anchor:'#github-release'},
 {id:'render',name:'Render hosting',category:'engineering',capability:'Application hosting and deployment configuration outside the agent.',boundary:'The agent has no Render management connector. This catalog does not verify hosting account state or deploy.',anchor:'#overview'},
 {id:'workspace_install',name:'Slack workspace installation',category:'messaging',capability:'Opt-in Slack OAuth grant staging and isolated token quarantine.',boundary:'No additional workspace is activated. Separate app approval and verified owner finalization are required; existing Socket Mode remains separate.',anchor:'#slack-installation'}
].map(Object.freeze));
export const CONNECTOR_IDS=Object.freeze(registry.map(x=>x.id));
const configStates=new Set(['configured','not_configured','incomplete','disabled','unsupported','unknown']);
const evidenceStates=new Set(['process_observed','local_client_initialized','process_reported_ready','recorded_success','recorded_failure','recorded_review','recorded_none','recorded_unavailable','not_verified','not_applicable']);
const safeConfig=x=>configStates.has(x)?x:'unknown';
const safeEvidence=x=>evidenceStates.has(x)?x:'not_verified';
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const bounded=(promise,ms,onLate)=>{
 let timer,expired=false;
 return Promise.race([Promise.resolve(promise).then(x=>{if(expired)onLate?.(x);return x;}),new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error('deadline'));},ms);})]).finally(()=>clearTimeout(timer));
};
async function scopedEvidence(agent,scope){
 let c,finished=false;
 try{
  c=await bounded(agent.pool.connect(),2500,late=>late.release(true));
  await q(c,'BEGIN READ ONLY');await q(c,"SET LOCAL statement_timeout='2s'");
  await q(c,"SELECT set_config('slack_agent.workflow_namespace',$1,true)",[scope]);
  const workflow=(await q(c,`SELECT finished_at FROM public.workspace_workflow_runs WHERE namespace=$1 AND state='completed' AND steps[1]='database' AND results[1]='passed'
   AND finished_at>=clock_timestamp()-INTERVAL '7 days' ORDER BY finished_at DESC LIMIT 1`,[scope])).rows[0];
  const releases=await readGithubReleaseEvidence(c,scope);
  await q(c,'COMMIT');finished=true;
  const latest=releases[0],dbPass=workflow?.finished_at instanceof Date&&Number.isFinite(workflow.finished_at.getTime());
  return {database:dbPass?'recorded_success':'recorded_none',github:latest?latest.conclusion==='success'?'recorded_success':['failure','timed_out','startup_failure','action_required'].includes(latest.conclusion)?'recorded_failure':'recorded_review':'recorded_none'};
 }catch{return {database:'recorded_unavailable',github:'recorded_unavailable'};}
 finally{c?.release(finished?undefined:true);}
}
export async function buildConnectorCatalog(agent,scope,env=process.env){
 if(!scope||activeWorkspaceNamespace(agent,env)!==scope)return null;
 const status=buildSecurityCenterStatus(agent,env);
 const records=await scopedEvidence(agent,scope);
 if(activeWorkspaceNamespace(agent,env)!==scope)return null;
 const rows={
  postgres:[status.database,status.readiness==='reported_ready'?'process_reported_ready':'not_verified',records.database],
  slack:[status.slack,status.socket==='observed'&&status.privateChannel==='observed'?'process_observed':'not_verified','not_verified'],
  groq:[status.groq,typeof agent.knowledgeRank==='function'?'local_client_initialized':'not_verified','not_verified'],
  sheets:[status.sheets,agent.sheetsAuth?'local_client_initialized':'not_verified','not_verified'],
  email:[status.email,'not_verified','not_verified'],
  github_public:[status.operationalNotes,'not_verified','not_verified'],
  github_signed:[env.GITHUB_WEBHOOK_ENABLED==='true'?(releaseEventConfig(env)?'configured':'incomplete'):'disabled','not_verified',records.github],
  render:['unsupported','not_applicable','not_applicable'],
  workspace_install:[env.SLACK_OAUTH_INSTALL_ENABLED==='true'?(oauthConfiguration(env)?'configured':'incomplete'):'disabled','not_verified','not_verified']
 };
 return registry.map(def=>{
  const [configuration,processEvidence,recordedEvidence]=rows[def.id];
  return {...def,configuration:safeConfig(configuration),processEvidence:safeEvidence(processEvidence),recordedEvidence:safeEvidence(recordedEvidence)};
 });
}
export function registerConnectorCatalog(app,agent,auth,env=process.env){
 const {scope,fail,gate,readGate}=workflowRequestGuards(agent,null,env);let active=0;
 app.get('/connectors/catalog',readGate,auth,gate,async(req,res)=>{
  if(active>=2)return fail(res,429);active++;
  try{
   const catalog=await buildConnectorCatalog(agent,req.workflowScope,env);
   return catalog&&scope()===req.workflowScope?res.json({catalog}):fail(res,503);
  }catch{return fail(res,503);}finally{active--;}
 });
}
