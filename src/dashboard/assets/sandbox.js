(function(root){
'use strict';
const fresh=()=>({serial:0,last:null,members:Object.create(null),counts:{accepted:0,duplicate:0,invalid:0,confirmed:0,uncertain:0,blocked:0},trace:[],suite:null});
function createScenarioEngine(){
 let state=fresh();
 function log(action,outcome,detail){const row={sequence:++state.serial,action,outcome,detail};state.trace.unshift(row);if(state.trace.length>40)state.trace.length=40;return row;}
 function snapshot(){return {counts:{...state.counts},last:state.last,lastState:state.last?state.members[state.last].crm:null,trace:state.trace.map(x=>({...x})),suite:state.suite?{...state.suite}:null};}
 function apply(action){
  switch(action){
   case 'new': {if(state.counts.accepted>=100)return log('New member','BLOCKED','Session record limit reached. Reset to continue.');const id='SIM-'+String(state.counts.accepted+1).padStart(3,'0');state.members[id]={score:82,crm:'not-synced'};state.last=id;state.counts.accepted++;return log('New member','ACCEPTED',id+' · Event accepted, score 82 validated, local example record saved for review.');}
   case 'replay': {if(!state.last)return log('Replay member','NOT READY','Run a new member event first.');state.counts.duplicate++;return log('Replay member','BLOCKED',state.last+' · Duplicate identity skipped; no second analysis or record.');}
   case 'invalid': {state.counts.invalid++;return log('Invalid score','REJECTED','Fixture score 104 fails integer 0–100 validation. Nothing saved or dispatched.');}
   case 'crm-success':
   case 'crm-timeout': {if(!state.last)return log('CRM request','NOT READY','Run a new member event first.');const id=state.last,record=state.members[id];if(record.crm!=='not-synced'){state.counts.blocked++;return log('CRM replay','BLOCKED',id+' · Existing '+record.crm+' state. No automatic retry or duplicate write.');}if(action==='crm-timeout'){record.crm='uncertain';state.counts.uncertain++;return log('CRM timeout','UNCERTAIN',id+' · Simulated provider timeout. Claim retained for manual reconciliation.');}record.crm='confirmed';state.counts.confirmed++;return log('CRM confirmation','CONFIRMED',id+' · Illustrative operator-approved CRM confirmation recorded once.');}
   default:throw Error('Unknown sandbox action');
  }
 }
 function dispatch(action){
  if(action==='reset'){state=fresh();return snapshot();}
  state.suite=null;
  if(action==='suite'){
   state=fresh();const cases=[['new','ACCEPTED'],['replay','BLOCKED'],['invalid','REJECTED'],['crm-success','CONFIRMED'],['crm-success','BLOCKED'],['new','ACCEPTED'],['crm-timeout','UNCERTAIN'],['crm-success','BLOCKED']];
   let passed=0;for(const [name,wanted] of cases){if(apply(name).outcome===wanted)passed++;}state.suite={passed,total:cases.length};
  }else apply(action);
  return snapshot();
 }
 return Object.freeze({dispatch,snapshot});
}
root.SlackScenarioLab=Object.freeze({createScenarioEngine});
const doc=root.document;if(!doc)return;const lab=doc.getElementById('scenario-lab');if(!lab)return;const engine=createScenarioEngine();const output=doc.getElementById('scenario-output'),table=doc.getElementById('scenario-rows'),counters=Array.from(lab.querySelectorAll('[data-scenario-count]')),buttons=Array.from(lab.querySelectorAll('[data-scenario]'));
function render(s){
 for(const counter of counters)counter.textContent=String(s.counts[counter.dataset.scenarioCount]);
 while(table.firstChild)table.removeChild(table.firstChild);
 if(!s.trace.length){const tr=doc.createElement('tr'),td=doc.createElement('td');td.colSpan=4;td.textContent='No events yet. Select a workflow scenario above.';tr.appendChild(td);table.appendChild(tr);}
 for(const item of s.trace){const tr=doc.createElement('tr');for(const val of ['#'+String(item.sequence).padStart(2,'0'),item.action,item.outcome,item.detail]){const td=doc.createElement('td');td.textContent=val;tr.appendChild(td);}table.appendChild(tr);}
 for(const button of buttons){button.disabled=['replay','crm-success','crm-timeout'].includes(button.dataset.scenario)&&!s.last;}
 output.textContent=s.suite?'Illustrative validation suite: '+s.suite.passed+' of '+s.suite.total+' expected outcomes matched.':s.trace[0]?s.trace[0].outcome+' — '+s.trace[0].detail:'Ready. Choose a scenario to see an illustrative workflow outcome.';
}
 for(const button of buttons){button.disabled=false;button.addEventListener('click',()=>render(engine.dispatch(button.dataset.scenario)));}
 render(engine.snapshot());
})(globalThis);
