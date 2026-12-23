import test from 'node:test';
import assert from 'node:assert/strict';
import {checkSlackHistoryScope} from '../src/services/slack-scope-check.js';
import {SlackAIAgent} from '../index.js';
import logger from '../src/services/logger.js';

const token='synthetic-scope-check-fixture-token';
function fakeResponse(header,payload={ok:true,user:'PRIVATE_FIXTURE_ID'},options={}){
  return {ok:true,redirected:false,headers:{get(name){assert.equal(name,'x-oauth-scopes');return header;}},json:async()=>payload,...options};
}

test('only exact scopes from successful auth.test are reported; bearer is confined to fixed request header',async()=>{
 const requests=[];
 const fetchImpl=async(url,options)=>{
  requests.push({url,options});
  assert.equal(url,'https://slack.com/api/auth.test');
  assert.equal(options.method,'POST');
  assert.deepEqual(options.headers,{Authorization:'Bearer '+token,Accept:'application/json'});
  assert.equal(options.redirect,'error');assert.equal(options.cache,'no-store');
  assert.equal(options.body,undefined);assert.equal(options.signal instanceof AbortSignal,true);
  return fakeResponse('chat:write, groups:history,users:read');
 };
 const result=await checkSlackHistoryScope(token,{fetchImpl});
 assert.equal(result,'present');assert.equal(requests.length,1);assert.equal(requests[0].options.signal.aborted,true);
 for(const header of ['chat:write,users:read','groups:history:other,groups:read','channels:history,groups:read']){
  assert.equal(await checkSlackHistoryScope(token,{fetchImpl:async()=>fakeResponse(header)}),'missing');
 }
});
test('missing, empty or malformed metadata and unsuccessful auth return unknown',async()=>{
 for(const header of [null,'',' ','groups:history,','groups:history,garbage scope','groups:history;chat:write','groups:history\r\nother:value','x'.repeat(4097)]){
  assert.equal(await checkSlackHistoryScope(token,{fetchImpl:async()=>fakeResponse(header)}),'unknown');
 }
 for(const response of [
   fakeResponse('groups:history',{ok:false,error:'PRIVATE_FIXTURE_ERROR'}),
   fakeResponse('groups:history',{ok:'true'}),
   fakeResponse('groups:history',{ok:true},{ok:false,status:401}),
   fakeResponse('groups:history',{ok:true},{redirected:true}),
   fakeResponse('groups:history',{ok:true},{json:async()=>{throw new Error('PRIVATE_FIXTURE_JSON_ERROR');}}),
 ]){
  assert.equal(await checkSlackHistoryScope(token,{fetchImpl:async()=>response}),'unknown');
 }
 for(const invalid of [undefined,'','token with spaces','xoxb-abc\r\nother','x'.repeat(4097)]){
  let called=false;
  assert.equal(await checkSlackHistoryScope(invalid,{fetchImpl:async()=>{called=true;}}),'unknown');
  assert.equal(called,false);
 }
});
test('transport errors and request or response-body timeouts are bounded and sanitized',async t=>{
 assert.equal(await checkSlackHistoryScope(token,{fetchImpl:async()=>{throw new Error('PRIVATE_FIXTURE_TRANSPORT_TOKEN');}}),'unknown');
 t.mock.timers.enable({apis:['setTimeout']});
 for(const hangBody of [false,true]){
  let signal,bodyStarted=false,settled=false;
  const fetchImpl=async(_url,options)=>{
   signal=options.signal;
   if(!hangBody)return new Promise(()=>{});
   return fakeResponse('groups:history',{ok:true},{json:()=>{bodyStarted=true;return new Promise(()=>{});}});
  };
  const result=checkSlackHistoryScope(token,{fetchImpl,timeoutMs:15}).then(value=>{settled=true;return value;});
  // Let the successful header path reach its deliberately hung JSON body.
  await Promise.resolve();await Promise.resolve();
  assert.equal(bodyStarted,hangBody);
  t.mock.timers.tick(14);
  await Promise.resolve();
  assert.equal(settled,false);assert.equal(signal.aborted,false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted,true);assert.equal(await result,'unknown');assert.equal(settled,true);
 }
});
function mockAgent({failSlack=false}={}){
 const a=Object.create(SlackAIAgent.prototype);a.readOnly=true;a.ready=false;
 a.pool={query:async q=>{assert.equal(q.text,'SELECT 1');return {rows:[]};}};
 a.webClient={conversations:{info:async()=>({ok:true,channel:{id:'CDUMMY',is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}}),history:async()=>assert.fail('History must not be read')},chat:{postMessage:async()=>assert.fail('No notification allowed')}};
 a.slackApp={start:async()=>{if(failSlack)throw new Error('invalid_auth');}};
 a.app={listen:(_port,callback)=>{callback();return {};}};
 return a;
}
test('actual start path launches only once after readiness without waiting; failure does not probe Slack',async()=>{
 const originalFetch=globalThis.fetch,oldToken=process.env.SLACK_BOT_TOKEN,oldChannel=process.env.SLACK_PRIVATE_CHANNEL_ID,oldInfo=logger.info,oldWarn=logger.warn;
 let requests=0,resolveFetch;const logs=[];const a=mockAgent();
 process.env.SLACK_BOT_TOKEN=token;process.env.SLACK_PRIVATE_CHANNEL_ID='CDUMMY';
 logger.info=message=>logs.push(message);logger.warn=message=>logs.push(message);
 globalThis.fetch=async(url,options)=>{
   assert.equal(a.ready,true);assert.equal(a.slackConnected,true);
   assert.equal(url,'https://slack.com/api/auth.test');assert.equal(options.headers.Authorization,'Bearer '+token);
   requests++;
   return new Promise(resolve=>{resolveFetch=resolve;});
 };
 try{
   await a.start();
   assert.equal(a.ready,true);assert.equal(a.privateChannelVerified,true);assert.equal(requests,1);
   assert.equal(logs.some(x=>x.includes('Slack bot groups:history scope:')),false);
   await a.start();assert.equal(requests,1);
   resolveFetch(fakeResponse('chat:write,groups:history',{ok:true,user:'PRIVATE_FIXTURE_ID'}));
   assert.equal(await a.slackScopeCheckPromise,'present');
   assert.deepEqual(logs.filter(x=>x.includes('Slack bot groups:history scope:')),['Slack bot groups:history scope: present']);
   assert.doesNotMatch(logs.join('\n'),/PRIVATE_FIXTURE_ID|synthetic-scope-check-fixture-token|chat:write,groups:history/);
   // Warm startup must reject missing/mismatched/shared metadata even if the
   // previous startup verified it. Read-only mode may still expose readiness.
   a.webClient.conversations.info=async()=>({ok:true,channel:{id:'CDUMMY',is_private:true,is_member:true,is_org_shared:true}});
   await a.start();assert.equal(a.privateChannelVerified,false);assert.equal(requests,1);
   const failed=mockAgent({failSlack:true});await failed.start();
   assert.equal(failed.ready,true);assert.equal(failed.slackConnected,false);assert.equal(requests,1);assert.equal(failed.slackScopeCheckPromise,undefined);
 }finally{
   if(resolveFetch)resolveFetch(fakeResponse(null));
   if(a.slackScopeCheckPromise)await a.slackScopeCheckPromise;
   globalThis.fetch=originalFetch;logger.info=oldInfo;logger.warn=oldWarn;
   if(oldToken===undefined)delete process.env.SLACK_BOT_TOKEN;else process.env.SLACK_BOT_TOKEN=oldToken;
   if(oldChannel===undefined)delete process.env.SLACK_PRIVATE_CHANNEL_ID;else process.env.SLACK_PRIVATE_CHANNEL_ID=oldChannel;
 }
});
