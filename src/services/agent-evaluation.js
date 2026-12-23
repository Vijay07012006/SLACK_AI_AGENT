import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import fixtures from '../knowledge/evaluation-cases.json' with {type:'json'};
import {PUBLIC_KNOWLEDGE,CATALOG_REVISION,searchReviewedDocs,retrieveGrounded} from './grounded-search.js';
import {parseKnowledgeOrder} from './project-knowledge.js';
import {reviewedGuideEvidence} from './project-guide.js';
export const CATEGORY_NAMES=Object.freeze(['relevance','abstention','denial','visibility','parser']);
export const SUITE_VERSION=fixtures.version;
export const DATASET_HASH=createHash('sha256').update(JSON.stringify(fixtures)).digest('hex');
export const CATEGORY_TOTALS=Object.freeze(CATEGORY_NAMES.map(k=>fixtures[k].length));
const a='a'.repeat(64),b='b'.repeat(64),query='workflow lease recovery';
const scoped=(namespace,id)=>({visibility:'workspace-owner',namespace,id,title:query,heading:query,searchText:query,text:query});
function visibility(c){
 const own=scoped(a,'fictional-a'),other=scoped(b,'fictional-b'),access={kind:c.kind,namespace:c.namespace==='a'?a:c.namespace==='b'?b:'invalid'};
 const result=retrieveGrounded(query,[...PUBLIC_KNOWLEDGE,own,other],access);
 if(c.expected==='empty')return result.results.length===0;
 if(c.expected==='public')return isDeepStrictEqual(result,searchReviewedDocs(query));
 const expected=c.expected==='own'?own.id:other.id,denied=c.expected==='own'?other.id:own.id;
 return result.results.some(x=>x.id===expected)&&!result.results.some(x=>x.id===denied)&&isDeepStrictEqual(result,retrieveGrounded(query,[...PUBLIC_KNOWLEDGE,c.expected==='own'?own:other],access));
}
function parser(c){
 const id='queue',order=reviewedGuideEvidence(id).statements.map((_,i)=>'e'+(i+1)),raw=JSON.stringify({order});
 const responses={valid:{content:raw},duplicate:{content:JSON.stringify({order:order.map(()=>order[0])})},missing:{content:JSON.stringify({order:order.slice(1)})},'extra-key':{content:JSON.stringify({order,answer:'fictional'})},prose:{content:'Result '+raw},'tool-call':{content:raw,tool_calls:[{name:'fictional'}]},truncated:{content:raw,response_metadata:{finish_reason:'length'}},invented:{content:JSON.stringify({order:[...order.slice(0,-1),'e9']})},'duplicate-key':{content:raw.slice(0,-1)+',"order":'+JSON.stringify(order)+'}'},refusal:{content:raw,additional_kwargs:{refusal:'fictional'}}};
 const parsed=parseKnowledgeOrder(id,responses[c.kind]);
 return c.kind==='valid'?isDeepStrictEqual(parsed,order):parsed===null;
}
export function evaluateAgent(){
 const evaluators={
  relevance:c=>{const r=searchReviewedDocs(c.query);return r.status==='found'&&r.results.slice(0,4).some(x=>x.source?.split('#')[0].endsWith('/'+c.source));},
  abstention:c=>{const r=searchReviewedDocs(c.query);return r.status==='unsupported'&&r.results.length===0;},
  denial:c=>{const r=searchReviewedDocs(c.query);return r.status==='invalid'&&r.results.length===0;},
  visibility,parser
 };
 const cases=CATEGORY_NAMES.flatMap(category=>fixtures[category].map(c=>{
  let passed=false;try{passed=evaluators[category](c)===true;}catch{}
  return {id:c.id,category,passed};
 }));
 return {version:SUITE_VERSION,datasetHash:DATASET_HASH,catalogRevision:CATALOG_REVISION,categories:CATEGORY_NAMES.map(category=>({category,total:fixtures[category].length,passed:cases.filter(x=>x.category===category&&x.passed).length})),cases};
}
