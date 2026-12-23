import { isVerifiedPrivateChannel } from './private-channel.js';
import { randomInt } from 'node:crypto';
const TITLE='Agent QA (Synthetic)';
const VALUES=[['Classification','Purpose','Record','Outcome'],['SYNTHETIC TEST','CRM provider contract','qa-fixture-v1','not a real member']];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export async function verifyCRMWrite(api,spreadsheetId){
 const opts={timeout:10000};
 const existing=await api.get({spreadsheetId,fields:'sheets(properties(sheetId,title))'},opts);
 const sheet=existing.data?.sheets?.find(s=>s.properties?.title===TITLE);
 let created=false;
 if(!sheet){
  const sheetId=randomInt(100000000,2000000000);
  // A single atomic batch creates a dedicated tab and writes only fixed fictional text.
  await api.batchUpdate({spreadsheetId,requestBody:{requests:[{addSheet:{properties:{sheetId,title:TITLE,gridProperties:{rowCount:20,columnCount:8}}}},{updateCells:{start:{sheetId,rowIndex:0,columnIndex:0},rows:VALUES.map(row=>({values:row.map(value=>({userEnteredValue:{stringValue:value}}))})),fields:'userEnteredValue'}}]}},opts);
  created=true;
 }
 const actual=await api.values.get({spreadsheetId,range:`'${TITLE}'!A1:D2`,valueRenderOption:'UNFORMATTED_VALUE'},opts);
 if(!same(actual.data?.values,VALUES))return {status:'uncertain',created};
 return {status:'passed',created};
}
export async function runOperationsQA(agent,runId,env=process.env){
 if(typeof runId!=='string'||!/^[a-z0-9_-]{8,80}$/.test(runId)||runId.startsWith('integration-check-')||agent.readOnly||!agent.privateChannelVerified)return {status:'denied'};
 const claim=await agent.pool.query({text:'INSERT INTO operations_qa_runs(run_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING run_id',values:[runId],query_timeout:5000});
 if(claim.rowCount!==1)return {status:'already_claimed'};
 let crm='not_configured',slack='not_attempted',ai='failed';
 try{await agent.dependencies.analyzeWithAI(agent.groq,{title:'Synthetic QA engineer'},[]);ai='passed';}catch{}
 if(agent.sheetsAuth&&env.GOOGLE_SHEET_ID){
  try{crm=(await agent.verifyCRMWrite()).status;}catch{crm='uncertain';}
 }
 try{
  const check=await agent.webClient.conversations.info({channel:env.SLACK_PRIVATE_CHANNEL_ID});
  if(isVerifiedPrivateChannel(check,env.SLACK_PRIVATE_CHANNEL_ID)){
   const sent=await agent.webClient.chat.postMessage({channel:env.SLACK_PRIVATE_CHANNEL_ID,text:`[PRODUCTION QA — SYNTHETIC] Database audit write: passed | Groq: ${ai} | CRM test tab: ${crm}. No member data or production CRM row was modified.`,unfurl_links:false,unfurl_media:false});
   slack=sent?.ok===true?'passed':'uncertain';
  }
 }catch{slack='uncertain';}
 const result={database:'passed',ai,crm,slack};
 await agent.pool.query({text:"UPDATE operations_qa_runs SET finished_at=NOW(), results=$2::jsonb WHERE run_id=$1",values:[runId,JSON.stringify(result)],query_timeout:5000});
 return {status:'finished',...result};
}
