/** Local-only, synthetic benchmark of the actual protected dashboard HTTP handler. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import os from 'node:os';
import http from 'node:http';
import express from 'express';

// This harness must never load a production configuration, even accidentally.
// It intentionally never constructs SlackAIAgent or opens a real database.
const sensitive = ['DATABASE_URI','SLACK_BOT_TOKEN','SLACK_APP_TOKEN','SLACK_SIGNING_SECRET',
  'GROQ_API_KEY','GOOGLE_CREDENTIALS','RESEND_API_KEY','DASHBOARD_TOKEN','DASHBOARD_VIEWER_TOKEN',
  'DASHBOARD_ORIGIN','RENDER_EXTERNAL_URL','DOTENV_CONFIG_PATH','PGHOST','PGHOSTADDR','PGSERVICE'];
if (existsSync('.env') || sensitive.some(k => process.env[k])) {
  throw new Error('Use a clean isolated checkout with no .env or integration configuration.');
}
process.env.DASHBOARD_TOKEN = randomBytes(32).toString('base64url');
process.env.DASHBOARD_ORIGIN = 'https://benchmark.example.invalid';
const { SlackAIAgent } = await import('../index.js');
const { SESSION_COOKIE } = await import('../src/services/dashboard-http-auth.js');
const { INTEGRATION_HISTORY_SQL } = await import('../src/dashboard/integration-history.js');
const cookie = SESSION_COOKIE + '=' + randomBytes(32).toString('base64url');
const rawSession = cookie.slice(SESSION_COOKIE.length + 1);
const fixedTime = Date.parse('2026-01-01T12:00:00Z');
const iso = t => new Date(t).toISOString();
const results = { database:'passed',groq:'passed',sheets:'passed',privateChannel:'verified',slack:'passed',email:'accepted' };
const history = Array.from({length:20}, (_,i) => {
  const started = fixedTime - (i+1)*60_000;
  return {started_at:iso(started), finished_at:i===0?null:iso(started+1000+100*i),
    results:i%4===0?{...results,email:'uncertain'}:{...results}};
});
const agent = Object.assign(Object.create(SlackAIAgent.prototype), {
  app:express(), ready:true, readOnly:false, stopping:false,
  dashboardSessionStore:{ resolve:async value=>value===rawSession?'owner':null }
});
let dbReads=0, sessionReads=0;
agent.dashboardSessionStore.resolve=async value=>{sessionReads++;return value===rawSession?'owner':null;};
agent.pool={
  connect:async()=>({
    query:async sql=>{
      if (sql==='SELECT COUNT(*) FROM member_analyses') {dbReads++;return {rows:[{count:'10'}]};}
      if (sql===INTEGRATION_HISTORY_SQL) {dbReads++;return {rows:history};}
      if (typeof sql==='string' && sql.startsWith('SELECT started_at,finished_at,results FROM operations_qa_runs WHERE run_id NOT LIKE')) {
        dbReads++;return {rows:[{started_at:iso(fixedTime-30_000),finished_at:iso(fixedTime),results:{database:'passed',ai:'passed',crm:'passed',slack:'passed'}}]};
      }
      if (/^(BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY|SET LOCAL statement_timeout = '5s'|COMMIT|ROLLBACK)$/.test(sql)) return {rows:[]};
      throw new Error('Unexpected database access in synthetic benchmark');
    },release(){}
  })
};
agent.setupExpress();
const server=agent.app.listen(0,'127.0.0.1');
await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
const base='http://127.0.0.1:'+server.address().port;
const headers={cookie,'sec-fetch-site':'same-origin','sec-fetch-mode':'navigate',accept:'text/html'};
async function measure(){
  const start=performance.now();
  const response=await fetch(base+'/dashboard',{headers,redirect:'manual',signal:AbortSignal.timeout(5000)});
  const html=await response.text();
  const elapsed=performance.now()-start;
  assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  assert.match(html,/id="observability-center"/);assert.match(html,/id="action-center"/);
  assert.equal((html.match(/class="audit-history-row"/g)||[]).length,20);
  assert.doesNotMatch(html,/class="member-row"/);assert.ok(!html.includes(rawSession));
  return {elapsed,bytes:Buffer.byteLength(html)};
}
try {
  const before=await new Promise((resolve,reject)=>{
    const request=http.get(base+'/dashboard',{headers:{'sec-fetch-site':'same-origin','sec-fetch-mode':'navigate',accept:'text/html'},timeout:5000},response=>{
      response.resume();response.on('end',()=>resolve(response));
    });
    request.on('error',reject);request.on('timeout',()=>request.destroy(new Error('Navigation timeout')));
  });
  assert.equal(before.statusCode,303);assert.equal(before.headers.location,'/login');
  assert.equal(dbReads,0);
  for(let i=0;i<20;i++)await measure();
  const measurements=[];
  for(let i=0;i<100;i++)measurements.push(await measure());
  assert.equal(dbReads,360);assert.equal(sessionReads,120);
  const t=measurements.map(v=>v.elapsed).sort((a,b)=>a-b);
  const percentile=p=>t[Math.ceil(p*t.length)-1];
  const round=v=>Number(v.toFixed(3));
  console.log(JSON.stringify({
    methodology:'loopback HTTP, actual protected route, in-memory synthetic session and DB adapters',
    node:process.version,platform:process.platform,arch:process.arch,
    cpu:os.cpus()[0]?.model??'unavailable',availableParallelism:os.availableParallelism(),
    warmups:20,samples:t.length,historyRowsPerRequest:20,
    minBytes:Math.min(...measurements.map(v=>v.bytes)),maxBytes:Math.max(...measurements.map(v=>v.bytes)),
    minMs:round(t[0]),p50Ms:round(percentile(.5)),p95Ms:round(percentile(.95)),p99Ms:round(percentile(.99)),
    meanMs:round(t.reduce((a,b)=>a+b,0)/t.length),maxMs:round(t.at(-1))
  },null,2));
} finally {
  await new Promise(resolve=>server.close(resolve));
}
