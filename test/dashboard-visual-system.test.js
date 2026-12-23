import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import express from 'express';
import {dashboardHeaders,registerDashboardAssets,renderDashboard,renderViewerDashboard,demoDashboardView} from '../src/dashboard/render.js';
import {renderLoginPage,loginHeaders} from '../src/dashboard/login.js';
const css=readFileSync(new URL('../src/dashboard/assets/dashboard.css',import.meta.url),'utf8');
const font=readFileSync(new URL('../src/dashboard/assets/manrope-latin.woff2',import.meta.url));
test('pinned local Manrope WOFF2 and strict same-origin font policy',async()=>{
 assert.equal(font.subarray(0,4).toString(),'wOF2');
 assert.equal(createHash('sha256').update(font).digest('hex'),'8c2def024c1bf31aacf3624ae3c4d701269b4ec3dc765c04830839f0d36b2d9e');
 assert.match(css,/@font-face\{font-family:Manrope;src:url\("\.\/manrope-latin\.woff2"\)/);
 assert.doesNotMatch(css,/@import|url\(["']?https?:/);
 const app=express();registerDashboardAssets(app);
 app.get('/login',(_req,res)=>loginHeaders(res,{passkeyEnabled:true}).send(renderLoginPage({passkeyEnabled:true})));
 app.get('/dashboard',(_req,res)=>dashboardHeaders(res,true,true).send(renderDashboard({sessionAuthenticated:true,passkeyEnabled:true})));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{
  const base='http://127.0.0.1:'+server.address().port;
  const asset=await fetch(base+'/dashboard-assets/manrope-latin.woff2');
  assert.equal(asset.status,200);assert.match(asset.headers.get('content-type'),/font\/woff2/);
  assert.equal(asset.headers.get('x-content-type-options'),'nosniff');assert.deepEqual(Buffer.from(await asset.arrayBuffer()),font);
  for(const route of ['/login','/dashboard']){
   const res=await fetch(base+route);const policy=res.headers.get('content-security-policy');
   assert.match(policy,/font-src 'self'/);assert.doesNotMatch(policy,/unsafe-inline|unsafe-eval|font-src[^;]*https:|font-src[^;]*data:/);
  }
 }finally{await new Promise(r=>server.close(r));}
});
test('passkey form keeps existing identifiers, no viewer/demo controls, and aligned desktop/mobile grid',()=>{
 const owner=renderDashboard({sessionAuthenticated:true,passkeyEnabled:true});
 assert.match(owner,/label for="passkey-token"/);assert.match(owner,/id="passkey-token" type="password" autocomplete="current-password"/);
 assert.match(owner,/id="passkey-proof-help"/);
 assert.match(css,/#passkey-token\{grid-area:2\/1\/3\/2/);assert.match(css,/#passkey-enroll\{grid-area:2\/2\/3\/3/);assert.match(css,/#passkey-revoke\{grid-area:2\/3\/3\/4/);
 assert.match(css,/#passkey-proof-help\{grid-area:3\/1\/4\/-1/);assert.match(css,/#passkey-revoke\{grid-area:5\/1\/6\/2/);
 assert.doesNotMatch(renderViewerDashboard(5,{sessionAuthenticated:true}),/passkey-security|passkey-token/);
 assert.doesNotMatch(renderDashboard(demoDashboardView()),/passkey-security|passkey-token/);
});
