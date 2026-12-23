import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {renderDashboard,demoDashboardView} from '../src/dashboard/render.js';

const src=readFileSync(new URL('../src/dashboard/assets/dashboard.js',import.meta.url),'utf8');
function harness(response,{aggregateOnly=false,session=false}={}){
 const doc={activeElement:null,hidden:false},ids={},requests=[],destinations=[];
 class Element{
  constructor(id){this.id=id;this.dataset={};this.value='all';this.events={};this.hidden=false;this.disabled=false;this.open=false;this.textContent='';}
  addEventListener(n,f){this.events[n]=f;}fire(n,event={preventDefault(){}}){return this.events[n]?.(event);}
  focus(){doc.activeElement=this;}setAttribute(){}querySelectorAll(){return [];}insertBefore(){}
  showModal(){this.open=true;}close(){this.open=false;this.fire('close');}
 }
 for(const key of ['controls','member-rows','main','member-search','score-filter','status-filter','member-sort','reset-filter','empty-row','result-count','refresh-now','refresh-status','provider-check','check-results','check-dialog','check-cancel','check-confirm','check-summary','check-providers',...['database','groq','sheets','privateChannel','slack','email'].map(k=>'check-state-'+k)])ids[key]=new Element(key);
 ids.main.dataset={live:'true',threshold:'85',...(session?{session:'true',dashboardRole:'owner'}:{})};ids['member-search'].value='';
 if(aggregateOnly)for(const key of ['controls','member-rows','member-search','score-filter','status-filter','member-sort','reset-filter','empty-row','result-count'])delete ids[key];
 doc.getElementById=id=>ids[id];doc.querySelectorAll=()=>[];
 vm.runInNewContext(src,{document:doc,location:{origin:'https://fixture.invalid',replace:path=>destinations.push(path)},Intl,Array,Number,Boolean,String,Object,Error,AbortSignal,setInterval(){},fetch:async(path,opts)=>{requests.push({path,opts});return response();}});
 return {ids,requests,doc,destinations};
}
test('live renderer includes accessible dialog and status-only persisted evidence; demo has neither',()=>{
 const live=renderDashboard({...demoDashboardView(),demo:false,providerCheck:{finished_at:'2026-12-23T05:00:00Z',run_id:'SECRET_RUN',results:{email:'accepted',groq:'passed',slack:'<script>ATTACK</script>',providerId:'SECRET_PROVIDER'}}});
 assert.match(live,/<dialog[^>]*id="check-dialog"[^>]*aria-labelledby="check-dialog-title"[^>]*aria-describedby="check-dialog-description"/);
 assert.match(live,/id="provider-check" disabled aria-haspopup="dialog"/);
 assert.match(live,/Run a live integration check\?/);assert.match(live,/One labeled test email/);assert.match(live,/no|does not create or change member or CRM records/i);
 assert.match(live,/Latest completed integration check/);assert.match(live,/Stored status only/);assert.match(live,/Accepted · receipt unverified/);assert.match(live,/Not reported/);assert(!live.includes('SECRET_RUN'));assert(!live.includes('SECRET_PROVIDER'));assert(!live.includes('ATTACK'));
 const demo=renderDashboard(demoDashboardView());assert(!demo.includes('id="check-dialog"'));assert(!demo.includes('id="provider-evidence"'));assert(!src.includes('window.confirm'));
});
test('opening, cancellation and Escape never fetch; explicit confirmation sends once and restores focus',async()=>{
 let finish;const h=harness(()=>new Promise(r=>{finish=r;})),{ids,doc,requests}=h;
 ids['provider-check'].fire('click');assert.equal(ids['check-dialog'].open,true);assert.equal(doc.activeElement,ids['check-cancel']);assert.equal(requests.length,0);
 ids['check-cancel'].fire('click');assert.equal(ids['check-dialog'].open,false);assert.equal(doc.activeElement,ids['provider-check']);assert.equal(requests.length,0);
 ids['provider-check'].fire('click');let prevented=false;ids['check-dialog'].fire('cancel',{preventDefault(){prevented=true;}});assert(prevented);assert.equal(ids['check-dialog'].open,false);assert.equal(requests.length,0);
 ids['provider-check'].fire('click');const pending=ids['check-confirm'].fire('click');ids['check-confirm'].fire('click');ids['provider-check'].fire('click');assert.equal(requests.length,1);assert.equal(requests[0].path,'/ops/self-test');assert.equal(requests[0].opts.method,'POST');assert.equal(requests[0].opts.headers['X-Agent-Check'],'run');assert.equal(requests[0].opts.credentials,'same-origin');
 assert.equal(ids['provider-check'].disabled,true);assert.equal(ids['check-results'].dataset.state,'running');assert.equal(doc.activeElement,ids['check-summary']);
 finish({ok:true,status:200,json:async()=>({checks:{database:'passed',groq:'passed',sheets:'passed',privateChannel:'verified',slack:'passed',email:'accepted'}})});await pending;
 assert.equal(ids['check-results'].dataset.state,'success');assert.equal(ids['check-state-email'].textContent,'Accepted · receipt unverified');assert.equal(ids['check-providers'].hidden,false);assert.equal(ids['provider-check'].disabled,false);assert.equal(doc.activeElement,ids['provider-check']);
});
test('cooldown, durable denied claim, auth failure, uncertain delivery, malformed and failed result have distinct friendly states',async()=>{
 const complete={database:'passed',groq:'passed',sheets:'passed',privateChannel:'verified',slack:'passed',email:'accepted'};
 const skipped={database:'passed',groq:'not_attempted',sheets:'not_attempted',slack:'not_attempted',email:'not_attempted',privateChannel:'not_verified'};
 const cases=[
  [async()=>({status:429,ok:false}),/Cooldown active/,'caution'],
  [async()=>({status:401,ok:false}),/Permission denied/,'danger'],
  [async()=>({status:503,ok:false}),/not ready/,'caution'],
  [async()=>({status:200,ok:true,json:async()=>({checks:skipped})}),/durable claim/,'caution'],
  [async()=>({status:200,ok:true,json:async()=>({checks:{...skipped,skipReason:'cooldown'}})}),/at least five minutes/,'caution'],
  [async()=>({status:200,ok:true,json:async()=>({checks:{...skipped,skipReason:'daily_budget'}})}),/rolling 24-hour window clears/,'caution'],
  [async()=>({status:200,ok:true,json:async()=>({checks:{...skipped,database:'failed',skipReason:'claim_unavailable'}})}),/could not acquire a database claim/,'caution'],

  [async()=>({status:200,ok:true,json:async()=>({checks:{...skipped,database:'failed'}})}),/could not acquire/,'caution'],
  [async()=>({status:200,ok:true,json:async()=>({checks:{...complete,slack:'uncertain'}})}),/uncertain or unreported/,'caution'],
  [async()=>({status:200,ok:true,json:async()=>({checks:{...complete,groq:'failed'}})}),/integrations failed/,'danger'],
  [async()=>({status:200,ok:true,json:async()=>({checks:{...complete,email:'not_configured'}})}),/unconfigured or unverified/,'caution'],
  [async()=>({status:200,ok:true,json:async()=>({checks:{...complete,email:'<img src=x onerror=alert(1)>'}})}),/uncertain or unreported/,'caution'],
  [async()=>({status:500,ok:false}),/may have started/,'caution'],
  [async()=>{throw Error('timeout');},/may have started/,'caution'],
 ];
 for(const [response,pattern,state] of cases){const {ids,requests}=harness(response);ids['provider-check'].fire('click');await ids['check-confirm'].fire('click');assert.equal(requests.length,1);assert.match(ids['check-summary'].textContent,pattern);assert.equal(ids['check-results'].dataset.state,state);assert(!ids['check-state-email'].textContent.includes('<img'));assert.equal(ids['provider-check'].disabled,false);}
});

test('aggregate-only live dashboard still enables owner checks without member DOM',async()=>{
 const checks={database:'passed',groq:'passed',sheets:'passed',privateChannel:'verified',slack:'passed',email:'accepted'};
 const {ids,requests}=harness(async()=>({ok:true,status:200,json:async()=>({checks})}),{aggregateOnly:true});
 assert.equal(ids['provider-check'].disabled,false);
 assert.equal(typeof ids['refresh-now'].events.click,'function');
 ids['provider-check'].fire('click');await ids['check-confirm'].fire('click');
 assert.equal(requests.length,1);assert.equal(ids['check-results'].dataset.state,'success');
});

test('cookie owner operations hide retained owner view and never retry on forbidden or unavailable session',async()=>{
 for(const status of [403,503]){
  const {ids,requests,destinations}=harness(async()=>({status,ok:false}),{aggregateOnly:true,session:true});
  ids['provider-check'].fire('click');await ids['check-confirm'].fire('click');
  assert.equal(requests.length,1);assert.equal(ids.main.hidden,true);assert.equal(ids['provider-check'].disabled,true);
  assert.deepEqual(destinations,['/dashboard']);
 }
});
