import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {renderDashboard,renderViewerDashboard,demoDashboardView} from '../src/dashboard/render.js';
import {normalizeHistory,renderIntegrationHistory} from '../src/dashboard/integration-history.js';

const now=Date.now(),stamp=ms=>new Date(now-ms).toISOString();
const passed={database:'passed',groq:'passed',sheets:'passed',privateChannel:'verified',slack:'passed',email:'accepted'};
const claims=[
 {started_at:stamp(60000),finished_at:null,results:{email:'accepted'}},
 {started_at:stamp(180000),finished_at:stamp(120000),results:{...passed,email:'uncertain',rawError:'PRIVATE_MARKER'}},
 {started_at:stamp(360000),finished_at:stamp(300000),results:passed}
];
test('owner console shows bounded actual counts and chronological accessible claim selection only for owner',()=>{
 const html=renderDashboard({totalCount:12,providerHistory:claims,lastUpdated:'Fixture',ready:true,sessionAuthenticated:true});
 assert.match(html,/<body class="owner-console">/);assert.match(html,/Operations console/);
 assert.match(html,/Diagnostic claims<\/span><\/div><strong class="metric-value">3<\/strong>/);
 assert.match(html,/Pending \/ review<\/span><\/div><strong class="metric-value">2<\/strong>/);
 assert.ok(html.indexOf('aria-label="Overview metrics"')<html.indexOf('id="audit-history"'));
 assert.match(html,/data-history-filter="all" aria-pressed="true" disabled/);
 assert.match(html,/data-history-filter="pending" aria-pressed="false" disabled><span>Pending<\/span><strong>1/);
 assert.equal((html.match(/class="timeline-claim"/g)||[]).length,3);
 assert.match(html,/aria-label="Claim 1: Claimed · pending,/);
 assert.match(html,/data-history-index="1" data-history-state="review"/);
 assert.match(html,/data-history-index="2" data-history-state="completed"/);
 assert.doesNotMatch(html,/PRIVATE_MARKER|<script[^>]*>[^<]+<\/script>|style="/);
 assert.doesNotMatch(renderViewerDashboard(12,{sessionAuthenticated:true}),/timeline-claim|Diagnostic claims|history-selection|dashboard\.js/);
 assert.doesNotMatch(renderDashboard(demoDashboardView()),/timeline-claim|history-selection|Diagnostic claims|security-center/);
});
test('empty and unavailable evidence are distinct and no fabricated timeline markers are rendered',()=>{
 const empty=renderDashboard({totalCount:0,providerHistory:[],ready:true});
 assert.match(empty,/Diagnostic claims<\/span><\/div><strong class="metric-value">0/);
 assert.match(empty,/No integration-check claims recorded/);
 const unknown=renderDashboard({totalCount:0,providerHistory:null,readOnly:true});
 assert.match(unknown,/Diagnostic claims<\/span><\/div><strong class="metric-value">Unavailable/);
 assert.match(unknown,/History unavailable in this rollout/);
 assert.doesNotMatch(empty+unknown,/class="timeline-claim"/);
 const bounded=renderIntegrationHistory(normalizeHistory(Array.from({length:25},()=>claims[2]),now),{available:true});
 assert.equal((bounded.match(/class="timeline-claim"/g)||[]).length,20);
});
test('actual dashboard script binds filter and timeline buttons, selects status text, resets selection on safe refresh and retains filter',async()=>{
 class Element{
  constructor(id,tagName='DIV'){Object.assign(this,{id,tagName,nodeType:1,namespaceURI:'http://www.w3.org/1999/xhtml',attributes:[],dataset:{},events:{},hidden:false,disabled:false,textContent:'',value:'all'});}
  addEventListener(name,handler){this.events[name]=handler;}fire(name){return this.events[name]?.();}
  setAttribute(key,value){this[key]=value;}focus(){document.activeElement=this;}querySelectorAll(){return [];}querySelector(){return null;}
 }
 function fixture(states){
  const history=new Element('audit-history-data');history.dataset={timeline:'true',historyAvailable:'true'};
  const rows=states.map((state,i)=>Object.assign(new Element('row'+i,'TR'),{dataset:{historyState:state,historyIndex:String(i)},cells:['Fixture time','Recorded state','1m','Passed','Passed','Unknown','Verified','Accepted','Receipt unverified'].map(textContent=>({textContent}))}));
  const markers=states.map((state,i)=>Object.assign(new Element('marker'+i,'BUTTON'),{dataset:{historyState:state,historyIndex:String(i)}}));
  const stats=['all','pending','completed','review'].map(state=>Object.assign(new Element(state,'BUTTON'),{dataset:{historyFilter:state}}));
  const detail=new Element('history-selection','P'),empty=new Element('history-no-match','TR');
  history.querySelectorAll=sel=>sel==='.audit-history-row'?rows:sel==='.timeline-claim'?markers:sel==='.history-stat'?stats:sel==='*'?[...rows,...markers,...stats,detail,empty]:[];
  history.querySelector=sel=>sel==='#history-no-match'?empty:sel==='#history-selection'?detail:null;
  history.contains=node=>markers.includes(node)||stats.includes(node);
  return {history,rows,markers,stats,detail,empty};
 }
 const first=fixture(['pending','review','completed']),next=fixture(['review','completed','pending']);
 const ids={main:new Element('main'), 'refresh-now':new Element('refresh-now','BUTTON'),'refresh-status':new Element('refresh-status'), 'provider-check':new Element('provider-check','BUTTON'),'check-results':new Element('check-results'), 'history-filter':new Element('history-filter','SELECT'),'history-count':new Element('history-count'),'audit-history-data':first.history};
 ids.main.dataset={live:'true',threshold:'85'};
 const selectors=['.metrics','#updated-at','#ops-evidence','#provider-evidence','#audit-history-data','#security-center'];
 const current=Object.fromEntries(selectors.map(sel=>[sel,sel==='#audit-history-data'?first.history:new Element(sel)]));
 for(const sel of selectors)current[sel].replaceWith=node=>{current[sel]=node;if(sel==='#audit-history-data')ids['audit-history-data']=node;};
 const document={hidden:false,activeElement:null,getElementById:id=>ids[id]??null,querySelectorAll:()=>[],querySelector:sel=>current[sel],importNode:node=>node};
 const parsed={getElementById:id=>id==='main'?ids.main:null,querySelector:sel=>sel==='#audit-history-data'?next.history:new Element(sel),querySelectorAll:()=>[]};
 let fetches=0;
 vm.runInNewContext(readFileSync(new URL('../src/dashboard/assets/dashboard.js',import.meta.url),'utf8'),{document,DOMParser:class{parseFromString(){return parsed;}},Intl,Array,Number,Boolean,String,Object,AbortSignal,location:{origin:'https://fixture.invalid'},setInterval(){},fetch:async(path,options)=>{fetches++;assert.equal(path,'/dashboard');assert.equal(options.redirect,'manual');assert.equal(options.cache,'no-store');return {ok:true,status:200,url:'https://fixture.invalid/dashboard',redirected:false,headers:{get:()=> 'text/html; charset=utf-8'},text:async()=>''};}});
 assert.equal(first.markers[0].disabled,false);
 first.stats[3].fire('click');assert.equal(ids['history-filter'].value,'review');
 assert.deepEqual(first.rows.map(r=>r.hidden),[true,false,true]);assert.equal(ids['history-count'].textContent,'1 of 3 shown');
 first.markers[1].fire('click');assert.equal(first.markers[1]['aria-pressed'],'true');assert.equal(first.rows[1].dataset.selected,'true');
 assert.match(first.detail.textContent,/Selected claim · Fixture time/);assert.match(first.detail.textContent,/Email: Receipt unverified/);
 assert.equal(fetches,0);
 first.markers[1].focus();await ids['refresh-now'].fire('click');
 assert.equal(fetches,1);assert.equal(ids['history-filter'].value,'review');assert.deepEqual(next.rows.map(r=>r.hidden),[false,true,true]);
 assert.equal(next.markers[0]['aria-pressed'],'false');assert.match(next.detail.textContent,/Select a visible claim/);assert.equal(document.activeElement,ids['history-filter']);
 next.markers[0].fire('click');assert.equal(next.markers[0]['aria-pressed'],'true');
 next.stats[0].fire('click');assert.equal(ids['history-count'].textContent,'3 of 3 shown');assert.equal(fetches,1);
});
