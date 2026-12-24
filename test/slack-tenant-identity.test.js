import assert from 'node:assert/strict';
import test from 'node:test';
import {verifiedSlackCommandIdentity,verifiedSlackBootstrapIdentity,provisionVerifiedOwner,tenantAccessStatus,createOptionalTenantRuntime} from '../src/services/slack-tenant-identity.js';
const fixture=(team='TFICTIONA',actor='UFICTIONOWNER')=>{
 const env={SLACK_PRIVATE_CHANNEL_ID:'CFICTIONPRIVATE',SLACK_OPERATOR_IDS:actor};
 const command={command:'/analyze',text:'access',team_id:team,user_id:actor,channel_id:env.SLACK_PRIVATE_CHANNEL_ID};
 const context={teamId:team,userId:actor,botId:'BFICTIONBOT',botUserId:'UFICTIONBOT',isEnterpriseInstall:false};
 const auth={ok:true,team_id:team,user_id:context.botUserId,bot_id:context.botId};
 const channel={ok:true,channel:{id:command.channel_id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
 const user={ok:true,user:{id:actor,team_id:team,is_owner:true,is_primary_owner:false,deleted:false,is_bot:false,is_restricted:false,is_ultra_restricted:false}};
 const members={ok:true,members:[actor]};return {env,command,context,auth,channel,user,members};
};
test('authenticated Slack installation and actor map to canonical distinct tenant IDs',()=>{
 const a=fixture(),b=fixture('TFICTIONB'),c=fixture('TFICTIONA','UFICTIONOTHER');
 const resolve=x=>verifiedSlackCommandIdentity(x.command,x.context,x.auth,x.channel,x.env);
 const one=resolve(a);assert.ok(one);assert.deepEqual(one,resolve(a));
 assert.notEqual(one.workspaceId,resolve(b).workspaceId);assert.notEqual(one.principalId,resolve(b).principalId);
 assert.equal(one.workspaceId,resolve(c).workspaceId);assert.notEqual(one.principalId,resolve(c).principalId);
 assert.match(one.workspaceId,/^[0-9a-f-]{36}$/);assert.doesNotMatch(JSON.stringify(one),/FICTION/);
 assert.deepEqual(verifiedSlackBootstrapIdentity(a,a.command.user_id,a.env),one);
});
test('reject mismatched Slack identity, forged enterprise, bot and channel evidence',()=>{
 for(const mutate of [
  f=>f.command.team_id='TOTHER', f=>f.context.teamId='TOTHER', f=>f.auth.team_id='TOTHER',
  f=>f.context.userId='UOTHER',f=>f.command.user_id='UOTHER',f=>f.context.botId='BOTHER',
  f=>f.context.botUserId='UOTHERBOT',f=>f.auth.ok=false,f=>f.context.isEnterpriseInstall=true,
  f=>delete f.context.isEnterpriseInstall,f=>f.auth.enterprise_id='EOTHER',f=>f.command.is_enterprise_install='true',
  f=>f.channel.channel.is_shared=true,f=>f.channel.channel.is_member=false,f=>f.env.SLACK_OPERATOR_IDS='UOTHER',
  f=>f.command.command='/other',f=>f.command.team_id+='\n'
 ]){
  const f=fixture();mutate(f);
  assert.equal(verifiedSlackCommandIdentity(f.command,f.context,f.auth,f.channel,f.env),null);
 }
});
test('bootstrap requires verified active workspace owner, operator allowlist and channel membership',async()=>{
 for(const mutate of [
  f=>f.auth.ok=false,f=>f.user.user.is_owner=false,f=>f.user.user.deleted=true,f=>f.user.user.is_bot=true,
  f=>f.user.user.is_restricted=true,f=>f.user.user.team_id='TOTHER',f=>f.members.members=[],
  f=>f.channel.channel.is_ext_shared=true,f=>f.env.SLACK_OPERATOR_IDS='UOTHER',f=>f.user.user.id='UOTHER'
 ]){
  const f=fixture();mutate(f);assert.equal(verifiedSlackBootstrapIdentity(f,f.command.user_id,f.env),null);
 }
 const f=fixture(),identity=verifiedSlackBootstrapIdentity(f,f.command.user_id,f.env);
 await assert.rejects(provisionVerifiedOwner({connect(){throw Error('unexpected');}},{...identity}),/Verified owner identity required/);
 const commandOnly=verifiedSlackCommandIdentity(f.command,f.context,f.auth,f.channel,f.env);
 await assert.rejects(provisionVerifiedOwner({connect(){throw Error('unexpected');}},commandOnly),/Verified owner identity required/);
});
test('private access check is opt-in, read-only, rate bounded, and returns role only',async()=>{
 const f=fixture(),calls=[];
 const agent={ready:true,privateChannelVerified:true,webClient:{auth:{test:async()=>{calls.push('auth');return f.auth;}},conversations:{info:async()=>{calls.push('channel');return f.channel;}}}};
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env),{status:'unavailable'});assert.equal(calls.length,0);
 agent.tenantRuntime={store:{resolve:async(p,w,action)=>{calls.push(action);assert.deepEqual({workspaceId:w,principalId:p},verifiedSlackCommandIdentity(f.command,f.context,f.auth,f.channel,f.env));return {allowed:true,role:'owner'};}}};
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env),{status:'authorized',role:'owner'});assert.deepEqual(calls,['auth','channel','workspace.read']);
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env),{status:'cooldown'});assert.equal(calls.length,3);
 agent.tenantAccessLastAt=0;f.context.teamId='TOTHER';
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env),{status:'denied'});assert.equal(calls.length,5);
 agent.tenantAccessLastAt=0;f.context.teamId=f.auth.team_id;agent.tenantRuntime.store.resolve=async()=>{throw new Error('internal including private details');};
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env),{status:'unavailable'});
 assert.equal(createOptionalTenantRuntime({}),null);
 assert.equal(createOptionalTenantRuntime({TENANT_ACCESS_ENABLED:'true',TENANT_DATABASE_URI:'not-a-url'}),null);
 assert.equal(createOptionalTenantRuntime({TENANT_ACCESS_ENABLED:'true',TENANT_DATABASE_URI:'same',DATABASE_URI:'same'}),null);
});
test('actual /analyze handler keeps access output private and rejects arguments',async()=>{
 const {SlackAIAgent}=await import('../index.js');
 const f=fixture(),handlers=new Map(),messages=[];
 const prior={SLACK_PRIVATE_CHANNEL_ID:process.env.SLACK_PRIVATE_CHANNEL_ID,SLACK_OPERATOR_IDS:process.env.SLACK_OPERATOR_IDS};
 Object.assign(process.env,f.env);
 try{
  const a=Object.assign(Object.create(SlackAIAgent.prototype),{ready:true,privateChannelVerified:true,slackApp:{event(){},error(){},action(){},command(name,h){handlers.set(name,h);}},webClient:{auth:{test:async()=>f.auth},conversations:{info:async()=>f.channel}},tenantRuntime:{store:{resolve:async()=>({allowed:true,role:'owner'})}}});
  a.setupSlackEvents();const handle=handlers.get('/analyze');
  const invoke=(text,actor=f.command.user_id)=>handle({command:{...f.command,text,user_id:actor},context:f.context,ack:async()=>{},respond:async m=>messages.push(m)});
  await invoke('access');assert.match(messages.at(-1).text,/Workspace access verified: owner/);assert.equal(messages.at(-1).response_type,'ephemeral');
  await invoke('access TOTHER');assert.equal(messages.at(-1).text,'Usage: /analyze access');
  await invoke('access','UOTHER');assert.match(messages.at(-1).text,/Not authorized/);
  assert.doesNotMatch(JSON.stringify(messages),/FICTION|token|principalId|workspaceId/);
 }finally{for(const [key,value] of Object.entries(prior))if(value===undefined)delete process.env[key];else process.env[key]=value;}
});

