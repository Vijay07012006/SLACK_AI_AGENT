import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeTriage,createIncidentTriage,incidentTriageResponse} from '../src/services/incident-triage.js';
import {INTEGRATION_HISTORY_SQL} from '../src/dashboard/integration-history.js';
import {SlackAIAgent} from '../index.js';
const now=Date.parse('2026-12-23T12:00:00Z'),channel='CQA123',user='UQA123';
const env={OPERATIONS_QA_ENABLED:'true',SLACK_PRIVATE_CHANNEL_ID:channel,SLACK_OPERATOR_IDS:user};
const request={text:'triage',userId:user,channelId:channel};
const metadata={ok:true,channel:{id:channel,name:'agent-operations',is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
const results={database:'passed',groq:'passed',sheets:'passed',privateChannel:'verified',slack:'passed',email:'accepted'};
const row={started_at:'2026-12-23T10:00:00Z',finished_at:'2026-12-23T10:05:00Z',results};
const expected=['BEGIN READ ONLY',"SET LOCAL statement_timeout = '2s'",INTEGRATION_HISTORY_SQL,'COMMIT'];
function harness(rows=[row],info=metadata){
 let monotonic=100;const calls=[];
 const client={query:async q=>{calls.push(['query',q.text]);assert.ok(q.query_timeout>0&&q.query_timeout<=8000);return {rows:q.text===INTEGRATION_HISTORY_SQL?rows:[]};},release:destroy=>calls.push(['release',destroy])};
 const agent={ready:true,stopping:false,readOnly:false,webClient:{conversations:{info:async data=>{calls.push(['info',data]);return info;}}},pool:{connect:async()=>{calls.push(['connect']);return client;}}};
 return {agent,client,calls,advance:ms=>monotonic+=ms,execute:createIncidentTriage({now:()=>now,monotonic:()=>monotonic})};
}
test('one bounded status-only SELECT in a read-only transaction; no provider, member, or raw identity query',async()=>{
 const h=harness();const result=await h.execute(h.agent,request,env);
 assert.equal(result.status,'found');assert.equal(result.freshness,'recent');
 assert.deepEqual(h.calls,[['info',{channel}],['connect'],...expected.map(q=>['query',q]),['release',false]]);
 assert.match(INTEGRATION_HISTORY_SQL,/LIMIT 20$/);assert.doesNotMatch(INTEGRATION_HISTORY_SQL,/member_analyses|SELECT run_id|SELECT \*/);
 const response=incidentTriageResponse(result);
 assert.match(response.text,/accepted \(receipt unverified\)/);
 assert.match(response.text,/No issue reported in the latest finished claim/);
 assert.match(response.text,/not a live diagnosis/);assert.equal(response.unfurl_links,false);assert.equal(response.unfurl_media,false);
 assert.match(response.text,/20aa50a93c634656dc85c638d0afb229f839c28b/);
});
test('denied operator/channel/flag, invalid argument, readiness or read-only mode never reach DB',async()=>{
 for(const [agentOverrides,r,e,status] of [
  [{},{...request,userId:'UOTHER'},env,'denied'],[{},{...request,channelId:'COTHER'},env,'denied'],[{},request,{...env,OPERATIONS_QA_ENABLED:'false'},'denied'],
  [{},{...request,text:'triage https://evil.invalid'},env,'invalid'],[{},{...request,text:'Triage'},env,'invalid'],
  [{ready:false},request,env,'unavailable'],[{stopping:true},request,env,'unavailable'],[{readOnly:true},request,env,'unavailable'],[{readOnly:undefined},request,env,'unavailable']
 ]){
  const h=harness();assert.equal((await h.execute({...h.agent,...agentOverrides},r,e)).status,status);assert.deepEqual(h.calls,[]);
 }
 for(const flags of [{id:'COTHER'},{name:'other'},{is_shared:true},{is_ext_shared:true},{is_org_shared:true},{is_private:false},{is_member:false},{is_archived:true},{is_shared:undefined}]){
  const h=harness([],{...metadata,channel:{...metadata.channel,...flags}});assert.equal((await h.execute(h.agent,request,env)).status,'denied');assert.deepEqual(h.calls,[['info',{channel}]]);
 }
});
test('rank pending and uncertain delivery ahead of failure, missing configuration and outdated status; never leak hostile data',()=>{
 const older={...row,started_at:'2026-12-21T08:00:00Z',finished_at:'2026-12-21T08:01:00Z',results:{...results,email:'uncertain'},run_id:'PRIVATE_RUN'};
 const latest={...row,started_at:'2026-12-22T09:00:00Z',finished_at:'2026-12-22T09:01:00Z',results:{...results,database:'failed',sheets:'not_configured',groq:'<@UOTHER> secret-marker',rawError:'PRIVATE_ERROR'}};
 const pending={...row,started_at:'2026-12-23T10:15:00Z',finished_at:null,results:{email:'accepted'}};
 const invalid={...row,started_at:'not-a-date',finished_at:'<script>evil</script>'};
 const summary=summarizeTriage([pending,invalid,latest,older],now);
 assert.equal(summary.pending,1);assert.equal(summary.invalid,1);assert.equal(summary.freshness,'stale');assert.deepEqual(summary.unresolvedDelivery,['email']);
 const text=incidentTriageResponse(summary).text;
 assert.match(text,/1\. Pending claim/);assert.match(text,/2\. Uncertain delivery/);assert.match(text,/older than 24 hours/);
 assert.ok(text.indexOf('PostgreSQL — failed')<text.indexOf('Sheets metadata — not configured'));
 assert.doesNotMatch(text,/PRIVATE_RUN|PRIVATE_ERROR|UOTHER|secret-marker|<script>|2026-12-22T/);
 assert.equal(summarizeTriage([],now).status,'empty');
 assert.match(incidentTriageResponse(summarizeTriage([],now)).text,/Current provider state is unknown/);
 assert.match(incidentTriageResponse(summarizeTriage([invalid],now)).text,/No valid finished evidence/);
 assert.equal(summarizeTriage(Array(21).fill(row),now).status,'unavailable');
});
test('schema unavailable, malformed query result, failed connection and cooldown abstain without retry or leaking exceptions',async()=>{
 const h=harness();h.client.query=async q=>{h.calls.push(['query',q.text]);if(q.text===INTEGRATION_HISTORY_SQL)throw Error('PRIVATE_ERROR');return {rows:[]};};
 assert.equal((await h.execute(h.agent,request,env)).status,'unavailable');assert.deepEqual(h.calls.at(-1),['release',true]);assert.equal(h.calls.filter(c=>c[1]===INTEGRATION_HISTORY_SQL).length,1);
 assert.equal((await h.execute(h.agent,request,env)).status,'cooldown');
 h.advance(60_000);assert.equal((await h.execute(h.agent,request,env)).status,'unavailable');
 const malformed=harness(null);assert.equal((await malformed.execute(malformed.agent,request,env)).status,'unavailable');assert.deepEqual(malformed.calls.at(-1),['release',true]);
 const unavailable=harness();unavailable.agent.pool.connect=async()=>{throw Error('SECRET');};assert.equal((await unavailable.execute(unavailable.agent,request,env)).status,'unavailable');
 assert.doesNotMatch(incidentTriageResponse({status:'unavailable',error:'SECRET'}).text,/SECRET/);
});
test('global single flight and downtime recheck deny before database acquisition',async()=>{
 const h=harness();let release;const delayed=new Promise(r=>release=r);h.agent.webClient.conversations.info=()=>delayed;
 const first=h.execute(h.agent,request,env);assert.equal((await h.execute(h.agent,request,env)).status,'cooldown');
 h.agent.stopping=true;release(metadata);assert.equal((await first).status,'unavailable');assert.deepEqual(h.calls,[]);
});
test('expired acquisition deadline discards a late connection without querying it',async()=>{
 const h=harness();let resolve;
 h.agent.webClient.conversations.info=async()=>{h.advance(7990);return metadata;};
 h.agent.pool.connect=()=>new Promise(r=>resolve=r);
 const result=await h.execute(h.agent,request,env);
 assert.equal(result.status,'unavailable');
 resolve(h.client);await new Promise(r=>setImmediate(r));
 assert.deepEqual(h.calls,[['release',true]]);
});
test('actual command handler ACKs, routes exact triage only and replies ephemerally',async()=>{
 const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 const h=harness(),a=Object.assign(Object.create(SlackAIAgent.prototype),h.agent),handlers=new Map(),out=[],events=[];
 a.slackApp={event(){},error(){},command(name,handler){handlers.set(name,handler);},action(){}};
 try{
  a.setupSlackEvents();const handle=handlers.get('/analyze');
  const invoke=(text,who=user)=>handle({command:{text,user_id:who,channel_id:channel},ack:async()=>events.push('ack'),respond:async r=>{events.push('reply');out.push(r);}});
  await invoke('triage more');assert.match(out.at(-1).text,/no arguments/);
  await invoke('triage','UOTHER');assert.match(out.at(-1).text,/Not authorized/);
  a.readOnly=true;await invoke('triage');assert.match(out.at(-1).text,/unavailable/);assert.deepEqual(h.calls,[]);
  a.readOnly=false;await invoke('triage');assert.match(out.at(-1).text,/recorded status evidence/);
  await invoke('triage');assert.match(out.at(-1).text,/cooldown/);
  await invoke('UQA123');assert.match(out.at(-1).text,/consent/);
  assert.deepEqual(h.calls,[['info',{channel}],['connect'],...expected.map(q=>['query',q]),['release',false]]);
  assert.ok(out.every(r=>r.response_type==='ephemeral'&&r.unfurl_links===false&&r.unfurl_media===false));
  assert.deepEqual(events,Array(6).fill(['ack','reply']).flat());
 }finally{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
