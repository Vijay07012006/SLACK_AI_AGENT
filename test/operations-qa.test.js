import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyCRMWrite,runOperationsQA } from '../src/services/operations-qa.js';
const expected=[['Classification','Purpose','Record','Outcome'],['SYNTHETIC TEST','CRM provider contract','qa-fixture-v1','not a real member']];
test('CRM QA creates and writes only fixed fictional cells in a dedicated atomic tab, replay reads only',async()=>{
 let exists=false,calls=0;const api={get:async()=>({data:{sheets:exists?[{properties:{sheetId:123,title:'Agent QA (Synthetic)'}}]:[]}}),batchUpdate:async({requestBody})=>{calls++;const [add,write]=requestBody.requests;assert.equal(add.addSheet.properties.title,'Agent QA (Synthetic)');assert.equal(write.updateCells.start.sheetId,add.addSheet.properties.sheetId);assert.deepEqual(write.updateCells.rows.map(r=>r.values.map(v=>v.userEnteredValue.stringValue)),expected);exists=true;},values:{get:async({range})=>{assert.equal(range,"'Agent QA (Synthetic)'!A1:D2");return {data:{values:expected}};}}};
 assert.deepEqual(await verifyCRMWrite(api,'sample'),{status:'passed',created:true});assert.deepEqual(await verifyCRMWrite(api,'sample'),{status:'passed',created:false});assert.equal(calls,1);
 api.values.get=async()=>({data:{values:[['unexpected']]}});assert.deepEqual(await verifyCRMWrite(api,'sample'),{status:'uncertain',created:false});assert.equal(calls,1);
});
test('production QA claims once before external effects and denies unsafe mode',async()=>{
 let claimed=false,posts=0,writes=0;const agent={readOnly:false,privateChannelVerified:true,pool:{query:async q=>{assert(!q.text.includes('member_analyses'));if(q.text.startsWith('INSERT')){if(claimed)return {rowCount:0};claimed=true;return {rowCount:1};}return {rowCount:1};}},dependencies:{analyzeWithAI:async(_m,info)=>assert.equal(info.title,'Synthetic QA engineer')},sheetsAuth:{},verifyCRMWrite:async()=>{writes++;return {status:'passed'};},webClient:{conversations:{info:async()=>({ok:true,channel:{id:'CPRIVATE',is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}})},chat:{postMessage:async p=>{assert.equal(p.channel,'CPRIVATE');assert.match(p.text,/SYNTHETIC/);posts++;return {ok:true};}}}};
 const env={GOOGLE_SHEET_ID:'sample',SLACK_PRIVATE_CHANNEL_ID:'CPRIVATE'};
 agent.readOnly=true;assert.equal((await runOperationsQA(agent,'check-1234',env)).status,'denied');agent.readOnly=false;
 assert.equal((await runOperationsQA(agent,'integration-check-test',env)).status,'denied');assert.equal((await runOperationsQA(agent,12345678,env)).status,'denied');assert.equal(claimed,false);
 assert.deepEqual(await runOperationsQA(agent,'check-1234',env),{status:'finished',database:'passed',ai:'passed',crm:'passed',slack:'passed'});assert.equal((await runOperationsQA(agent,'check-1234',env)).status,'already_claimed');assert.equal(posts,1);assert.equal(writes,1);
});

test('QA rechecks exact non-shared private metadata immediately before Slack send',async()=>{
 const good={id:'CPRIVATE',is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false};
 for(const channel of [{...good,id:'COTHER'},{...good,is_shared:true},{...good,is_org_shared:true},{...good,is_ext_shared:undefined}]){
  const agent={readOnly:false,privateChannelVerified:true,pool:{query:async()=>({rowCount:1})},
   dependencies:{analyzeWithAI:async()=>{}},
   webClient:{conversations:{info:async()=>({ok:true,channel})},chat:{postMessage:async()=>assert.fail('Unsafe Slack destination')}}};
  assert.equal((await runOperationsQA(agent,'check-fixture',{SLACK_PRIVATE_CHANNEL_ID:'CPRIVATE'})).slack,'not_attempted');
 }
});
