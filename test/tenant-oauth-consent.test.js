import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createTenantInstallationProof,consumeTenantInstallationProof,consumeTenantInstallationClaim,verifiedTenantGrantFacts,createTenantConsentStore} from '../src/services/tenant-oauth-consent.js';
const team='TCONSENT',owner='UOWNER',channel='CCONSENT',app='AQUARANTINE',config={appId:app,keyId:'fixture-key'};
const env={SLACK_PRIVATE_CHANNEL_ID:channel,SLACK_OPERATOR_IDS:owner,SLACK_APP_ID:'AORIGINAL'};
const facts={auth:{ok:true,team_id:team,user_id:'UBOT',bot_id:'BCONSENT'},user:{ok:true,user:{id:owner,team_id:team,is_owner:true,deleted:false,is_bot:false,is_restricted:false,is_ultra_restricted:false}},channel:{ok:true,channel:{id:channel,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}},members:{ok:true,members:[owner]}};
test('fresh independently verified consent scope, no old app or copied proof',()=>{
 assert.equal(createTenantInstallationProof(facts,owner,env,{...config,appId:env.SLACK_APP_ID}),null);
 assert.equal(createTenantInstallationProof({...facts,members:{ok:true,members:[]}},owner,env,config),null);
 assert.equal(createTenantInstallationProof({...facts,channel:{...facts.channel,channel:{...facts.channel.channel,is_shared:true}}},owner,env,config),null);
 const p=createTenantInstallationProof(facts,owner,env,config);assert.ok(p);
 assert.equal(consumeTenantInstallationProof({...p}),null);
 const v=consumeTenantInstallationProof(p);assert.equal(v.teamId,team);assert.equal(v.appId,app);
 assert.equal(consumeTenantInstallationProof(p),null);assert.equal(consumeTenantInstallationClaim({}),null);
});
test('grant validation requires exact app, authenticated owner, team, bot, and minimal scope',()=>{
 const token='xoxb-'+randomBytes(32).toString('hex');
 const data={ok:true,token_type:'bot',scope:'team:read',app_id:app,team:{id:team},bot_user_id:'UNEWBOT',access_token:token,authed_user:{id:owner}};
 const auth={ok:true,team_id:team,user_id:'UNEWBOT',bot_id:'BNEWBOT'};
 const claim={appId:app,teamId:team,ownerSlackId:owner};
 assert.equal(verifiedTenantGrantFacts(data,auth,claim),true);
 for(const bad of [{...data,app_id:'AOTHER'},{...data,scope:'team:read,chat:write'},{...data,authed_user:{id:'UOTHER'}},{...data,team:{id:'TOTHER'}},{...data,refresh_token:'fixture'},{...data,authed_user:{id:owner,access_token:token}},{...data,is_enterprise_install:true}])assert.equal(verifiedTenantGrantFacts(bad,auth,claim),false);
 for(const bad of [{...auth,team_id:'TOTHER'},{...auth,user_id:'UOTHER'},{...auth,bot_id:'invalid'},{...auth,enterprise_id:'EOTHER'}])assert.equal(verifiedTenantGrantFacts(data,bad,claim),false);
});
test('invalid explicit consent and claims fail before database access',async()=>{
 const store=createTenantConsentStore({connect(){throw Error('unexpected database access');}});
 assert.deepEqual(await store.begin({}, {confirm:true,scope:'chat:write',appId:app,teamId:team}),{status:'invalid'});
 assert.deepEqual(await store.begin({}, {confirm:false,scope:'team:read',appId:app,teamId:team}),{status:'invalid'});
 assert.deepEqual(await store.begin({}, {confirm:true,scope:'team:read',appId:app,teamId:team}),{status:'denied'});
 assert.deepEqual(await store.claim({}, {confirm:true,installationId:'bad',state:'bad',binder:'bad'}),{status:'invalid'});
});
