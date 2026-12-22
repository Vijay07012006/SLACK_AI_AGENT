import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { SlackAIAgent } from '../index.js';
import { checkProduction } from '../src/services/production-check.js';
import {renderDashboard} from '../src/dashboard/render.js';
const buildAgent=()=>{
 const a=Object.create(SlackAIAgent.prototype), calls=[];
 a.ready=true;a.readOnly=true;a.app=express();a.thresholds={dm:85,sales:60};
 a.pool={query:async q=>{assert.equal(q.text,'SELECT 1');calls.push('db');}};
 a.dependencies={analyzeWithAI:async(_model,member)=>{assert.equal(member.title,'Synthetic QA engineer');calls.push('ai');},saveMemberAnalysis:async()=>assert.fail('Unexpected write')};
 a.sheetsAuth={};a.verifySheet=async()=>calls.push('sheets');
 a.webClient={conversations:{info:async()=>({ok:true,channel:{is_private:true,is_member:true}})},chat:{postMessage:async p=>{assert.match(p.text,/PRODUCTION CHECK/);assert.match(p.text,/No member or CRM record was created/);calls.push('slack');return {ok:true};}}};
 return {a,calls};
};
test('provider check uses fixed synthetic input, DB read, Sheet metadata, one private Slack message',async()=>{
 const {a,calls}=buildAgent();const result=await checkProduction(a,{GOOGLE_SHEET_ID:'DUMMY',SLACK_PRIVATE_CHANNEL_ID:'CDUMMY'});
 assert.deepEqual(result,{database:'passed',slack:'passed',groq:'passed',sheets:'passed',email:'not_configured'});assert.deepEqual(calls,['db','ai','sheets','slack']);
 a.webClient.conversations.info=async()=>({ok:true,channel:{is_private:false,is_member:true}});assert.equal((await checkProduction(a,{})).slack,'failed');assert.equal(calls.filter(x=>x==='slack').length,1);
});
test('production check endpoint needs auth and explicit request header; rate cap prevents repeats',async()=>{
 const {a,calls}=buildAgent();const token='x'.repeat(32),old=process.env.DASHBOARD_TOKEN;process.env.DASHBOARD_TOKEN=token;a.setupExpress();const server=a.app.listen(0,'127.0.0.1');
 try{await new Promise(r=>server.once('listening',r));const url='http://127.0.0.1:'+server.address().port+'/ops/self-test';const auth={authorization:'Bearer '+token};
 assert.equal((await fetch(url,{method:'POST'})).status,401);assert.equal((await fetch(url,{method:'POST',headers:auth})).status,403);assert.equal(calls.length,0);
 const headers={...auth,'X-Agent-Check':'run'};const res=await fetch(url,{method:'POST',headers});assert.equal(res.status,200);assert.equal((await res.json()).checks.slack,'passed');assert.equal((await fetch(url,{method:'POST',headers})).status,429);assert.equal(calls.filter(x=>x==='slack').length,1);
 }finally{await new Promise(r=>server.close(r));if(old===undefined)delete process.env.DASHBOARD_TOKEN;else process.env.DASHBOARD_TOKEN=old;}
});
test('read-only production rollout blocks member analysis and has live controls without demo',async()=>{
 const {a,calls}=buildAgent();assert.equal(await a.analyzeAndPostMember({id:'UTEST1',name:'Test'}),null);assert.deepEqual(calls,[]);
 const html=renderDashboard({readOnly:true,recent:[]});assert.match(html,/Read-only production rollout/);assert.match(html,/data-live="true"/);assert.match(html,/Refresh now/);assert.match(html,/Run integration check/);assert(!html.includes('scenario-lab'));
});