test('owner-controlled tenant diagnostics are fixed categories without changing private results',async()=>{
 const f=fixture(),diagnostics=[];
 const report=code=>diagnostics.push(code);
 const agent={ready:true,privateChannelVerified:true,webClient:{auth:{test:async()=>f.auth},conversations:{info:async()=>f.channel}}};
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env,report),{status:'unavailable'});
 assert.deepEqual(diagnostics,['runtime_unconfigured']);
 const unauthorized={...f,command:{...f.command,user_id:'UOTHER'}};
 assert.deepEqual(await tenantAccessStatus(agent,unauthorized,f.env,report),{status:'unavailable'});
 assert.equal(diagnostics.length,1);
 agent.tenantRuntime={store:{resolve:async()=>({allowed:true,role:'owner'})}};
 agent.tenantAccessLastAt=0;f.context.userId='UOTHER';
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env,report),{status:'denied'});
 assert.equal(diagnostics.at(-1),'actor_context_mismatch');
 f.context.userId=f.command.user_id;agent.tenantAccessLastAt=0;
 agent.tenantRuntime.store.resolve=async()=>{throw Object.assign(Error('private URI or token'),{code:'28P01'})};
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env,report),{status:'unavailable'});
 assert.equal(diagnostics.at(-1),'reader_auth_failed');
 agent.tenantAccessLastAt=0;agent.tenantRuntime.store.resolve=async()=>{throw Error('Tenant runtime privilege check failed')};
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env,report),{status:'unavailable'});
 assert.equal(diagnostics.at(-1),'reader_privilege_rejected');
 agent.tenantAccessLastAt=0;agent.tenantRuntime.store.resolve=async()=>({allowed:false});
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env,report),{status:'denied'});
 assert.equal(diagnostics.at(-1),'membership_denied');
 agent.tenantAccessLastAt=0;agent.tenantRuntime.store.resolve=async()=>({allowed:true,role:'owner'});
 assert.deepEqual(await tenantAccessStatus(agent,f,f.env,()=>{throw Error('log failure')}),{status:'authorized',role:'owner'});
 assert.doesNotMatch(JSON.stringify(diagnostics),/FICTION|private URI|token|UOTHER/);
});
