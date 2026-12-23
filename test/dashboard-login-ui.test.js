import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import express from 'express';
import {loginHeaders,renderLoginPage} from '../src/dashboard/login.js';
import {dashboardHeaders,renderDashboard,renderViewerDashboard,demoDashboardView,registerDashboardAssets} from '../src/dashboard/render.js';

test('login renderer has accessible native password-manager form and no executable or reflected content',()=>{
  const payload='<svg onload=alert(1)>';
  const html=renderLoginPage({error:payload,username:payload,password:payload});
  assert.match(html,/<form[^>]*action="\/login"[^>]*method="post"/);
  assert.match(html,/<a href="\/dashboard">Open dashboard<\/a>/);
  assert.match(html,/<label for="login-username">Username<\/label>/);
  assert.match(html,/<input[^>]*id="login-username"[^>]*name="username"[^>]*autocomplete="username"/);
  assert.match(html,/<label for="login-password">Dashboard credential<\/label>/);
  assert.match(html,/<input[^>]*id="login-password"[^>]*name="password"[^>]*type="password"[^>]*autocomplete="current-password"/);
  assert.doesNotMatch(html,/<input[^>]*type="password"[^>]*value=/);
  assert.doesNotMatch(html,/<script|<svg|onload|alert\(1\)|https?:\/\/|style=/);
  assert.doesNotMatch(html,/login-feedback/);
  assert.doesNotMatch(renderLoginPage({error:'__proto__'}),/login-feedback/);
  for(const error of ['invalid','limited','unavailable','expired'])assert.match(renderLoginPage({error}),/id="login-feedback" role="alert"/);
});
test('actual local login response has no-store, restrictive CSP, and only same-origin stylesheet',async()=>{
  const app=express();registerDashboardAssets(app);
  app.get('/login',(req,res)=>loginHeaders(res).send(renderLoginPage({error:req.query.error})));
  const server=app.listen(0,'127.0.0.1');
  try{
    await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject);});
    const base='http://127.0.0.1:'+server.address().port;
    const response=await fetch(base+'/login?error='+encodeURIComponent('<img src=x onerror=alert(1)>'));
    const headers=response.headers,csp=headers.get('content-security-policy');
    assert.equal(response.status,200);assert.equal(headers.get('cache-control'),'no-store');assert.equal(headers.get('x-frame-options'),'DENY');
    assert.equal(headers.get('x-content-type-options'),'nosniff');assert.equal(headers.get('referrer-policy'),'same-origin');
    for(const directive of ["default-src 'none'","script-src 'none'","style-src 'self'","form-action 'self'","frame-ancestors 'none'","base-uri 'none'"])assert(csp.includes(directive));
    assert.doesNotMatch(csp,/unsafe-inline|unsafe-eval|\*/);
    const body=await response.text();assert.doesNotMatch(body,/<img|onerror|alert\(1\)/);
    const css=await fetch(base+'/dashboard-assets/dashboard.css');assert.equal(css.status,200);assert.match(css.headers.get('content-type'),/text\/css/);
    assert.match(await css.text(),/\.login-layout\{/);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
test('sign-out is POST-only and appears only for session-authenticated owner or viewer; demo remains synthetic',()=>{
 const owner=renderDashboard({demo:false,sessionAuthenticated:true}),viewer=renderViewerDashboard(5,{sessionAuthenticated:true});
 for(const html of [owner,viewer])assert.match(html,/<form class="session-logout" action="\/logout" method="post"><button type="submit">Sign out/);
 assert.match(owner,/data-session="true" data-dashboard-role="owner"/);
 assert.match(viewer,/data-session="true" data-dashboard-role="viewer"/);
 assert.doesNotMatch(viewer,/<script|provider-check|Run integration check/);
 for(const html of [renderDashboard({demo:false}),renderViewerDashboard(5),renderDashboard({...demoDashboardView(),sessionAuthenticated:true})])assert.doesNotMatch(html,/class="session-logout"|data-session="true"/);
 for(const [live,session,expected] of [[true,true,"form-action 'self'"],[false,true,"form-action 'self'"],[true,false,"form-action 'none'"],[false,false,"form-action 'none'"]]){
  const map={};dashboardHeaders({set(name,val){map[name]=val;}},live,session);assert.match(map['Content-Security-Policy'],new RegExp(expected));assert.equal(map['Cache-Control'],'no-store');assert.equal(map['Referrer-Policy'],session?'same-origin':'no-referrer');
 }
});

const source=readFileSync(new URL('../src/dashboard/assets/dashboard.js',import.meta.url),'utf8');
function fixture(response,fragment,{session=true,role='owner'}={}){
  class Element {
    constructor(id){this.id=id;this.nodeType=1;this.namespaceURI='http://www.w3.org/1999/xhtml';this.tagName='DIV';this.attributes=[];this.dataset={};this.events={};this.hidden=false;this.disabled=false;this.textContent='';}
    addEventListener(n,f){this.events[n]=f;}fire(n){return this.events[n]?.();}querySelectorAll(){return [];}replaceWith(){replacements++;}focus(){}
  }
  let replacements=0,parsed=0;const destinations=[],requests=[];
  const ids=Object.fromEntries(['main','refresh-now','refresh-status','provider-check','check-results'].map(id=>[id,new Element(id)]));
  ids.main.dataset={...(session?{session:'true',dashboardRole:'owner'}:{}),live:'true'};
  const current=new Element('current'),fresh=new Element('fresh'),center=new Element('security-center');
  if(fragment==='event'){fresh.attributes=[{name:'onclick',value:'alert(1)',namespaceURI:null}];}
  if(fragment==='script'){const script=new Element('rogue');script.tagName='SCRIPT';fresh.querySelectorAll=()=>[script];}
  if(fragment==='svg'){fresh.namespaceURI='http://www.w3.org/2000/svg';}
  if(fragment==='center-event'){center.attributes=[{name:'onmouseenter',value:'alert(1)',namespaceURI:null}];}
  const next={getElementById:id=>id==='main'?{dataset:{live:role==='viewer'?'false':'true',...(session?{session:'true',dashboardRole:role}:{})}}:null,querySelector:sel=>sel==='#security-center'?center:fresh,querySelectorAll:()=>[]};
  const listeners={};const document={hidden:false,addEventListener:(name,fn)=>{listeners[name]=fn;},getElementById:id=>ids[id],querySelectorAll:()=>[],querySelector:()=>current,importNode:node=>node};
  const location={origin:'https://fixture.invalid',replace:path=>destinations.push(path)};
  class DOMParser{parseFromString(){parsed++;return next;}}
  vm.runInNewContext(source,{document,location,DOMParser,Intl,Array,Number,Boolean,String,Object,AbortSignal,setInterval(){},fetch:async(path,options)=>{requests.push({path,options});return response;}});
  return {ids,destinations,requests,document,listeners,get replacements(){return replacements;},get parsed(){return parsed;}};
}
const response=(overrides={})=>({ok:true,status:200,url:'https://fixture.invalid/dashboard',redirected:false,headers:{get:()=> 'text/html; charset=utf-8'},text:async()=>'<main></main>',...overrides});
test('authenticated refresh refuses off-origin redirects, non-HTML and incorrect response URLs; accepted data stays same-origin',async()=>{
 for(const r of [response({redirected:true,url:'https://evil.invalid/'}),response({url:'https://fixture.invalid/login'}),response({headers:{get:()=> 'application/json'}})]){
  const f=fixture(r);await f.ids['refresh-now'].fire('click');assert.equal(f.parsed,0);assert.equal(f.replacements,0);assert.deepEqual(f.destinations,['/dashboard']);assert.equal(f.ids.main.hidden,true);
 }
 const f=fixture(response());await f.ids['refresh-now'].fire('click');assert.equal(f.parsed,1);assert.equal(f.replacements,6);assert.equal(f.requests[0].options.redirect,'manual');assert.equal(f.requests[0].options.credentials,'same-origin');
});
test('cookie session expiry hides private view and navigates only to fixed local sign-in; never parses a redirect',async()=>{
 for(const r of [response({status:401,ok:false}),response({status:0,type:'opaqueredirect',ok:false}),response({status:302,ok:false,url:'https://evil.invalid/'})]){
  const f=fixture(r);await f.ids['refresh-now'].fire('click');
  assert.deepEqual(f.destinations,['/login']);assert.equal(f.ids.main.hidden,true);assert.equal(f.ids['provider-check'].disabled,true);assert.equal(f.parsed,0);assert.equal(f.replacements,0);
 }
});
test('refresh rejects an event attribute, nested script or foreign namespace before replacing any fragment',async()=>{
 for(const fragment of ['event','script','svg','center-event']){
  const f=fixture(response(),fragment);await f.ids['refresh-now'].fire('click');assert.equal(f.parsed,1);assert.equal(f.replacements,0);assert.equal(f.ids.main.hidden,true);assert.deepEqual(f.destinations,['/dashboard']);
 }
});

test('viewer role downgrade, forbidden/unavailable session or unverified markup removes retained owner view',async()=>{
 const viewer=fixture(response(),null,{role:'viewer'});await viewer.ids['refresh-now'].fire('click');
 assert.equal(viewer.parsed,1);assert.equal(viewer.replacements,0);assert.equal(viewer.ids.main.hidden,true);
 assert.deepEqual(viewer.destinations,['/dashboard']);assert.equal(viewer.ids['provider-check'].disabled,true);
 for(const status of [403,503]){
  const f=fixture(response({ok:false,status}));await f.ids['refresh-now'].fire('click');
  assert.equal(f.parsed,0);assert.equal(f.replacements,0);assert.equal(f.ids.main.hidden,true);
  assert.deepEqual(f.destinations,['/dashboard']);
 }
 const old=fixture(response({ok:false,status:503}),null,{session:false});
 await old.ids['refresh-now'].fire('click');assert.equal(old.ids.main.hidden,false);assert.deepEqual(old.destinations,[]);
 assert.match(old.ids['refresh-status'].textContent,/Refresh unsuccessful/);
});
test('background owner tab hides private view before foreground role revalidation',async()=>{
 const f=fixture(response(),null,{role:'viewer'});
 f.document.hidden=true;f.listeners.visibilitychange();assert.equal(f.ids.main.hidden,true);assert.equal(f.requests.length,0);
 f.document.hidden=false;f.listeners.visibilitychange();
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(f.destinations,['/dashboard']);assert.equal(f.replacements,0);assert.equal(f.ids.main.hidden,true);
});
