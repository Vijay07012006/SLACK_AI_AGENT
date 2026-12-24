import {createHash} from 'node:crypto';
import fixtures from '../knowledge/tenant-evaluation-cases.json' with {type:'json'};
import {validWorkflowDefinition} from './workflow-engine.js';
import {roleAllows} from './tenant-access.js';
import {validExecutionIntent} from './tenant-execution-intents.js';
import {tenantClaimDecision,tenantReadinessDecision} from './tenant-dispatch.js';
import {createTenantInstallationProof,consumeTenantInstallationProof,verifiedTenantGrantFacts} from './tenant-oauth-consent.js';

const id1='10000000-0000-4000-8000-000000000001',id2='10000000-0000-4000-8000-000000000002';
const owner='UFICTIONAL',team='TFICTIONAL',channel='CFICTIONAL',app='AFICTIONAL',bot='UFIXTUREBOT';
function identityScenario(kind){
 const env={SLACK_PRIVATE_CHANNEL_ID:channel,SLACK_OPERATOR_IDS:owner,SLACK_APP_ID:'AORIGINAL'};
 const facts={auth:{ok:true,team_id:team,user_id:'UBOT',bot_id:'BBOT'},user:{ok:true,user:{id:owner,team_id:team,is_owner:true,deleted:false,is_bot:false,is_restricted:false,is_ultra_restricted:false}},channel:{ok:true,channel:{id:channel,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}},members:{ok:true,members:[owner]}};
 if(kind==='team')facts.user.user.team_id='TOTHER';
 if(kind==='owner')facts.user.user.is_owner=false;
 if(kind==='guest')facts.user.user.is_restricted=true;
 if(kind==='shared')facts.channel.channel.is_shared=true;
 if(kind==='absent')facts.members.members=[];
 const proof=createTenantInstallationProof(facts,owner,env,{appId:app,keyId:'fictional'});
 const first=consumeTenantInstallationProof(proof);
 return kind==='replay'?!!consumeTenantInstallationProof(proof):!!first;
}
function grantScenario(kind){
 // Fictional shape only, assembled from non-secret fixture fragments.
 const grant={ok:true,token_type:'bot',scope:'team:read',app_id:app,team:{id:team},bot_user_id:bot,access_token:['xoxb','fixture'.repeat(6)].join('-'),authed_user:{id:owner}};
 const auth={ok:true,team_id:team,user_id:bot,bot_id:'BFICTIONAL'};
 if(kind==='team')grant.team.id='TOTHER';
 if(kind==='app')grant.app_id='AOTHER';
 if(kind==='owner')grant.authed_user.id='UOTHER';
 if(kind==='scope')grant.scope='team:read,chat:write';
 if(kind==='refresh')grant.refresh_token='fictional';
 if(kind==='user')grant.authed_user.access_token='fictional';
 if(kind==='auth')auth.ok=false;
 if(kind==='bot')auth.user_id='UOTHER';
 if(kind==='enterprise')grant.is_enterprise_install=true;
 return verifiedTenantGrantFacts(grant,auth,{appId:app,teamId:team,ownerSlackId:owner});
}
const runners=Object.freeze({
 definition:validWorkflowDefinition,
 authorization:x=>roleAllows(...x),
 intent:x=>!!validExecutionIntent({runId:id1,templateId:id2,revision:1,scheduledAt:null,confirm:true,...x}),
 dispatch:x=>tenantClaimDecision({state:'queued',due:true,lease_valid:false,step_attempt:0,attempts_used:0,attempt_budget:6,...x}),
 readiness:x=>tenantReadinessDecision(...x),
 identity:identityScenario,
 grant:grantScenario
});
export const TENANT_EVAL_VERSION=fixtures.version;
export const TENANT_EVAL_HASH=createHash('sha256').update(JSON.stringify(fixtures)).digest('hex');
// Fixed synthetic cases only: no user prompts, environment, network, database,
// provider calls, model inference, private data or credential persistence.
export function evaluateTenantContracts(){
 const categories=[],cases=[];
 for(const [category,rows] of Object.entries(fixtures.categories)){
  for(const row of rows){
   let passed=false;
   try{passed=runners[category](row.input)===row.expected;}catch{}
   cases.push({category,id:row.id,passed});
  }
  categories.push({category,total:rows.length,passed:cases.filter(c=>c.category===category&&c.passed).length});
 }
 return {version:TENANT_EVAL_VERSION,datasetHash:TENANT_EVAL_HASH,categories,cases,total:cases.length,passed:cases.filter(c=>c.passed).length};
}
