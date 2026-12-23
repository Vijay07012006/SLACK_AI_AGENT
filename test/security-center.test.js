import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import express from 'express';
import {SlackAIAgent} from '../index.js';
import {buildSecurityCenterStatus,renderSecurityCenter} from '../src/dashboard/security-center.js';
import {normalizeHistory,INTEGRATION_HISTORY_SQL} from '../src/dashboard/integration-history.js';
import {renderDashboard,renderViewerDashboard,demoDashboardView} from '../src/dashboard/render.js';
import {SESSION_COOKIE} from '../src/services/dashboard-http-auth.js';

const fixtureOwner='a'.repeat(43),fixtureViewer='b'.repeat(43);
const now=Date.parse('2026-12-23T12:00:00Z'),day=24*60*60*1000;
const date=ms=>new Date(ms).toISOString();
const flags={AUTO_ENABLED:'true',AUTO_DM_ENABLED:'true',MEMBER_ANALYSIS_ENABLED:'true'};
const privateValues={
 DATABASE_URI:'FIXTURE_PRIVATE_DB_SETTING',GROQ_API_KEY:'FIXTURE_PRIVATE_GROQ_VALUE',
 SLACK_BOT_TOKEN:'FIXTURE_PRIVATE_SLACK_BOT',SLACK_SIGNING_SECRET:'FIXTURE_PRIVATE_SIGNING_VALUE',SLACK_APP_TOKEN:'FIXTURE_PRIVATE_APP',
 SLACK_PRIVATE_CHANNEL_ID:'CFIXTUREPRIVATE',SLACK_OPERATOR_IDS:'UFIXTUREOPERATOR',
 GOOGLE_CREDENTIALS:'FIXTURE_PRIVATE_SERVICE_VALUE',GOOGLE_SHEET_ID:'FIXTURE_PRIVATE_SPREADSHEET',
 RESEND_API_KEY:'FIXTURE_PRIVATE_RESEND',ALERT_EMAIL_FROM:'fixture-sender@example.invalid',ALERT_EMAIL_TO:'fixture-owner@example.invalid',
 DASHBOARD_ORIGIN:'https://fixture-origin.example.invalid',DASHBOARD_TOKEN:fixtureOwner,DASHBOARD_VIEWER_TOKEN:fixtureViewer
};
const success={database:'passed',groq:'passed',sheets:'passed',privateChannel:'verified',slack:'passed',email:'accepted'};
function sampleHistory(){
 return [
  {started_at:date(now-60000),finished_at:null,results:{raw:'PRIVATE_PENDING_PAYLOAD'}},
  {started_at:date(now-2*day-1000),finished_at:date(now-2*day),run_id:'PRIVATE_AUDIT_ID',results:{...success,groq:'failed',email:'uncertain',payload:'<img src=x onerror=alert(1)>',providerId:'PRIVATE_PROVIDER_ID'}},
 ];
}
test('security center projects only closed status vocabulary and cannot echo config secrets or identities',()=>{
 const agent={ready:true,stopping:false,readOnly:false,slackConnected:true,privateChannelVerified:true,sheetsAuth:{}};
 const status=buildSecurityCenterStatus(agent,{...flags,...privateValues,OPERATIONS_QA_ENABLED:'true'},{dashboardReadSucceeded:true});
 assert.deepEqual(status,{database:'configured',groq:'configured',slack:'configured',sheets:'configured',email:'configured',browserOrigin:'configured',viewerAccess:'configured',budget:'configured',rollout:'manual',operationalNotes:'configured',dashboardRead:'observed',readiness:'reported_ready',socket:'observed',privateChannel:'observed'});
 const html=renderSecurityCenter({status,history:normalizeHistory(sampleHistory(),now),historyAvailable:true,now});
 const projected=JSON.stringify(status);
 for(const value of Object.values(privateValues)){assert(!projected.includes(value));assert(!html.includes(value));}
 assert.match(html,/Real-member workflows denied/);assert.match(html,/No runtime flag or operator role can grant member consent/);
 assert.match(html,/Configured.*never means provider credentials work/);
 assert.match(html,/Last known startup connection state; not current provider health/);
 assert.match(html,/Read-only; no new scan, provider call or notification/);
 assert.doesNotMatch(html,/<form|<button|<script|<img|onerror=|PRIVATE_PENDING_PAYLOAD|PRIVATE_AUDIT_ID|PRIVATE_PROVIDER_ID/);
});
test('latest pending claim, stale finished evidence and status-only failure summaries are not represented as live health',()=>{
 const html=renderSecurityCenter({history:normalizeHistory(sampleHistory(),now),historyAvailable:true,now});
 assert.match(html,/Latest claim pending/);
 assert.match(html,/Older than 24 hours/);
 assert.match(html,/1 reported failure; 1 uncertain, unconfigured or unreported outcome/);
 assert.match(html,/Delivery uncertain/);
 assert.match(html,/Inspect the configured recipient inbox and provider receipt before any repeat request/);
 assert.match(html,/The 24-hour display threshold is not live health evidence/);
 assert.match(html,/Recorded claims do not confirm recipient receipts/);
 const recent=renderSecurityCenter({history:normalizeHistory([{started_at:date(now-2000),finished_at:date(now-1000),results:success}],now),historyAvailable:true,now});
 assert.match(recent,/Within 24 hours/);assert.match(recent,/Accepted · receipt unverified/);assert.doesNotMatch(recent,/confirmed recipient delivery/);
});
test('missing, malformed and future evidence remain unknown even when configuration looks valid',()=>{
 const empty=buildSecurityCenterStatus({readOnly:true,sheetsAuth:null,ready:false},{GOOGLE_CREDENTIALS:'fixture',PRODUCTION_CHECK_DAILY_LIMIT:'invalid'});
 assert.equal(empty.sheets,'incomplete');assert.equal(empty.email,'not_configured');assert.equal(empty.budget,'incomplete');assert.equal(empty.dashboardRead,'unknown');assert.equal(empty.privateChannel,'not_verified');
 assert.equal(buildSecurityCenterStatus({}, {PRODUCTION_CHECK_DAILY_LIMIT:'0'}).budget,'disabled');
 const html=renderSecurityCenter({status:{...empty,groq:'<img src=x onerror=alert(1)>'},history:normalizeHistory([{started_at:'invalid',finished_at:date(now+1000),results:success}],now),historyAvailable:true,now});
 assert.match(html,/No completed evidence/);assert.match(html,/No verified finish timestamp available/);assert.match(html,/Failure summary is unknown/);assert.match(html,/Unknown/);assert.doesNotMatch(html,/<img|onerror=/);
 const legacy=renderSecurityCenter({status:empty,history:normalizeHistory(sampleHistory(),now),historyAvailable:false,now});
 assert.match(legacy,/History unavailable in this rollout/);assert.match(legacy,/No completed evidence/);assert.doesNotMatch(legacy,/Delivery uncertain|Older than 24 hours/);
});
test('viewer and public demo never render the Security Center even when maliciously given owner status',()=>{
 const status=buildSecurityCenterStatus({ready:true},privateValues,{dashboardReadSucceeded:true});
 const owner=renderDashboard({demo:false,securityStatus:status,providerHistory:sampleHistory()});
 assert.match(owner,/id="security-center"/);assert.match(owner,/href="#security-center"/);
 const demo=renderDashboard({...demoDashboardView(),securityStatus:status,providerHistory:sampleHistory()});
 for(const html of [demo,renderViewerDashboard(8,{sessionAuthenticated:true,securityStatus:status,history:sampleHistory()})]){
  assert.doesNotMatch(html,/id="security-center"|href="#security-center"|Configuration readiness|Durable diagnostic evidence/);
 }
});
test('actual dashboard route: viewer and auth denial never project owner config or read owner rows; owner reuses existing exact transaction',async()=>{
 const old=Object.fromEntries(Object.keys({...privateValues,...flags}).map(k=>[k,process.env[k]]));Object.assign(process.env,privateValues,flags);
 const a=Object.create(SlackAIAgent.prototype);a.app=express();a.ready=true;a.readOnly=false;a.slackConnected=true;a.privateChannelVerified=true;a.sheetsAuth={};
 const ownerCookie=randomBytes(32).toString('base64url'),viewerCookie=randomBytes(32).toString('base64url');const sessions=new Map([[ownerCookie,'owner'],[viewerCookie,'viewer']]);
 a.dashboardSessionStore={resolve:async raw=>sessions.get(raw)??null};
 const sql=[];let providerAccess=0;
 Object.defineProperty(a,'webClient',{get(){providerAccess++;throw Error('Unexpected provider access')}});
 Object.defineProperty(a,'groq',{get(){providerAccess++;throw Error('Unexpected provider access')}});
 a.verifySheet=()=>{providerAccess++;throw Error('Unexpected provider call')};
 a.pool={connect:async()=>({query:async q=>{sql.push(q);if(q.includes('COUNT(*)'))return {rows:[{count:6}]};if(q===INTEGRATION_HISTORY_SQL)return {rows:sampleHistory()};return {rows:[]};},release(){}})};
 a.setupExpress();const server=a.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const url='http://127.0.0.1:'+server.address().port,get=(headers)=>fetch(url+'/dashboard',{headers,redirect:'manual'});
 const cookie=raw=>({cookie:SESSION_COOKIE+'='+raw,accept:'text/html','sec-fetch-mode':'navigate','sec-fetch-site':'same-origin'});
 const aggregate=['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',"SET LOCAL statement_timeout = '5s'",'SELECT COUNT(*) AS count FROM member_analyses','COMMIT'];
 try{
  assert.equal((await get({authorization:'Bearer invalid'})).status,401);assert.equal(sql.length,0);
  // Node fetch sets Sec-Fetch-Mode to cors; this is a non-navigation denial.
  assert.equal((await get(cookie(randomBytes(32).toString('base64url')))).status,401);assert.equal(sql.length,0);
  for(const headers of [cookie(viewerCookie),{authorization:'Bearer '+fixtureViewer}]){
   const res=await get(headers);assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');
   const html=await res.text();assert.doesNotMatch(html,/security-center|Configuration readiness|Durable diagnostic evidence|Groq inference key|PRIVATE_PROVIDER_ID/);
   assert.deepEqual(sql.splice(0),aggregate);
  }
  const forbidden=await fetch(url+'/status',{headers:cookie(viewerCookie)});assert.equal(forbidden.status,403);assert.equal(sql.length,0);
  const owner=await get(cookie(ownerCookie));assert.equal(owner.status,200);assert.equal(owner.headers.get('cache-control'),'no-store');assert.match(owner.headers.get('content-security-policy'),/default-src 'none'/);
  const html=await owner.text();assert.match(html,/id="security-center"/);assert.match(html,/Real-member workflows denied/);assert.match(html,/Dashboard database read/);assert.match(html,/Recorded/);
  for(const value of Object.values(privateValues))assert(!html.includes(value));
  assert.equal(sql.length,6);assert.deepEqual(sql.slice(0,3),[...aggregate.slice(0,2),'SELECT COUNT(*) FROM member_analyses']);assert.match(sql[3],/SELECT started_at,finished_at,results FROM operations_qa_runs/);assert.equal(sql[4],INTEGRATION_HISTORY_SQL);assert.equal(sql[5],'COMMIT');
  assert.equal(providerAccess,0);
 }finally{await new Promise(r=>server.close(r));for(const [k,v] of Object.entries(old)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
