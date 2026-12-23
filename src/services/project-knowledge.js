import { ChatGroq } from '@langchain/groq';
import { isOperator } from './safety.service.js';
import { isVerifiedPrivateChannel } from './private-channel.js';
import { selectProjectGuide, reviewedGuideEvidence } from './project-guide.js';

const HOUR=60*60*1000, DAY=24*HOUR, COOLDOWN=120000;
const TASKS=Object.freeze(['overview','procedure','troubleshooting','limits']);
const SYSTEM='Rank the provided reviewed public project evidence for the fixed task. Return JSON only, with exactly one key order whose value is an array of ALL provided evidence IDs, each once. Put the most relevant first; retain all evidence, including limitations. Do not create text, links, IDs, commands or facts.';

function taskFor(question){
  // Input has already passed the closed guide vocabulary. Only this enum,
  // never caller text or matched tokens, crosses the provider boundary.
  const lower=question.toLowerCase();
  if(/\b(?:limit|limits|quota|budget|cooldown|maximum|cap|attempts)\b/.test(lower))return 'limits';
  if(/\b(?:recover|recovery|expired|timeout|sleep|sleeping|lost|loses|fails|failure|uncertain|retry|timed out|time out)\b/.test(lower))return 'troubleshooting';
  if(/\b(?:how|steps|procedure|run|using|use)\b/.test(lower))return 'procedure';
  return 'overview';
}

export function knowledgeMessages(id,task){
  const entry=reviewedGuideEvidence(id);
  if(!entry||!TASKS.includes(task))return null;
  // These sentences are reviewed, source-derived summaries, not caller
  // text, private notes, direct quotes, live status or an arbitrary corpus.
  const request=JSON.stringify({topic:entry.id,task,evidence:entry.statements.map((text,i)=>({id:'e'+(i+1),text}))});
  if(Buffer.byteLength(SYSTEM+request,'utf8')>2400)return null;
  return [['system',SYSTEM],['human',request]];
}

// Same configured key/model; separate constrained SDK adapter. Lazy client:
// no request or new service on startup. The only inputs are a closed topic,
// task enum and abort signal; arbitrary messages cannot be supplied.
const GROQ_URL='https://api.groq.com/openai/v1/chat/completions';
const GROQ_MAX_RESPONSE_BYTES=64*1024;
function scopedGroqFetch(fetcher){
  return async (input,options={})=>{
    const target=typeof input==='string'?input:input instanceof URL?input.href:input?.url;
    if(target!==GROQ_URL||String(options.method??input?.method).toUpperCase()!=='POST')throw Error('knowledge endpoint rejected');
    const result=await fetcher(input,{...options,redirect:'error'});
    if(!result.ok){await result.body?.cancel();throw Error('knowledge request unavailable');}
    const reader=result.body?.getReader();
    if(!reader)throw Error('knowledge response unavailable');
    const chunks=[];let size=0;
    try{
      while(true){
        const {value,done}=await reader.read();
        if(done)break;
        size+=value.byteLength;
        if(size>GROQ_MAX_RESPONSE_BYTES){await reader.cancel();throw Error('knowledge response too large');}
        chunks.push(value);
      }
    }finally{reader.releaseLock();}
    const headers=new Headers(result.headers);
    headers.delete('content-encoding');headers.delete('content-length');
    return new Response(Buffer.concat(chunks,size),{status:result.status,headers});
  };
}
// Explicit local flags only; never read tracing API keys, header values or
// endpoint values. If optional tracing is configured, decline model use rather
// than alter another subsystem or risk a second external destination.
function externalTracingConfigured(env){
  const flags=['LANGSMITH_TRACING_V2','LANGCHAIN_TRACING_V2','LANGSMITH_TRACING','LANGCHAIN_TRACING',
    'OTEL_ENABLED','LANGSMITH_OTEL_ENABLED','LANGCHAIN_OTEL_ENABLED'];
  const configured=['LANGSMITH_TRACING_MODE','LANGCHAIN_TRACING_MODE','OTEL_EXPORTER_OTLP_ENDPOINT',
    'OTEL_EXPORTER_OTLP_TRACES_ENDPOINT','OTEL_NODE_ENABLED_INSTRUMENTATIONS'];
  return flags.some(key=>['true','1','yes','on'].includes(String(env[key]??'').trim().toLowerCase()))||
    configured.some(key=>Object.hasOwn(env,key))||
    (Object.hasOwn(env,'OTEL_TRACES_EXPORTER')&&String(env.OTEL_TRACES_EXPORTER).trim().toLowerCase()!=='none');
}
export function createKnowledgeGroqRanker(apiKey,modelName,Client=ChatGroq,fetcher=globalThis.fetch,traceEnv=process.env){
  let client;
  return async (id,task,signal)=>{
    const messages=knowledgeMessages(id,task);
    if(!messages||!apiKey||typeof modelName!=='string'||!modelName.trim()||signal?.aborted||externalTracingConfigured(traceEnv))throw Error('knowledge unavailable');
    client??=new Client({apiKey,model:modelName,temperature:0.1,maxRetries:0,timeout:7000,maxTokens:384,maxConcurrency:1,streaming:false,baseUrl:'https://api.groq.com',fetch:scopedGroqFetch(fetcher),callbacks:[]});
    return client.invoke(messages,{
      signal,response_format:{type:'json_object'},
      ...(modelName.startsWith('openai/gpt-oss-')?{reasoning_effort:'low'}:{})
    });
  };
}

