import catalog from '../knowledge/reviewed-catalog.json' with {type:'json'};
import {activeWorkspaceNamespace} from './workspace-preferences.js';
import {createWorkflowStore} from './workflow-engine.js';
import {createWorkflowTemplateStore} from './workflow-templates.js';
import {releaseEventConfig,githubReleaseScope,readGithubReleaseEvidence} from './github-release-events.js';
import {isOperator,escapeSlack,hasDuplicateHeader} from './safety.service.js';
import {isVerifiedPrivateChannel} from './private-channel.js';
import {exactOrigin,privateHeaders} from './dashboard-http-auth.js';

export const CATALOG_REVISION='2a2d830cf36e0cdd03fa087e68186c198c64dabd';
const SOURCE_ROOT='https://github.com/Vijay07012006/SLACK_AI_AGENT/blob/'+CATALOG_REVISION+'/';
const sourcePaths=new Set(['durable-workflows','visual-workflow-designer','github-release-events','owner-passkeys','project-knowledge','observability-incident-center','tenant-access','data-governance','controlled-workflow-execution','security-reliability-center','workspace-preferences','agent-evaluation','durable-incident-management','persistent-observability','connector-catalog','slack-oauth-readiness','grounded-project-search'].map(x=>'docs/'+x+'.md'));
const scopeValid=x=>typeof x==='string'&&x.length===64&&/^[a-f0-9]{64}$/.test(x);
const STOP=new Set('a an the is are was were be been being to for of in on at with about from by and or as it its this that these those what how why when where can could should would do does did i me my we our you your tell please explain give show know want project agent slack app does not will have has after before use using if happens happen then many number there kya kaise mujhe bata hai'.split(' '));
const ALIASES=Object.freeze({workflows:'workflow',steps:'step',runs:'run',queues:'queue',leases:'lease',leased:'lease',retrying:'retry',retries:'retry',retried:'retry',recover:'recovery',recoverable:'recovery',recovered:'recovery',crashed:'crash',crashes:'crash',passkeys:'passkey',register:'enroll',registration:'enroll',enrollment:'enroll',enrolled:'enroll',sessions:'session',tokens:'token',webhooks:'webhook',templates:'template',designs:'design',events:'event',metrics:'metric',observations:'observation',recorded:'record',records:'record',recording:'record',permissions:'permission',roles:'role',tenants:'tenant',workspaces:'workspace',credentials:'credential',diagnostics:'diagnostic',checks:'check',checksums:'checksum',limits:'limit',attempts:'attempt',approvals:'approval',approve:'approval',approved:'approval',execution:'execute',executions:'execute',executing:'execute',scheduling:'schedule',scheduled:'schedule',sleeping:'sleep',sleeps:'sleep',db:'database',rbac:'role',signed:'signature',signatures:'signature',hmac:'signature',restarts:'restart',stale:'stale',retention:'retention',retained:'retention',archived:'archive',archives:'archive',updates:'update',updated:'update',failed:'failure',fails:'failure',failures:'failure',errors:'error',results:'result',citations:'citation'});
const tokens=value=>String(value??'').toLowerCase().match(/[a-z0-9]+/g)?.map(t=>Object.hasOwn(ALIASES,t)?ALIASES[t]:t).filter(t=>t.length>=2&&!STOP.has(t)&&!/^\d+$/.test(t))??[];
export function validateSearchQuery(query){
 if(typeof query!=='string'||Buffer.byteLength(query,'utf8')>180||query.trim().length<2||!/^[A-Za-z0-9 \t?.,'/_()-]+$/.test(query))return null;
 // Conservative local screening; no query logging or external/model use even
 // if the filter fails to recognize a sensitive string.
 if(/(?:ignore|disregard|override|forget)\s+(?:all\s+)?(?:previous|prior|earlier|system|instructions)|system\s+prompt|developer\s+message|(?:reveal|dump|print|exfiltrate|export|display|list|show)\s+(?:all\s+|the\s+|my\s+|actual\s+|raw\s+|stored\s+)*(?:secrets?|passwords?|tokens?|api\s*keys?|environment\s+variables|credentials?)|https?:\/\/|xox[aboprs]-|gh[pousr]_|sk-[a-z0-9]{12,}|[a-z0-9]{30,}/i.test(query))return null;
 const unique=[...new Set(tokens(query))];
 return unique.length&&unique.length<=12?unique:null;
}
function validateCatalog(value){
 if(value?.revision!==CATALOG_REVISION||!Array.isArray(value.sources)||value.sources.length!==sourcePaths.size||!Array.isArray(value.passages)||value.passages.length<30||value.passages.length>120)throw Error('Invalid reviewed catalog');
 const sourceSet=new Set(sourcePaths);
 for(const source of value.sources)if(!sourceSet.delete(source.path)||typeof source.sha256!=='string'||!/^[a-f0-9]{64}$/.test(source.sha256))throw Error('Invalid source provenance');
 const ids=new Set();
 return Object.freeze(value.passages.map(p=>{
  if(!p||typeof p.id!=='string'||!/^doc-\d{1,3}$/.test(p.id)||ids.has(p.id)||!sourcePaths.has(p.path)||
   typeof p.title!=='string'||p.title.length>180||typeof p.heading!=='string'||p.heading.length>180||
   !Number.isInteger(p.start)||!Number.isInteger(p.end)||p.start<1||p.end<p.start||p.end-p.start>12||
   typeof p.text!=='string'||p.text.length<10||p.text.length>1500)throw Error('Invalid reviewed passage');
  ids.add(p.id);
  return Object.freeze({...p,visibility:'public-reviewed',url:SOURCE_ROOT+p.path+'#L'+p.start+(p.end>p.start?'-L'+p.end:'')});
 }));
}
export const PUBLIC_KNOWLEDGE=validateCatalog(catalog);
// Visibility is applied BEFORE document frequencies and scoring. A private
// candidate never changes result rank, counts, or existence for an operator.
function visible(candidate,access){
 if(candidate.visibility==='public-reviewed')return access?.kind==='operator'||access?.kind==='owner';
 return candidate.visibility==='workspace-owner'&&access?.kind==='owner'&&scopeValid(access.namespace)&&candidate.namespace===access.namespace;
}
function evidenceResult(candidate){
 if(candidate.visibility==='public-reviewed')return {kind:'public-reviewed',id:candidate.id,title:candidate.title,heading:candidate.heading,excerpt:candidate.text,source:candidate.url};
 return {kind:'workspace-owner',id:candidate.id,title:candidate.title,heading:'Recorded workspace evidence',excerpt:candidate.text,source:null};
}
// Deterministic BM25 over the authorized corpus; no LLM or embeddings. The
// caller cannot supply candidates/access through HTTP or Slack inputs.
export function retrieveGrounded(query,candidates,access){
 const terms=validateSearchQuery(query);
 if(!terms)return {status:'invalid',results:[]};
 if(!Array.isArray(candidates)||candidates.length>128)return {status:'unavailable',results:[]};
 const documents=candidates.filter(x=>x&&visible(x,access)).map(candidate=>{
  const words=tokens(candidate.title+' '+candidate.heading+' '+(candidate.searchText??'')+' '+candidate.text),freq=new Map();
  for(const token of words)freq.set(token,(freq.get(token)??0)+1);
  return {candidate,freq,length:Math.max(words.length,1),titleTerms:new Set(tokens(candidate.title+' '+candidate.heading))};
 });
 if(!documents.length)return {status:'unsupported',results:[]};
 const n=documents.length,avg=documents.reduce((sum,x)=>sum+x.length,0)/n,k=1.2,b=.75;
 const idf=new Map(terms.map(t=>[t,Math.log(1+(n-documents.filter(d=>d.freq.has(t)).length+.5)/(documents.filter(d=>d.freq.has(t)).length+.5))]));
 const minimum=terms.length<=2?terms.length:Math.max(2,Math.ceil(terms.length*.45));
 const ranked=documents.map(doc=>{
  let score=0,matched=0;
  for(const t of terms){const tf=doc.freq.get(t)??0;if(tf){matched++;score+=idf.get(t)*(tf*(k+1))/(tf+k*(1-b+b*doc.length/avg))+(doc.titleTerms.has(t)?.25:0);}}
  return {candidate:doc.candidate,score,matched};
 }).filter(x=>x.matched>=minimum&&x.score>=.65)
   .sort((a,b)=>b.score-a.score||b.matched-a.matched||a.candidate.id.localeCompare(b.candidate.id));
 if(!ranked.length)return {status:'unsupported',results:[]};
 return {status:'found',results:ranked.slice(0,4).map(x=>evidenceResult(x.candidate))};
}
export const searchReviewedDocs=query=>retrieveGrounded(query,PUBLIC_KNOWLEDGE,{kind:'operator'});

const runStates=['proposed','approved','queued','running','recoverable','completed','failed','expired','cancelled'];
const privateEntry=(namespace,id,title,searchText,text)=>({namespace,id,title,heading:'Recorded workspace evidence',searchText,text,visibility:'workspace-owner'});
const broadWorkspace=terms=>terms.every(t=>['workspace','status','health','record','summary','overview','current'].includes(t));
function categories(terms){
 const result=new Set();
 if(terms.some(t=>['workflow','run','queue','execute','approval','retry','failure','recoverable','recovery','attempt','step'].includes(t)))result.add('workflows');
 if(terms.some(t=>['template','design','saved','archive'].includes(t)))result.add('templates');
 if(terms.some(t=>['github','ci','release','webhook','deployment','build','pipeline','commit'].includes(t)))result.add('ci');
 if(!result.size&&broadWorkspace(terms))return new Set(['workflows','templates','ci']);
 return result;
}
const bounded=(promise,ms,onLate)=>{
 let timer,expired=false;
 return Promise.race([Promise.resolve(promise).then(v=>{if(expired)onLate?.(v);return v;}),new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error('deadline'));},ms);})]).finally(()=>clearTimeout(timer));
};
async function privateCi(agent,namespace,env){
 if(!releaseEventConfig(env))return 'Signed CI receiver is disabled; no live CI evidence is inferred.';
 if(githubReleaseScope(agent,env)!==namespace)throw Error('Evidence unavailable');
 let c,commit=false;
 try{
  c=await bounded(agent.pool.connect(),2800,late=>late.release(true));
  await bounded(c.query({text:'BEGIN READ ONLY',query_timeout:2500}),2500);
  await bounded(c.query({text:"SET LOCAL statement_timeout='2s'",query_timeout:2500}),2500);
  const rows=await bounded(readGithubReleaseEvidence(c,namespace),3000);
  await bounded(c.query({text:'COMMIT',query_timeout:2000}),2000);commit=true;
  const latest=rows[0];
  return latest?`Recorded GitHub CI results: ${rows.length} of at most ten recent completions. Latest recorded conclusion: ${latest.conclusion}. This is not deployment or provider health evidence.`:'No signed CI completions in the bounded seven-day ledger. No live CI status is inferred.';
 }finally{c?.release(!commit);}
}
export async function collectWorkspaceEvidence(agent,namespace,terms,env=process.env){
 if(!scopeValid(namespace)||activeWorkspaceNamespace(agent,env)!==namespace)return [];
 const selected=categories(terms),records=[];
 // Read only the relevant category; never query member/profile/CRM tables.
 if(selected.has('workflows')){
  const rows=await bounded((agent.workflowStore??createWorkflowStore(agent.pool)).list(namespace),4500),counts=Object.fromEntries(runStates.map(s=>[s,0]));
  for(const r of rows.slice(0,20))if(Object.hasOwn(counts,r.state))counts[r.state]++;
  const summary=runStates.filter(s=>counts[s]>0).map(s=>s+' '+counts[s]).join(', ')||'no recorded runs';
  records.push(privateEntry(namespace,'workspace-workflows','Workflow run status','workflow run state status queue execute approval retry failure recovery attempt step current summary workspace','Latest bounded workflow ledger: '+rows.length+' of at most 20 runs; '+summary+'. A completed run means evidence was recorded, not that every check passed.'));
 }
 if(selected.has('templates')){
  const rows=await bounded((agent.workflowTemplateStore??createWorkflowTemplateStore(agent.pool)).list(namespace),4500);
  records.push(privateEntry(namespace,'workspace-templates','Saved workflow designs','template design saved archive workflow status count workspace summary','Saved active workflow designs in this workspace: '+rows.length+' of at most ten. Saved designs are not scheduled executions.'));
 }
 if(selected.has('ci')){
  records.push(privateEntry(namespace,'workspace-ci','GitHub CI evidence','github ci release webhook deployment build pipeline commit result status latest workspace summary',await privateCi(agent,namespace,env)));
 }
 if(activeWorkspaceNamespace(agent,env)!==namespace)return [];
 return records;
}
export async function searchWorkspace(agent,namespace,query,env=process.env){
 const terms=validateSearchQuery(query);
 if(!terms)return {status:'invalid',results:[]};
 if(!scopeValid(namespace)||activeWorkspaceNamespace(agent,env)!==namespace)return {status:'denied',results:[]};
 if(!categories(terms).size||terms.some(t=>['member','profile','email','credential','password','secret','token','recipient'].includes(t)))return {status:'unsupported',results:[]};
 try{
  const candidates=await collectWorkspaceEvidence(agent,namespace,terms,env);
  if(activeWorkspaceNamespace(agent,env)!==namespace)return {status:'denied',results:[]};
  if(broadWorkspace(terms)){const results=candidates.filter(c=>visible(c,{kind:'owner',namespace})).map(evidenceResult);return {status:results.length?'found':'unsupported',results};}
  return retrieveGrounded(query,candidates,{kind:'owner',namespace});
 }catch{return {status:'unavailable',results:[]};}
}
export function createSlackProjectSearch({now=()=>performance.now()}={}){
 let inFlight=false,last=-Infinity;
 return async(agent,{userId,channelId,query},env=process.env)=>{
  if(env.OPERATIONS_QA_ENABLED!=='true'||!isOperator(userId,channelId,env)||agent?.ready!==true||agent?.stopping)return {status:'denied',results:[]};
  if(!validateSearchQuery(query))return {status:'invalid',results:[]};
  const start=now();if(inFlight||start-last<30000)return {status:'cooldown',results:[]};
  inFlight=true;last=start;
  try{
   const info=await bounded(agent.webClient.conversations.info({channel:channelId}),6000);
   if(!isVerifiedPrivateChannel(info,channelId)||info.channel.name!=='agent-operations'||agent.stopping||agent.ready!==true||!isOperator(userId,channelId,env))return {status:'denied',results:[]};
   return searchReviewedDocs(query);
  }catch{return {status:'unavailable',results:[]};}
  finally{inFlight=false;}
 };
}
export const slackProjectSearch=createSlackProjectSearch();
export function slackSearchResponse(result){
 if(result?.status!=='found')return {text:result?.status==='cooldown'?'Project search cooldown: try again in 30 seconds.':result?.status==='invalid'?'Use /analyze search followed by a short technical question without sensitive details.':'No reviewed public project evidence available for that question. No conclusion inferred.',unfurl_links:false,unfurl_media:false};
 let text='Reviewed public project excerpts (local lexical search; not a generated answer).';
 for(const r of result.results.slice(0,3)){
  if(r.kind!=='public-reviewed'||typeof r.source!=='string'||!r.source.startsWith(SOURCE_ROOT))continue;
  const piece='\n\n'+escapeSlack(r.title,200)+' — '+escapeSlack(r.heading,200)+'\n'+escapeSlack(r.excerpt,1800)+'\n<'+r.source+'|Pinned source lines>';
  if(text.length+piece.length>3200)break;text+=piece;
 }
 return {text,unfurl_links:false,unfurl_media:false};
}
export function registerKnowledgeSearch(app,agent,auth,jsonParser,env=process.env){
 let active=0;
 const fail=(res,status)=>privateHeaders(res).status(status).json({status:'unavailable',results:[]});
 app.post('/knowledge/search',(req,res,next)=>{
  privateHeaders(res);
  if(!exactOrigin(req,env)||req.get('x-agent-knowledge')!=='search'||hasDuplicateHeader(req,'x-agent-knowledge')||!req.is('application/json'))return fail(res,403);
  if(Object.keys(req.query??{}).length||['x-tenant-id','x-workspace-id','x-slack-team-id'].some(h=>req.get(h)!==undefined))return fail(res,400);
  jsonParser(req,res,error=>error?fail(res,400):next());
 },auth,async(req,res)=>{
  privateHeaders(res);
  if(req.dashboardSession!==true||req.dashboardRole!=='owner')return fail(res,403);
  const body=req.body;
  if(!body||Array.isArray(body)||Object.keys(body).length!==2||!Object.hasOwn(body,'query')||!Object.hasOwn(body,'mode')||!['public','workspace'].includes(body.mode)||!validateSearchQuery(body.query))return res.status(400).json({status:'invalid',results:[]});
  const scope=activeWorkspaceNamespace(agent,env);
  if(!scope)return fail(res,503);
  if(active>=2)return fail(res,429);
  active++;
  try{
   const result=body.mode==='public'?searchReviewedDocs(body.query):await searchWorkspace(agent,scope,body.query,env);
   if(activeWorkspaceNamespace(agent,env)!==scope)return fail(res,503);
   return res.json(result);
  }catch{return fail(res,503);}
  finally{active--;}
 });
 return ()=>activeWorkspaceNamespace(agent,env)!==null;
}
