import test from 'node:test';
import assert from 'node:assert/strict';
import { createReleaseIntelligence, releaseIntelligenceResponse } from '../src/services/release-intelligence.js';
import { SlackAIAgent } from '../index.js';
const repo='Vijay07012006/SLACK_AI_AGENT', api='https://api.github.com/repos/'+repo;
const sha='a'.repeat(40),channel='CQA123',user='UQA123';
const env={OPERATIONS_QA_ENABLED:'true',SLACK_PRIVATE_CHANNEL_ID:channel,SLACK_OPERATOR_IDS:user,RENDER_GIT_COMMIT:sha};
const request={userId:user,channelId:channel,text:'release',ready:true,stopping:false};
const metadata={ok:true,channel:{id:channel,name:'agent-operations',is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
const time=Date.parse('2026-12-23T12:00:00Z');
const ref={ref:'refs/heads/main',object:{type:'commit',sha}};
const run={id:123,name:'Engineering verification',event:'push',head_branch:'main',head_sha:sha,repository:{full_name:repo},head_repository:{full_name:repo},status:'completed',conclusion:'success',created_at:'2026-12-23T10:00:00Z',updated_at:'2026-12-23T10:05:00Z',display_title:'<@UOTHER> secret-marker',html_url:'https://evil.invalid/injection'};
const json=(data,status=200)=>new Response(JSON.stringify(Array.isArray(data?.workflow_runs)?{total_count:data.workflow_runs.length,...data}:data),{status,headers:{'content-type':'application/json'}});
function harness(replies=[json(ref),json({workflow_runs:[run]})],info=metadata){
 const calls=[];let now=time;
 const client={conversations:{info:async options=>{calls.push(['info',options]);return info;}}};
 const execute=createReleaseIntelligence({now:()=>now,monotonic:()=>now,fetcher:async(url,options)=>{
   calls.push(['fetch',url,options]);const response=replies.shift();
   if(response instanceof Error)throw response;
   return response;
 }});
 return {calls,client,execute,advance:ms=>now+=ms};
}
test('two exact unauthenticated GETs, same shared deadline, allowlisted evidence and fixed links only',async()=>{
 const h=harness();const result=await h.execute(h.client,request,env);
 assert.deepEqual(result,{status:'found',sha,runId:123,runStatus:'completed',conclusion:'success',processRevision:'matches'});
 assert.deepEqual(h.calls[0],['info',{channel}]);
 const calls=h.calls.slice(1);
 assert.deepEqual(calls.map(c=>c[1]),[api+'/git/ref/heads/main',api+'/actions/workflows/ci.yml/runs?branch=main&event=push&head_sha='+sha+'&per_page=5']);
 for(const [,url,options] of calls){assert.equal(new URL(url).origin,'https://api.github.com');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.headers.Authorization,undefined);assert.equal(options.body,undefined);}
 assert.equal(calls[0][2].signal,calls[1][2].signal);
 const response=releaseIntelligenceResponse(result);
 assert.equal(response.unfurl_media,false);assert.equal(response.unfurl_links,false);
 assert.match(response.text,/CI is not proof/);assert.match(response.text,/actions\/runs\/123/);
 assert.doesNotMatch(response.text,/secret-marker|evil\.invalid|UOTHER/);
});
test('denials and malformed commands never reach GitHub; channel checks are fresh and fail closed',async()=>{
 for(const [r,e] of [[{...request,userId:'UOTHER'},env],[{...request,channelId:'COTHER'},env],[request,{...env,OPERATIONS_QA_ENABLED:'false'}],[{...request,ready:false},env],[{...request,stopping:true},env],[{...request,text:'release https://evil.invalid'},env],[{...request,text:'Release'},env]]){
   const h=harness();assert.notEqual((await h.execute(h.client,r,e)).status,'found');assert.deepEqual(h.calls,[]);
 }
 for(const flags of [{id:'COTHER'},{name:'other'},{is_shared:true},{is_org_shared:true},{is_ext_shared:true},{is_private:false},{is_archived:true},{is_member:false},{is_shared:undefined}]){
   const h=harness([],{...metadata,channel:{...metadata.channel,...flags}});
   assert.equal((await h.execute(h.client,request,env)).status,'denied');assert.deepEqual(h.calls,[['info',{channel}]]);
 }
});
test('rate errors, invalid refs, wrong CI provenance, stale, malformed and oversized responses abstain',async()=>{
 const cases=[
   [[json({},429)],'rate_limited'],[[json({},403)],'rate_limited'],[[json({},500)],'unavailable'],
   [[new Error('secret-marker')],'unavailable'],[[json({...ref,object:{type:'commit',sha:'https://evil.invalid'}})],'unavailable'],
   [[new Response('x'.repeat(262145),{headers:{'content-type':'application/json'}})],'unavailable'],
   [[json(ref),json({workflow_runs:[{...run,head_sha:'b'.repeat(40)}]})],'missing'],
   [[json(ref),json({workflow_runs:[{...run,event:'pull_request'}]})],'missing'],
   [[json(ref),json({workflow_runs:[{...run,head_repository:{full_name:'other/repo'}}]})],'missing'],
   [[json(ref),json({workflow_runs:[{...run,name:'Other workflow'}]})],'missing'],
   [[json(ref),json({workflow_runs:[{...run,created_at:'2026-12-21T10:00:00Z',updated_at:'2026-12-21T10:05:00Z'}]})],'stale'],
   [[json(ref),json({workflow_runs:[{...run,conclusion:'<@UOTHER>'}]})],'unavailable'],
   [[json(ref),json({workflow_runs:[{...run,id:'123|https://evil.invalid'}]})],'unavailable'],
   [[json(ref),json({workflow_runs:[{...run,updated_at:'2026-12-24T09:00:00Z'}]})],'unavailable'],
   [[json(ref),new Response('<html>secret-marker</html>',{headers:{'content-type':'text/html'}})],'unavailable'],
   [[json(ref),json({workflow_runs:[]})],'missing'],
   [[json(ref),json({total_count:6,workflow_runs:[run]})],'unavailable'],
 ];
 for(const [replies,status] of cases){
  const h=harness(replies);const result=await h.execute(h.client,request,env);assert.equal(result.status,status);
  assert.doesNotMatch(releaseIntelligenceResponse(result).text,/secret-marker|evil\.invalid|UOTHER/);
  assert.ok(h.calls.length<=3);
 }
});
test('newer pending run outweighs older success and process revision is status only',async()=>{
 const newer={...run,id:124,created_at:'2026-12-23T11:00:00Z',updated_at:'2026-12-23T11:05:00Z',status:'in_progress',conclusion:null};
 const h=harness([json(ref),json({workflow_runs:[run,newer]})]);
 const result=await h.execute(h.client,request,{...env,RENDER_GIT_COMMIT:'b'.repeat(40)});
 assert.equal(result.runStatus,'in_progress');assert.equal(result.processRevision,'differs');
 assert.doesNotMatch(releaseIntelligenceResponse(result).text,/b{40}|Engineering verification: success/);
 assert.match(releaseIntelligenceResponse({...result,processRevision:'secret-marker'}).text,/unknown/);
});
test('global single flight and five-minute cooldown count failures without retries',async()=>{
 let resolve;const waiting=new Promise(r=>resolve=r);
 const h=harness([json(ref),json({workflow_runs:[run]}),json({},429)]);
 const client={conversations:{info:()=>waiting}};
 const first=h.execute(client,request,env);
 assert.equal((await h.execute(client,request,env)).status,'cooldown');
 resolve(metadata);assert.equal((await first).status,'found');
 h.advance(299999);assert.equal((await h.execute(h.client,request,env)).status,'cooldown');
 h.advance(1);assert.equal((await h.execute(h.client,request,env)).status,'rate_limited');
 assert.equal((await h.execute(h.client,request,env)).status,'cooldown');
 assert.equal(h.calls.filter(c=>c[0]==='fetch').length,3);
});
test('actual Slack handler routes exact release only, ACKs before access and responds privately without unfurls',async()=>{
 const old=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));Object.assign(process.env,env);
 const h=harness();const handlers=new Map(),out=[],events=[];
 // The real handler intentionally uses wall time. Keep this synthetic
 // successful run fresh regardless of the day CI executes; the unit harness
 // above continues to exercise explicit stale evidence with its fixed clock.
 const current=Date.now(),freshRun={...run,created_at:new Date(current-120000).toISOString().slice(0,19)+'Z',updated_at:new Date(current-60000).toISOString().slice(0,19)+'Z'};
 const oldFetch=globalThis.fetch;const replies=[json(ref),json({workflow_runs:[freshRun]})];globalThis.fetch=async()=>{events.push("fetch");return replies.shift();};
 const a=Object.create(SlackAIAgent.prototype);
 a.ready=true;a.stopping=false;a.webClient=h.client;
 a.slackApp={event(){},error(){},command(name,handler){handlers.set(name,handler);},action(){}};
 try{
  a.setupSlackEvents();const handler=handlers.get('/analyze');
  const invoke=(text,who=user)=>handler({command:{text,channel_id:channel,user_id:who},ack:async()=>events.push('ack'),respond:async payload=>{events.push('reply');out.push(payload);}});
  await invoke('release https://evil.invalid');assert.match(out.at(-1).text,/no arguments/);
  await invoke('release','UOTHER');assert.match(out.at(-1).text,/Not authorized/);
  a.ready=false;await invoke('release');assert.match(out.at(-1).text,/unavailable/);
  a.ready=true;a.webClient={conversations:{info:async()=>{events.push('info');return metadata;}}};
  await invoke('release');assert.match(out.at(-1).text,/Engineering verification: success/);
  await invoke('release');assert.match(out.at(-1).text,/cooldown/);
  await invoke('UQA123');assert.match(out.at(-1).text,/consent/);
  assert.deepEqual(h.calls,[]);
  assert.ok(out.every(r=>r.response_type==='ephemeral'));
  assert.ok(out.every(r=>r.unfurl_links===false&&r.unfurl_media===false));
  assert.deepEqual(events,['ack','reply','ack','reply','ack','reply','ack','info','fetch','fetch','reply','ack','reply','ack','reply']);
 }finally{globalThis.fetch=oldFetch;for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
