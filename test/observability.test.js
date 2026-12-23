import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import {SlackAIAgent} from '../index.js';
import {SESSION_COOKIE} from '../src/services/dashboard-http-auth.js';
import {createObservability,observabilityFor} from '../src/services/observability.js';
import {renderDashboard,renderViewerDashboard,demoDashboardView} from '../src/dashboard/render.js';
import {renderObservabilityCenter} from '../src/dashboard/observability-center.js';
import {normalizeHistory} from '../src/dashboard/integration-history.js';

test('fixed-label registry has minute buckets, 15/60 windows, accurate means, max and reset',()=>{
 let clock=0;const t=createObservability({clock:()=>clock});
 const win=(length)=>t.snapshot().windows.find(w=>w.minutes===length);
 assert.equal(win(15).total.count,0);assert.equal(win(15).total.meanMs,null);assert.equal(win(15).observedMinutes,1);
 assert.equal(t.record('slack_docs','handled',100),true);
 clock=14*60000;assert.equal(t.record('slack_docs','not_completed',200),true);
 assert.equal(win(15).total.count,2);assert.equal(win(15).total.meanMs,150);assert.equal(win(15).total.maxMs,200);
 assert.equal(win(15).total.notCompleted,1);assert.equal(win(15).series.reduce((sum,b)=>sum+b.count,0),2);
 clock=15*60000;assert.equal(win(15).total.count,1);assert.equal(win(60).total.count,2);
 clock=60*60000;assert.equal(win(60).total.count,1);
 clock=74*60000;assert.equal(win(60).total.count,0);assert.equal(win(60).total.maxMs,null);
 assert.equal(createObservability({clock:()=>clock}).snapshot().windows[1].total.count,0);
 assert.equal(t.snapshot().uptimeSeconds,4440);
});
test('bounded labels, outcomes, sample cap and capped latency reject arbitrary input without reflection',()=>{
 const t=createObservability({clock:()=>1});
 for(const [label,outcome,elapsed] of [['/raw/private?token=SECRET','handled',5],['slack_docs','PRIVATE_ID',5],['slack_docs','handled',NaN],['slack_docs','handled',-1],['slack_docs','handled','SECRET'],['slack_docs','denied',1]])assert.equal(t.record(label,outcome,elapsed),false);
 assert.equal(t.record('workflow_execution','error',999999),true);
 for(let i=0;i<9999;i++)assert.equal(t.record('workflow_execution','aborted',2),true);
 assert.equal(t.record('workflow_execution','handled',3),false);
 const total=t.snapshot().windows[1].total;assert.equal(total.count,10000);assert.equal(total.maxMs,120000);assert.equal(total.saturated,true);assert.equal(total.clamped,true);assert.equal(total.error,1);assert.equal(total.aborted,9999);
 assert.doesNotMatch(JSON.stringify(t.snapshot()),/SECRET|PRIVATE_ID|raw\/private/);
});
test('owner section uses actual bounded elapsed from valid finishes, zero-sample honesty, hostile input not reflected, demo/viewer excluded',()=>{
 const now=Date.parse('2026-12-23T12:00:00Z'),raw=[
  {started_at:'2026-12-23T10:00:00Z',finished_at:null,results:{email:'accepted'}},
  {started_at:'2026-12-23T09:00:00Z',finished_at:'2026-12-23T09:00:02Z',results:{database:'failed',slack:'uncertain',rawError:'SECRET_MARKER'}},
  {started_at:'bad',finished_at:'2026-12-23T09:00:03Z',results:{email:'<script>evil</script>'}}
 ];
 const history=normalizeHistory(raw,now),t=createObservability({clock:()=>0});
 const empty=renderObservabilityCenter({snapshot:t.snapshot(),history,historyAvailable:true,now});
 assert.match(empty,/No authorized operation samples/);assert.match(empty,/2\.00 s recorded elapsed/);assert.match(empty,/Pending claims/);assert.match(empty,/Uncertain delivery/);assert.match(empty,/Reported provider failures/);assert.doesNotMatch(empty,/SECRET_MARKER|<script>evil/);
 t.record('slack_guide','handled',35);
 const html=renderDashboard({sessionAuthenticated:true,totalCount:5,ready:true,providerHistory:raw,observability:t.snapshot()});
 assert.match(html,/id="observability-data"/);assert.match(html,/35 ms/);assert.match(html,/data-observation-filter="15"/);assert.doesNotMatch(renderDashboard(demoDashboardView()),/id="observability-center"/);
 assert.doesNotMatch(renderViewerDashboard(5,{sessionAuthenticated:true}),/id="observability-center"/);
 assert.doesNotMatch(renderDashboard({totalCount:5,observability:t.snapshot()}),/id="observability-center"/);
});
test('actual Slack command metrics count authorized fixed results once; denied operator/channel and legacy fallback omitted',async()=>{
 const env={OPERATIONS_QA_ENABLED:'true',SLACK_OPERATOR_IDS:'UQA123',SLACK_PRIVATE_CHANNEL_ID:'CQA123'},old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 const handlers=new Map(),a=Object.assign(Object.create(SlackAIAgent.prototype),{ready:true,stopping:false,slackApp:{event(){},error(){},action(){},command(name,handler){handlers.set(name,handler);}}});
 let shared=false;a.webClient={conversations:{info:async()=>({ok:true,channel:{id:'CQA123',name:'agent-operations',is_private:true,is_member:true,is_ext_shared:false,is_shared:shared,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}})}};
 try{
  a.setupSlackEvents();const handle=handlers.get('/analyze'),invoke=(text,user='UQA123')=>handle({command:{text,user_id:user,channel_id:'CQA123'},ack:async()=>{},respond:async()=>{}});
  await invoke('docs help','UOTHER');await invoke('UOTHER');assert.equal(observabilityFor(a).snapshot().windows[1].total.count,0);
  shared=true;await invoke('guide help');assert.equal(observabilityFor(a).snapshot().windows[1].total.count,0);
  shared=false;await invoke('docs help');await invoke('docs help');
  const rows=observabilityFor(a).snapshot().windows[1].rows,docs=rows.find(r=>r.label==='slack_docs');
  assert.equal(docs.count,2);assert.equal(docs.handled,1);assert.equal(docs.notCompleted,1);assert.equal(rows.find(r=>r.label==='slack_guide').count,0);
 }finally{for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
test('actual owner HTTP mutation only, no dashboard/read/denied/viewer/self-observation, protected HTML and no raw route input',async()=>{
 const old=Object.fromEntries(['DASHBOARD_TOKEN','DASHBOARD_VIEWER_TOKEN','DASHBOARD_ORIGIN'].map(k=>[k,process.env[k]]));
 const origin='https://agent.example.invalid',ownerRaw=randomBytes(32).toString('base64url'),viewerRaw=randomBytes(32).toString('base64url'),day='2026-12-23';
 Object.assign(process.env,{DASHBOARD_TOKEN:'a'.repeat(43),DASHBOARD_VIEWER_TOKEN:'b'.repeat(43),DASHBOARD_ORIGIN:origin});
 const a=Object.assign(Object.create(SlackAIAgent.prototype),{app:express(),ready:true,readOnly:false,stopping:false});
 a.dashboardSessionStore={resolve:async raw=>raw===ownerRaw?'owner':raw===viewerRaw?'viewer':null};
 a.pool={connect:async()=>({query:async sql=>({rows:typeof sql==='string'&&sql.includes('COUNT(*)')?[{count:'5'}]:[]}),release(){}})};
 a.operationsActionStore={list:async()=>({today:day,proposals:[]}),propose:async()=>({state:'pending'}),decide:async()=>({state:'approved'})};
 a.setupExpress();const server=a.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port,owner={cookie:SESSION_COOKIE+'='+ownerRaw,'sec-fetch-site':'same-origin'},viewer={cookie:SESSION_COOKIE+'='+viewerRaw,'sec-fetch-site':'same-origin'},headers={...owner,origin,'x-agent-action':'review'},path='/ops/actions/'+day+'/propose';
 const req=(path,method='GET',headers={})=>fetch(base+path,{method,headers,redirect:'manual'});
 try{
  await req('/health');await req('/ops/actions','GET',owner);await req('/dashboard','GET',viewer);await req('/dashboard','GET',owner);
  assert.equal((await req(path,'POST',{...viewer,origin,'x-agent-action':'review'})).status,403);
  assert.equal((await req(path,'POST',{...headers,origin:'https://wrong.invalid'})).status,403);
  assert.equal((await req(path+'?SECRET=1','POST',headers)).status,403);
  assert.equal(observabilityFor(a).snapshot().windows[1].total.count,0);
  assert.equal((await req(path,'POST',headers)).status,200);assert.equal((await req(path,'POST',headers)).status,429);
  const snap=observabilityFor(a).snapshot().windows[1];assert.equal(snap.total.count,2);assert.equal(snap.total.handled,1);assert.equal(snap.total.notCompleted,1);
  const ownerPage=await req('/dashboard','GET',owner);assert.equal(ownerPage.status,200);assert.match(await ownerPage.text(),/Observability &amp; incident center/);
  const viewerPage=await req('/dashboard','GET',viewer);assert.doesNotMatch(await viewerPage.text(),/observability-center/);
  assert.equal(observabilityFor(a).snapshot().windows[1].total.count,2);assert.doesNotMatch(JSON.stringify(snap),/SECRET|2026-12-23|cookie/);
 }finally{await new Promise(r=>server.close(r));for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