function validOrder(id,order){
  const entry=reviewedGuideEvidence(id);
  if(!entry||!Array.isArray(order)||order.length!==entry.statements.length)return false;
  const expected=new Set(entry.statements.map((_,i)=>'e'+(i+1)));
  return order.every(value=>typeof value==='string'&&expected.delete(value))&&expected.size===0;
}

export function parseKnowledgeOrder(id,response){
  const raw=response?.content;
  if(typeof raw!=='string'||Buffer.byteLength(raw,'utf8')>512)return null;
  if(response.tool_calls?.length||response.invalid_tool_calls?.length||response.additional_kwargs?.tool_calls||
     response.additional_kwargs?.function_call||response.additional_kwargs?.refusal||
     (response.response_metadata?.finish_reason!==undefined&&response.response_metadata.finish_reason!=='stop'))return null;
  // Deliberately narrow JSON grammar prevents duplicate object keys, extra
  // values, prose/fences and invented citation URLs. Do not render raw output.
  if(!/^\s*\{\s*"order"\s*:\s*\[\s*"e[1-4]"(?:\s*,\s*"e[1-4]"){1,3}\s*\]\s*\}\s*$/.test(raw))return null;
  try{
    const {order}=JSON.parse(raw);
    return validOrder(id,order)?Object.freeze([...order]):null;
  }catch{return null;}
}

function bounded(promise,ms,onTimeout){
  let timer;
  return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{
    timer=setTimeout(()=>{onTimeout?.();reject(Error('deadline'));},ms);
  })]).finally(()=>clearTimeout(timer));
}
const authorized=(userId,channelId,env)=>env.OPERATIONS_QA_ENABLED==='true'&&isOperator(userId,channelId,env)&&/^[CG][A-Z0-9]+$/.test(channelId??'');
const ready=agent=>agent?.ready===true&&!agent.stopping;

