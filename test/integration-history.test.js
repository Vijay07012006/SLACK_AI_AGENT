import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {readIntegrationHistory,INTEGRATION_HISTORY_SQL,normalizeHistory,latestCompleted,renderIntegrationHistory,providerState} from '../src/dashboard/integration-history.js';
import {renderDashboard,demoDashboardView} from '../src/dashboard/render.js';

const now=Date.parse('2026-12-23T05:30:00Z');
const successful={database:'passed',groq:'passed',sheets:'passed',privateChannel:'verified',slack:'passed',email:'accepted'};
const completed={started_at:'2026-12-23T05:20:00Z',finished_at:'2026-12-23T05:21:02Z',results:successful};
const pending={started_at:'2026-12-23T05:24:00Z',finished_at:null,results:{email:'accepted'}};
const questionable={started_at:'2026-12-23T05:22:00Z',finished_at:'2026-12-23T05:23:00Z',results:{...successful,slack:'uncertain',email:'failed'}};
test('single bounded query selects status-only projection, not run IDs or raw results',async()=>{
 let calls=0;const result=await readIntegrationHistory({query:async sql=>{calls++;assert.equal(sql,INTEGRATION_HISTORY_SQL);assert.match(sql,/WHERE run_id LIKE 'integration-check-%' ORDER BY started_at DESC, run_id DESC LIMIT 20$/);assert.match(sql,/^SELECT started_at,finished_at,jsonb_build_object\(/);assert(!sql.includes('SELECT run_id'));assert(!sql.includes('SELECT *'));assert(!sql.includes('slackError'));assert(!sql.includes('providerId'));assert.match(sql,/CASE WHEN results->>'email' IN \('accepted','failed','uncertain','not_configured','not_attempted'\)/);return {rows:Array.from({length:25},()=>completed)};}});
 assert.equal(calls,1);assert.equal(result.length,20);
});
test('normalize fixed provider outcomes, durations, pending and review states; no inferred delivery',()=>{
 const results=normalizeHistory([pending,questionable,completed],now);assert.deepEqual(results.map(r=>r.stage),['pending','review','completed']);assert.deepEqual(results.map(r=>r.duration),['6m 0s','1m 0s','1m 2s']);
 assert.equal(results[0].results.email,'unknown');assert.equal(results[1].results.slack,'uncertain');assert.equal(latestCompleted(results).finished.toISOString(),'2026-12-23T05:23:00.000Z');
 assert.equal(providerState('database','accepted'),'unknown');assert.equal(providerState('email','passed'),'unknown');
 const html=renderIntegrationHistory(results,{available:true});assert.match(html,/Claimed · pending/);assert.match(html,/Needs review/);assert.match(html,/Completed · receipts unchecked/);assert.match(html,/Accepted · receipt unverified/);assert.match(html,/Manual reconciliation only/);assert.match(html,/Do not retry an uncertain send automatically/);assert(!html.includes('Delivered'));
});
test('invalid states, malformed timestamps, raw identifiers and untrusted strings never leak to UI',()=>{
 const hostile={...completed,run_id:'SECRET_RUN',results:{...successful,groq:'<script>ATTACK</script>',database:'accepted',privateChannel:'passed',email:'<img src=x>',slackError:'PRIVATE_ERROR',providerId:'PRIVATE_ID',address:'SECRET_EMAIL'}};
 const malformed={...completed,started_at:'2026-02-31T09:00:00Z',finished_at:'2026-02-31T09:01:00Z'};
 const reversed={...completed,finished_at:'2026-12-23T05:19:00Z'};
 const future={...pending,started_at:'2026-12-23T05:40:00Z'};
 const r=normalizeHistory([hostile,malformed,reversed,future],now);assert.deepEqual(r.map(x=>x.stage),['review','review','review','review']);assert.equal(r[0].results.groq,'unknown');assert.equal(r[0].results.database,'unknown');assert.equal(r[1].started,null);assert.equal(r[1].duration,'Unavailable');assert.equal(r[2].finished,null);assert.equal(r[3].duration,'Unavailable');
 const html=renderIntegrationHistory(r,{available:true});for(const forbidden of ['SECRET_RUN','ATTACK','PRIVATE_ERROR','PRIVATE_ID','SECRET_EMAIL','<img','<script>'])assert(!html.includes(forbidden));assert.match(html,/Time unavailable/);assert.match(html,/Not reported/);
 assert.equal(normalizeHistory(Array.from({length:25},()=>completed),now).length,20);
});
test('private renderer exposes honest limit, history unavailable in legacy, and no demo history',()=>{
 const live=renderDashboard({...demoDashboardView(),demo:false,providerHistory:[completed,pending]});assert.match(live,/Owner integration-check history/);assert.match(live,/Latest 20 claims/);assert.match(live,/among 20 latest claims/);assert.match(live,/id="history-filter" disabled/);assert.match(live,/2 of 2 shown/);
 const legacy=renderDashboard({...demoDashboardView(),demo:false,providerHistory:null,readOnly:true});assert.match(legacy,/History unavailable in this rollout mode/);assert.match(legacy,/Read-only\/legacy rollout does not query the audit table/);
 const empty=renderDashboard({...demoDashboardView(),demo:false,providerHistory:[]});assert.match(empty,/No integration-check claims recorded/);
 const demo=renderDashboard(demoDashboardView());assert(!demo.includes('id="audit-history"'));
});
test('actual dashboard browser script filters audit rows and preserves selection on refresh, one dashboard fetch only',async()=>{
 const src=readFileSync(new URL('../src/dashboard/assets/dashboard.js',import.meta.url),'utf8');
 class Element{constructor(id,state){this.id=id;this.nodeType=1;this.namespaceURI='http://www.w3.org/1999/xhtml';this.tagName='DIV';this.attributes=[];this.dataset=state?{historyState:state}:{};this.events={};this.hidden=false;this.value='all';this.textContent='';this.disabled=true;}addEventListener(n,f){this.events[n]=f;}fire(n){return this.events[n]?.();}focus(){}setAttribute(){}querySelectorAll(){return [];}insertBefore(){}}
 const ids={};for(const key of ['controls','member-rows','main','member-search','score-filter','status-filter','member-sort','reset-filter','empty-row','result-count','refresh-now','refresh-status','provider-check','check-results','history-filter','history-count'])ids[key]=new Element(key);
 ids.main.dataset={threshold:'85',live:'true'};ids['member-search'].value='';
 const old=[new Element('a','completed'),new Element('b','pending'),new Element('c','review')],next=[new Element('d','pending'),new Element('e','review')];
 const selectors=['.metrics','.trend','#updated-at','#ops-evidence','#provider-evidence','#audit-history-data','#security-center'];
 function history(rows){const element=new Element('audit-history-data');element.dataset.historyAvailable='true';element.querySelectorAll=()=>rows;const empty=new Element('history-no-match');empty.hidden=true;element.querySelector=()=>empty;return element;}
 ids['audit-history-data']=history(old);const current={};for(const sel of selectors){current[sel]=sel==='#audit-history-data'?ids['audit-history-data']:new Element(sel);current[sel].replaceWith=next=>{current[sel]=next;if(sel==='#audit-history-data')ids['audit-history-data']=next;};}
 const parserResult={getElementById(id){if(id==='main')return {dataset:{live:'true'}};if(id==='member-rows')return {querySelector(){return new Element('empty-row');},querySelectorAll(){return [];}};},querySelector(sel){return sel==='#audit-history-data'?history(next):new Element(sel);},querySelectorAll(){return [];}};
 class DOMParser{parseFromString(){return parserResult;}}
 const document={hidden:false,getElementById:id=>ids[id],querySelectorAll:()=>[],querySelector:sel=>current[sel],importNode:node=>node};
 let fetches=0;vm.runInNewContext(src,{document,DOMParser,Intl,Array,Number,Boolean,String,Object,AbortSignal,location:{origin:'https://fixture.invalid'},setInterval(){},fetch:async(path,options)=>{fetches++;assert.equal(path,'/dashboard');assert.equal(options.credentials,'same-origin');assert.equal(options.cache,'no-store');return {ok:true,status:200,redirected:false,url:'https://fixture.invalid/dashboard',headers:{get:()=> 'text/html; charset=utf-8'},text:async()=>''};}});
 const filter=ids['history-filter'];assert.equal(filter.disabled,false);filter.value='review';filter.fire('change');assert.deepEqual(old.map(r=>r.hidden),[true,true,false]);assert.equal(ids['history-count'].textContent,'1 of 3 shown');assert.equal(fetches,0);
 filter.value='completed';filter.fire('change');await ids['refresh-now'].fire('click');assert.equal(fetches,1);assert.equal(filter.value,'completed');assert.deepEqual(next.map(r=>r.hidden),[true,true]);assert.equal(ids['history-count'].textContent,'0 of 2 shown');
});
