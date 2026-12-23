import { isOperator, parseIds } from './safety.service.js';

const PREFIX='[OPS-QA] ';
const TEMPORAL_LIMIT=7*24*60*60;
const STOP=new Set('a an the how what when where why who which is are was were be been can could should would do did does please show me our we you to of in for on and or as with it this that about has had have tell find explain'.split(' '));
const words=s=>new Set(String(s).toLowerCase().match(/[a-z0-9]{2,}/g)?.filter(w=>!STOP.has(w))??[]);
const safePlain=s=>typeof s==='string' && s.length<=640 && /^[A-Za-z0-9 .,!?;:()/_-]+$/.test(s) && !/https?:|password|token|secret|credential|private key|api key|\b(?:xox[baprs]-|sk-|gsk_|ghp_)|\b\d{10,}\b/i.test(s);
const validChannel=id=>typeof id==='string'&&/^[CG][A-Z0-9]+$/.test(id);
const validTs=ts=>typeof ts==='string'&&/^\d{10}\.\d{6}$/.test(ts);

export function selectOperationsEvidence(messages,question,operatorIds,now=Date.now()) {
 const terms=words(question);
 if(!safePlain(question)||!terms.size||!Array.isArray(messages))return [];
 const min=Math.floor(now/1000)-TEMPORAL_LIMIT,max=Math.floor(now/1000)+1;
 const eligible=[];
 for(const m of messages.slice(0,15)){
  if(m?.type!=='message'||m.subtype||m.bot_id||m.bot_profile||m.app_id||m.thread_ts||m.files?.length||m.attachments?.length||(Array.isArray(m.blocks)&&m.blocks.length&&m.blocks.some(b=>b?.type!=='rich_text'))||!operatorIds.has(m.user)||!validTs(m.ts)||Number(m.ts)<min||Number(m.ts)>max||typeof m.text!=='string'||!m.text.startsWith(PREFIX))continue;
  const text=m.text.slice(PREFIX.length).trim();
  if(!safePlain(text))continue;
  const tokens=words(text),overlap=[...terms].filter(t=>tokens.has(t)).length;
  // Conservative extractive matching: no answer synthesis and no unsupported assertion.
  if(overlap<Math.min(2,terms.size)||overlap/terms.size<0.5)continue;
  eligible.push({text,ts:m.ts,overlap});
 }
 return eligible.sort((a,b)=>b.overlap-a.overlap||Number(b.ts)-Number(a.ts)).slice(0,3);
}
export function safeSlackPermalink(url,channel,ts){
 if(!validChannel(channel)||!validTs(ts))return null;
 try{
  const u=new URL(url);
  if(u.protocol!=='https:'||u.username||u.password||u.port||u.search||u.hash||!/^([a-z0-9-]+\.)?slack\.com$/.test(u.hostname)||u.pathname!==`/archives/${channel}/p${ts.replace('.','')}`)return null;
  return u.href;
 }catch{return null;}
}
export async function answerOperationsQuestion(client,{userId,channelId,question},env=process.env,now=Date.now()){
 if(env.OPERATIONS_QA_ENABLED!=='true'||!validChannel(channelId)||!isOperator(userId,channelId,env))return {status:'denied'};
 if(!safePlain(question)||question.length>200||!words(question).size)return {status:'invalid'};
 try{
  const info=await client.conversations.info({channel:channelId});
  const c=info?.channel;
  if(info?.ok!==true||c?.id!==channelId||c.name!=='agent-operations'||c.is_private!==true||c.is_member!==true||c.is_ext_shared!==false||c.is_shared!==false||c.is_org_shared!==false||c.is_im!==false||c.is_mpim!==false||c.is_archived!==false)return {status:'denied'};
  const history=await client.conversations.history({channel:channelId,limit:15,oldest:String(Math.floor(now/1000)-TEMPORAL_LIMIT)});
  if(history?.ok!==true)return {status:'unavailable'};
  const evidence=selectOperationsEvidence(history.messages,question,parseIds(env.SLACK_OPERATOR_IDS),now);
  const sources=[];
  for(const item of evidence){
   const result=await client.chat.getPermalink({channel:channelId,message_ts:item.ts});
   const link=result?.ok===true&&safeSlackPermalink(result.permalink,channelId,item.ts);
   if(link)sources.push({text:item.text,link});
  }
  return sources.length?{status:'found',sources}:{status:'unsupported'};
 }catch{return {status:'unavailable'};}
}
export function operationsQAResponse(result){
 const status=result?.status;
 if(status==='found')return {text:'Relevant approved operational notes (verbatim). Verify the source; no synthesized answer.',blocks:[{type:'section',text:{type:'plain_text',text:'Relevant approved operational notes (verbatim). Verify the source; no synthesized answer.'}},...result.sources.flatMap((source,i)=>[{type:'section',text:{type:'plain_text',text:source.text}},{type:'context',elements:[{type:'mrkdwn',text:`<${source.link}|Source ${i+1}>`}]}])],unfurl_links:false,unfurl_media:false};
 const message={denied:'Operational Q&A is disabled or not authorized in this channel.',invalid:'Use /analyze ask followed by a short plain-text operational question. Do not include personal details or credentials.',unsupported:'No relevant approved operational note with a verified source was found. I cannot answer from this channel.',unavailable:'Operational Q&A unavailable. Check the app permissions and service status; no answer was generated.'}[status]??'Operational Q&A unavailable.';
 return {text:message,unfurl_links:false,unfurl_media:false};
}