export function createProjectKnowledge({monotonic=()=>performance.now(),metadataMs=6000,modelMs=8000}={}){
  let inFlight=false,lastStart=-Infinity;
  let attempts=[];
  return async (agent,{userId,channelId,question},env=process.env)=>{
    if(!authorized(userId,channelId,env))return {status:'denied'};
    if(!ready(agent))return {status:'unavailable'};
    const start=monotonic();
    if(!Number.isFinite(start)||inFlight||start-lastStart<COOLDOWN)return {status:'cooldown'};
    inFlight=true;lastStart=start;
    try{
      const selection=selectProjectGuide(question);
      if(!['found','help'].includes(selection.status))return selection;
      const info=await bounded(agent.webClient.conversations.info({channel:channelId}),metadataMs);
      if(!isVerifiedPrivateChannel(info,channelId)||info.channel.name!=='agent-operations'||!authorized(userId,channelId,env))return {status:'denied'};
      if(!ready(agent))return {status:'unavailable'};
      if(selection.status==='help')return selection;
      const id=selection.id;
      if(!reviewedGuideEvidence(id))return {status:'unsupported'};
      const now=monotonic();
      if(!Number.isFinite(now)||now<start)return {status:'fallback',id,reason:'unavailable'};
      // Process-local only; never store IDs, question text, or response.
      // A failed/uncertain model attempt still consumes budget, no retry.
      attempts=attempts.filter(value=>now-value<DAY);
      if(attempts.length>=12||attempts.filter(value=>now-value<HOUR).length>=4)return {status:'fallback',id,reason:'budget'};
      if(typeof agent.knowledgeRank!=='function')return {status:'fallback',id,reason:'unavailable'};
      const task=taskFor(question);
      const abort=new AbortController();
      attempts.push(now);
      try{
        const response=await bounded(agent.knowledgeRank(id,task,abort.signal),modelMs,()=>abort.abort());
        if(!ready(agent))return {status:'unavailable'};
        if(!authorized(userId,channelId,env))return {status:'denied'};
        const order=parseKnowledgeOrder(id,response);
        return order?{status:'ranked',id,order}:{status:'fallback',id,reason:'invalid'};
      }catch{
        if(!ready(agent))return {status:'unavailable'};
        if(!authorized(userId,channelId,env))return {status:'denied'};
        return {status:'fallback',id,reason:'unavailable'};
      }
      finally{abort.abort();}
    }catch{return {status:'unavailable'};}
    finally{inFlight=false;}
  };
}
export const projectKnowledge=createProjectKnowledge();

export function projectKnowledgeResponse(result){
  const common={unfurl_links:false,unfurl_media:false};
  const entry=['ranked','fallback'].includes(result?.status)?reviewedGuideEvidence(result.id):null;
  if(entry){
    const ranked=result.status==='ranked'&&validOrder(entry.id,result.order);
    const order=ranked?result.order:entry.statements.map((_,i)=>'e'+(i+1));
    const explanation=ranked?'AI-ranked reviewed evidence. All statements are fixed public documentation summaries; the model only orders them.':
      result.reason==='budget'?'Deterministic fallback: local model-call budget reached. No model call performed.':
      result.reason==='invalid'||result.status==='ranked'?'Deterministic fallback: model output was not valid.':
      'Deterministic fallback: model unavailable or timed out.';
    return {...common,
      text:explanation+' Not current live status. No action performed.',
      blocks:[
        {type:'header',text:{type:'plain_text',text:entry.title}},
        {type:'context',elements:[{type:'plain_text',text:explanation}]},
        ...order.map(id=>({type:'section',text:{type:'plain_text',text:'• '+entry.statements[Number(id.slice(1))-1]}})),
        {type:'context',elements:[{type:'mrkdwn',text:'<'+entry.url+'|Pinned public documentation source>'}]},
        {type:'context',elements:[{type:'plain_text',text:'Documentation only, not current live status. No action performed.'}]},
      ],
    };
  }
  const messages={
    help:'Try /analyze knowledge queue lease recovery; dashboard viewer roles; Render sleep timeout; incident triage ledger; or release CI evidence. Explicit knowledge queries may use the configured model to rank fixed public evidence. /analyze guide remains model-free.',
    denied:'Project knowledge is disabled or not authorized in this channel.',
    unavailable:'Project knowledge unavailable. Readiness or private channel authorization could not be verified.',
    cooldown:'Project knowledge cooldown: try again in two minutes, or use the independent model-free /analyze guide.',
    invalid:'Use /analyze knowledge followed by a short plain-text project question. Do not include personal details, credentials, links or action instructions.',
    unsupported:'No unambiguous reviewed project source matches. Try /analyze knowledge help. No model call or action was performed.',
  };
  return {...common,text:Object.hasOwn(messages,result?.status)?messages[result.status]:messages.unavailable};
}
