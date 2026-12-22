import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {createDemoApp} from '../index.js';
import {renderDashboard,demoDashboardView} from '../src/dashboard/render.js';

test('actual standalone demo is synthetic, read-only, CSP-protected and serves assets',async()=>{
 const app=createDemoApp();const server=app.listen(0,'127.0.0.1');
 try{await new Promise((r,j)=>{server.once('listening',r);server.once('error',j)});const base='http://127.0.0.1:'+server.address().port;
 const res=await fetch(base+'/demo');assert.equal(res.status,200);assert.equal(res.headers.get('cache-control'),'no-store');const policy=res.headers.get('content-security-policy');assert.match(policy,/script-src 'self'/);assert.match(policy,/connect-src 'none'/);assert(!policy.includes('unsafe-inline'));const html=await res.text();assert(html.includes('DEMO · fictional records'));assert(html.includes('All people, roles, dates and scores below are synthetic examples'));assert(html.includes('data-score="92"'));assert(html.includes('CRM uncertain'));assert.equal((html.match(/class="member-row"/g)||[]).length,10);assert(html.includes('/dashboard-assets/dashboard.js'));assert(!html.includes('<script>'));assert(!html.includes('<form'));const css=await fetch(base+'/dashboard-assets/dashboard.css');assert.equal(css.status,200);assert.match(css.headers.get('content-type'),/text\/css/);const js=await fetch(base+'/dashboard-assets/dashboard.js');assert.equal(js.status,200);assert.match(js.headers.get('content-type'),/javascript/);assert.equal((await fetch(base+'/demo',{method:'POST'})).status,404);assert.equal((await fetch(base+'/dashboard')).status,404);
 }finally{await new Promise(r=>server.close(r));}
});
test('private renderer escapes input and does not expose personal email/invalid raw state',()=>{
 const html=renderDashboard({demo:false,autoEnabled:false,totalCount:1,avgScore:1,highFitCount:0,todayCount:1,threshold:85,recent:[{member_name:'<img src=x onerror=alert(1)>',member_title:'<script>alert(1)</script>',fit_score:1,analyzed_at:'2026-12-22T00:00:00Z',member_email:'secret@example.invalid',review_state:'<img>',crm_sync_state:'<script>'}]});
 assert(html.includes('PRIVATE · authenticated'));assert(html.includes('Manual review mode'));assert(html.includes('&lt;img src=x onerror=alert(1)&gt;'));assert(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));assert(!html.includes('secret@example.invalid'));assert(!html.includes('<img'));assert(!html.includes('<script>'));assert(html.includes('CRM not synced'));assert(html.includes('Awaiting review'));
 const v=demoDashboardView();assert.equal(v.distValues.reduce((a,b)=>a+b),v.totalCount);assert.equal(v.avgScore,Math.round(v.recent.reduce((a,b)=>a+b.fit_score,0)/v.totalCount));
});
test('interactive DOM script handles filters, query, empty states, sort, keyboard reset and chart toggles',()=>{
 class Element{constructor({value='',dataset={},textContent='',hidden=false}={}){Object.assign(this,{value,dataset,textContent,hidden,disabled:true});this.events={};this.attrs={};}addEventListener(name,fn){this.events[name]=fn;}fire(name){this.events[name]?.();}setAttribute(name,val){this.attrs[name]=val;}focus(){this.focused=true;}}
 const rows=[['Beta','Backend',91,'review','sent',30],['Alpha','Designer',47,'review','pending',20],['Charlie','Developer',75,'ignored','not-synced',10]].map(([name,role,score,review,crm,date])=>Object.assign(new Element({dataset:{score:String(score),date:String(date),review,crm}}),{name,role,querySelector(sel){return {textContent:sel==='.member-name'?name:role};}}));
 const ids={'controls':new Element(),'main':new Element({dataset:{threshold:'85'}}),'member-search':new Element(),'score-filter':new Element({value:'all'}),'status-filter':new Element({value:'all'}),'member-sort':new Element({value:'recent'}),'reset-filter':new Element(),'empty-row':new Element(),'result-count':new Element()};
 const body={children:[...rows,ids['empty-row']],querySelectorAll(){return rows;},insertBefore(row,before){this.children=this.children.filter(x=>x!==row);this.children.splice(this.children.indexOf(before),0,row);}};ids['member-rows']=body;
 const chart=new Element({dataset:{filter:'81-100'}});
 const document={getElementById:id=>ids[id],querySelectorAll:()=>[chart]};
 vm.runInNewContext(readFileSync(new URL('../src/dashboard/assets/dashboard.js',import.meta.url),'utf8'),{document,Intl,Array,Number,Boolean,String});
 const shown=()=>body.children.filter(x=>rows.includes(x)&&!x.hidden).map(x=>x.name);
 assert.equal(ids.controls.disabled,false);assert.deepEqual(shown(),['Beta','Alpha','Charlie']);chart.fire('click');assert.deepEqual(shown(),['Beta']);assert.equal(chart.attrs['aria-pressed'],'true');chart.fire('click');assert.deepEqual(shown(),['Beta','Alpha','Charlie']);
 ids['status-filter'].value='crm-pending';ids['status-filter'].fire('change');assert.deepEqual(shown(),['Alpha']);ids['reset-filter'].fire('click');assert.equal(ids['member-search'].focused,true);ids['member-search'].value='developer';ids['member-search'].fire('input');assert.deepEqual(shown(),['Charlie']);ids['member-search'].value='none';ids['member-search'].fire('input');assert.equal(ids['empty-row'].hidden,false);assert.equal(ids['result-count'].textContent,'0 of 3 shown');ids['reset-filter'].fire('click');ids['member-sort'].value='asc';ids['member-sort'].fire('change');assert.deepEqual(shown(),['Alpha','Charlie','Beta']);
});
