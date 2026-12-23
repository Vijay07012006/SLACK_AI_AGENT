import assert from 'node:assert/strict';
import test from 'node:test';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import http from 'node:http';
import express from 'express';
import {parseReleaseDelivery,validReleaseSignature,releaseEventConfig,registerGithubReleaseWebhook,RELEASE_REPOSITORY} from '../src/services/github-release-events.js';
import {verifiedWorkspaceNamespace} from '../src/services/workspace-preferences.js';
import {renderDashboard,renderViewerDashboard,demoDashboardView} from '../src/dashboard/render.js';
const now=Date.now(),iso=n=>new Date(n).toISOString().slice(0,19)+'Z';
const repo={id:1286910164,full_name:RELEASE_REPOSITORY,private:false};
const payload=()=>({action:'completed',repository:{...repo},workflow:{id:464368925,path:'.github/workflows/ci.yml'},workflow_run:{id:123,workflow_id:464368925,name:'Engineering verification',head_branch:'main',event:'push',status:'completed',repository:{...repo},head_repository:{...repo},run_attempt:1,head_sha:'a'.repeat(40),conclusion:'success',created_at:iso(now-6000),updated_at:iso(now-1000),head_commit:{message:'untrusted private fixture <script>'}},sender:{login:'untrusted-fixture-user'}});
const raw=x=>Buffer.from(JSON.stringify(x));
const signature=(data,secret)=>'sha256='+createHmac('sha256',secret).update(data).digest('hex');
test('GitHub signature validates exact bytes only and never accepts malformed digests',()=>{
 const secret=randomBytes(32).toString('base64url'),body=raw(payload()),sig=signature(body,secret);
 assert.equal(validReleaseSignature(body,secret,sig),true);
 for(const x of [undefined,'',sig+'\n',sig.toUpperCase(),'sha1='+sig.slice(7),'sha256='+'a'.repeat(64)])assert.equal(validReleaseSignature(body,secret,x),false);
 assert.equal(validReleaseSignature(Buffer.concat([body,Buffer.from(' ')]),secret,sig),false);
 assert.equal(validReleaseSignature(body,randomBytes(32).toString('base64url'),sig),false);
 assert.equal(releaseEventConfig({GITHUB_WEBHOOK_ENABLED:'false',GITHUB_WEBHOOK_SECRET:secret}),null);
 assert.equal(releaseEventConfig({GITHUB_WEBHOOK_ENABLED:'true',GITHUB_WEBHOOK_SECRET:'short'}),null);
 assert.equal(releaseEventConfig({GITHUB_WEBHOOK_ENABLED:'true',GITHUB_WEBHOOK_SECRET:secret,DASHBOARD_TOKEN:secret}),null);
});
test('release event allowlist records only exact main CI public metadata, independently of headers',()=>{
 const delivery=randomUUID(),body=payload(),parsed=parseReleaseDelivery(raw(body),'workflow_run',delivery,now);
 assert.deepEqual(parsed,{status:'accepted',record:{deliveryId:delivery,runId:123,attempt:1,sha:'a'.repeat(40),conclusion:'success',updatedAt:body.workflow_run.updated_at}});
 assert.doesNotMatch(JSON.stringify(parsed),/untrusted|sender|head_commit/);
 for(const mutate of [
  b=>b.repository.id=42,b=>b.repository.private=true,b=>b.repository.full_name='Other/Repo',b=>b.action='in_progress',
  b=>b.workflow_run.workflow_id=42,b=>b.workflow_run.name='Different',b=>b.workflow_run.event='pull_request',
  b=>b.workflow_run.head_branch='feature',b=>b.workflow_run.status='in_progress',b=>b.workflow_run.repository.id=42,
  b=>b.workflow_run.head_repository.id=42,b=>b.workflow_run.head_repository.private=true
 ]){const b=payload();mutate(b);assert.equal(parseReleaseDelivery(raw(b),'workflow_run',delivery,now).status,'ignored');}
 for(const mutate of [
  b=>b.workflow.path='malicious',b=>b.workflow_run.run_attempt=0,b=>b.workflow_run.run_attempt=1001,b=>b.workflow_run.id=Number.MAX_SAFE_INTEGER+1,
  b=>b.workflow_run.head_sha='a'.repeat(40)+'\n',b=>b.workflow_run.conclusion='arbitrary',
  b=>b.workflow_run.updated_at=iso(now-25*3600*1000),b=>b.workflow_run.updated_at=iso(now+600000),b=>b.workflow_run.created_at=iso(now+1000),
  b=>b.workflow_run.updated_at='2026-02-31T00:00:00Z'
 ]){const b=payload();mutate(b);assert.equal(parseReleaseDelivery(raw(b),'workflow_run',delivery,now).status,'invalid');}
 assert.equal(parseReleaseDelivery(raw(body),'ping',delivery,now).status,'ignored');
 assert.equal(parseReleaseDelivery(raw({repository:repo,zen:'placeholder',hook_id:1}),'ping',delivery,now).status,'ignored');
 assert.equal(parseReleaseDelivery(raw(body),'workflow_run',delivery+'\n',now).status,'invalid');
 assert.equal(parseReleaseDelivery(Buffer.from([0xff]),'workflow_run',delivery,now).status,'invalid');
});
test('actual HTTP webhook path fails closed when disabled; verifies raw signatures, rejects duplicate headers, bounded payloads and foreign events',async()=>{
 const secret=randomBytes(32).toString('base64url'),env={SLACK_PRIVATE_CHANNEL_ID:'CWEBHOOKFIXTURE',GITHUB_WEBHOOK_ENABLED:'false',GITHUB_WEBHOOK_SECRET:secret};
 const channel={ok:true,channel:{id:env.SLACK_PRIVATE_CHANNEL_ID,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
 const scope=verifiedWorkspaceNamespace(channel,env.SLACK_PRIVATE_CHANNEL_ID);
 const seen=[],agent={workspacePreferenceNamespace:scope,ready:true,readOnly:false,privateChannelVerified:true,githubReleaseStore:{record:async(s,r)=>{seen.push({s,r});return seen.length===1?'stored':'duplicate';}}};
 const app=express();registerGithubReleaseWebhook(app,agent,express.raw({type:'application/json',limit:'256kb',inflate:false}),env);
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const body=raw(payload()),delivery=randomUUID(),headers={'content-type':'application/json','x-hub-signature-256':signature(body,secret),'x-github-event':'workflow_run','x-github-delivery':delivery};
 const send=(data=body,h=headers,path='/webhooks/github-release')=>new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port:server.address().port,path,method:'POST',headers:h},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode,cache:res.headers['cache-control']}));});
  req.on('error',reject);req.end(data);
 });
 try{
  assert.equal((await send()).status,404);env.GITHUB_WEBHOOK_ENABLED='true';
  assert.equal((await send(body,{...headers,'x-hub-signature-256':'sha256='+'f'.repeat(64)})).status,401);
  assert.equal((await send(body,{...headers,'x-hub-signature-256':[headers['x-hub-signature-256'],headers['x-hub-signature-256']]})).status,400);
  assert.equal((await send(body,{...headers,'x-github-delivery':[delivery,delivery]})).status,400);
  assert.equal((await send(body,headers,'/webhooks/github-release?scope=bad')).status,400);
  assert.equal((await send(body,{...headers,'content-encoding':'gzip'})).status,400);
  assert.equal((await send(Buffer.alloc(262145),headers)).status,413);
  const foreign=payload();foreign.repository.id=123;const f=raw(foreign);
  assert.equal((await send(f,{...headers,'x-hub-signature-256':signature(f,secret)})).status,204);
  assert.equal(seen.length,0);
  assert.deepEqual(await send(),{status:202,cache:'no-store'});assert.equal(seen.length,1);assert.equal(seen[0].s,scope);
  assert.doesNotMatch(JSON.stringify(seen[0].r),/untrusted|signature|secret|sender/);
  assert.equal((await send()).status,200);
  agent.privateChannelVerified=false;assert.equal((await send()).status,404);assert.equal(seen.length,2);
 }finally{await new Promise(r=>server.close(r));}
});
test('owner dashboard shows only sanitized CI evidence, never viewer/public/demo',()=>{
 const githubRelease={status:'available',events:[{runId:123,attempt:1,sha:'b'.repeat(40),conclusion:'failure',updatedAt:new Date(now).toISOString(),receivedAt:new Date(now).toISOString()},{runId:'"><script>',attempt:1,sha:'x',conclusion:'<script>',updatedAt:'bad'}]};
 const owner=renderDashboard({sessionAuthenticated:true,githubRelease});
 assert.match(owner,/GitHub CI event history/);assert.match(owner,/\/actions\/runs\/123/);assert.match(owner,/failure/);assert.doesNotMatch(owner,/"><script>/);
 assert.doesNotMatch(renderViewerDashboard(5,{sessionAuthenticated:true}),/GitHub CI event history/);
 assert.doesNotMatch(renderDashboard({githubRelease}),/GitHub CI event history/);
 assert.doesNotMatch(renderDashboard({...demoDashboardView(),githubRelease,sessionAuthenticated:true}),/GitHub CI event history/);
});
test('actual owner dashboard transaction loads only scoped evidence; viewer, anonymous and failed evidence do not expose data',async()=>{
 const {SlackAIAgent}=await import('../index.js');
 const {SESSION_COOKIE}=await import('../src/services/dashboard-http-auth.js');
 const secret=randomBytes(32).toString('base64url'),owner=randomBytes(32).toString('base64url'),viewer=randomBytes(32).toString('base64url');
 const cfg={GITHUB_WEBHOOK_ENABLED:'true',GITHUB_WEBHOOK_SECRET:secret,SLACK_PRIVATE_CHANNEL_ID:'CFIXDASH',DASHBOARD_TOKEN:owner,DASHBOARD_VIEWER_TOKEN:viewer,DASHBOARD_ORIGIN:'https://fixture.example.invalid'};
 const prev=Object.fromEntries(Object.keys(cfg).map(k=>[k,process.env[k]]));Object.assign(process.env,cfg);
 const cookieOwner=randomBytes(32).toString('base64url'),cookieViewer=randomBytes(32).toString('base64url');
 const channel={ok:true,channel:{id:cfg.SLACK_PRIVATE_CHANNEL_ID,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
 const scope=verifiedWorkspaceNamespace(channel,cfg.SLACK_PRIVATE_CHANNEL_ID);
 const calls=[];let fail=false;
 const agent=Object.assign(Object.create(SlackAIAgent.prototype),{app:express(),ready:true,readOnly:false,privateChannelVerified:true,workspacePreferenceNamespace:scope,dashboardSessionStore:{resolve:async s=>s===cookieOwner?'owner':s===cookieViewer?'viewer':null},pool:{connect:async()=>({query:async(q)=>{
  const sql=typeof q==='string'?q:q.text;calls.push(sql);
  if(sql.includes('FROM public.github_release_events')){assert.deepEqual(q.values,[scope]);if(fail)throw Error('fixture internal failure');return {rows:[{run_id:'123',attempt:1,head_sha:'a'.repeat(40),conclusion:'success',updated_at:new Date(now),received_at:new Date(now)}]};}
  return {rows:sql.includes('COUNT(*)')?[{count:'5'}]:[]};
 },release(){}})}});
 agent.setupExpress();const server=agent.app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const get=token=>fetch('http://127.0.0.1:'+server.address().port+'/dashboard',{redirect:'manual',headers:{accept:'text/html',...(token?{cookie:SESSION_COOKIE+'='+token}:{})}});
 try{
  assert.equal((await get()).status,401);assert.equal(calls.length,0);
  const v=await get(cookieViewer);assert.equal(v.status,200);assert.doesNotMatch(await v.text(),/GitHub CI event history/);assert.equal(calls.some(x=>x.includes('github_release_events')),false);
  const o=await get(cookieOwner);assert.equal(o.status,200);assert.match(await o.text(),/\/actions\/runs\/123/);assert.equal(calls.some(x=>x.includes('github_release_events')),true);
  fail=true;const f=await get(cookieOwner);assert.equal(f.status,200);const html=await f.text();assert.match(html,/Evidence unavailable/);assert.doesNotMatch(html,/fixture internal failure|\/actions\/runs\/123/);
  assert.equal(calls.includes('ROLLBACK TO SAVEPOINT github_release_read'),true);
 }finally{await new Promise(r=>server.close(r));for(const [k,v] of Object.entries(prev))if(v===undefined)delete process.env[k];else process.env[k]=v;}
});
