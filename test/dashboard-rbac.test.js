import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { SlackAIAgent } from '../index.js';
import { dashboardAuth } from '../src/services/safety.service.js';

const owner='a'.repeat(43),viewer='b'.repeat(43);
const basic=(role,value)=>'Basic '+Buffer.from(role+':'+value).toString('base64');
function runAuth(env,header,allowViewer=true){
 let role=null,status=200;
 const req={get:()=>header};
 const res={set:()=>res,status:n=>{status=n;return res},send:()=>res};
 dashboardAuth(env,{allowViewer})(req,res,()=>{role=req.dashboardRole});
 return {role,status};
}
test('strict role credentials and fail-closed optional viewer configuration',()=>{
 const env={DASHBOARD_TOKEN:owner,DASHBOARD_VIEWER_TOKEN:viewer};
 for(const header of ['Bearer '+owner,basic('admin',owner)])assert.deepEqual(runAuth(env,header),{role:'owner',status:200});
 for(const header of ['Bearer '+viewer,basic('viewer',viewer)])assert.deepEqual(runAuth(env,header),{role:'viewer',status:200});
 for(const header of [basic('admin',viewer),basic('viewer',owner),basic('other',owner),basic('admin',owner)+'!!','Bearer '+owner+',Bearer '+viewer,'Bearer '+owner+' '])assert.equal(runAuth(env,header).status,401);
 assert.equal(runAuth(env,'Bearer '+viewer,false).status,403);
 for(const bad of [undefined,'short',owner,'x'.repeat(42),'a'.repeat(129),'x y'.repeat(43)])assert.equal(runAuth({...env,DASHBOARD_VIEWER_TOKEN:bad},basic('viewer',bad)).status,401);
 assert.equal(runAuth({DASHBOARD_VIEWER_TOKEN:viewer},'Bearer '+viewer).status,503);
});
test('live routes authorize before queries and viewer cannot receive owner data or execute provider checks',async()=>{
 const prev={DASHBOARD_TOKEN:process.env.DASHBOARD_TOKEN,DASHBOARD_VIEWER_TOKEN:process.env.DASHBOARD_VIEWER_TOKEN};
 Object.assign(process.env,{DASHBOARD_TOKEN:owner,DASHBOARD_VIEWER_TOKEN:viewer});
 const a=Object.create(SlackAIAgent.prototype);a.app=express();a.ready=true;a.thresholds={dm:85};const sql=[];
 a.pool={connect:async()=>({query:async q=>{sql.push(q);if(q.includes('COUNT(*)'))return {rows:[{count:'3'}]};return {rows:[]};},release(){}})};
 a.setupExpress();const server=a.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const url='http://127.0.0.1:'+server.address().port, get=(p,h)=>fetch(url+p,{headers:{authorization:h}}),post=(h,site)=>fetch(url+'/ops/self-test',{method:'POST',headers:{authorization:h,'x-agent-check':'run',...(site?{'sec-fetch-site':site}:{})}});
  assert.equal((await get('/dashboard','Bearer invalid')).status,401);
  assert.equal((await get('/status',basic('viewer',viewer))).status,403);
  assert.equal((await post(basic('viewer',viewer),'same-origin')).status,403);
  assert.equal((await post(basic('admin',owner),'cross-site')).status,403);
  assert.equal((await post(basic('admin',owner),'same-site')).status,403);
  assert.equal(sql.length,0);assert.equal(a.checkRunning,undefined);
  const view=await get('/dashboard',basic('viewer',viewer));assert.equal(view.status,200);assert.equal(view.headers.get('cache-control'),'no-store');
  const html=await view.text();assert.match(html,/Fewer than 5/);
  assert.doesNotMatch(html,/provider-check|audit-history-data|member-row|dashboard.js/);
  assert.deepEqual(sql,['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY',"SET LOCAL statement_timeout = '5s'",'SELECT COUNT(*) AS count FROM member_analyses','COMMIT']);
  sql.length=0;
  assert.equal((await get('/status',basic('admin',owner))).status,200);
  const ownerView=await get('/dashboard',basic('admin',owner));assert.equal(ownerView.status,200);
  const ownerHtml=await ownerView.text();assert.match(ownerHtml,/Run integration check/);assert.match(ownerHtml,/Member review is paused pending verified consent/);assert.doesNotMatch(ownerHtml,/member-row|Score breakdown|Recent analyses/);
  assert(!sql.some(q=>/member_name|member_title|fit_score|analyzed_at|member_id/.test(q)));
 }finally{await new Promise(r=>server.close(r));for(const [k,v] of Object.entries(prev)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}
});
