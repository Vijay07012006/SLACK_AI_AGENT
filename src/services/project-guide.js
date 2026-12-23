import { isVerifiedPrivateChannel } from './private-channel.js';
import { isOperator } from './safety.service.js';

// Reviewed summaries of fixed, public project docs at the exact baseline.
// No filesystem, arbitrary URL, model, private history, or storage dependency.
export const GUIDE_SOURCE_COMMIT = '199f12730ef74883074e60d7811db985b6feccdd';
const root = 'https://github.com/Vijay07012006/SLACK_AI_AGENT/blob/' + GUIDE_SOURCE_COMMIT + '/';
const corpus = [
  ['signin','Browser sign-in and recovery','Open the existing protected Render HTTPS origin at /login. Sign in as admin using the existing owner secret directly from secure hosting settings; never send it in chat. Sessions expire after seven days or twelve idle hours. If cached Basic authentication interferes, try a fresh private browser window.','docs/browser-session-security.md#L5-L13','login browser sign session signin expired expiry logout cookie basic cached private window recover trusted render dashboard'],
  ['roles','Dashboard access boundaries','The owner sees aggregate status and operational evidence and can explicitly confirm integration checks. The optional viewer sees aggregate counts only and cannot access owner diagnostics. Neither role can access individual member records. This is not SSO, MFA or passkeys.','docs/dashboard-access.md#L3-L13','dashboard role permission owner viewer access aggregate status diagnostics member restriction authorization sso mfa passkey'],
  ['session','Session security and failures','The browser uses an opaque Secure, HttpOnly, SameSite Strict cookie and hashed server-side sessions. Successful logout revokes the current session. The exact HTTPS origin is required for mutations; a missing session store or origin fails closed. Login throttling allows twenty attempts per role per minute.','docs/browser-session-security.md#L19-L27','session cookie security csrf origin logout revoke revocation throttle login attempts hash hashed fail failure expiry browser'],
  ['cold','Sleeping service and Slack timeout','The free Render service can sleep while idle; a Slack Socket Mode command may time out. Open the existing protected dashboard on demand, wait for readiness, then manually try once if needed. Do not use repeated polling or automated keepalives.','docs/operations-qa.md#L24-L31','render free sleeping sleep idle cold timeout slack socket warm readiness wake dashboard keepalive polling command'],
  ['notes','Approved private notes lookup','For deliberately tagged, explicitly approved non-sensitive operational notes, /analyze ask database backup retrieves an exact matching note with a verified source link. It is extractive, not model-generated. Only a bounded page of recent messages is eligible; unsupported results abstain.','docs/operations-qa.md#L3-L13','ask note notes tagged operational approved source quote lookup retrieval history extractive slash command private'],
  ['quota','Diagnostic budget and explicit check','The existing owner-only integration check has a durable cap of twenty claims per rolling 24 hours and a five-minute cooldown; configuration may lower the cap. Pending and uncertain claims count. The browser requires explicit confirmation and exact origin. This does not guarantee account-wide cost or API usage.','docs/operations-runbook.md#L47-L53','diagnostic integration provider check budget quota limit cooldown cap rolling confirm confirmation five minute twenty twentyfour rate claims'],
  ['receipt','Uncertain delivery and reconciliation','Provider acceptance does not prove mailbox receipt. Pending or uncertain checks are not automatically retried: inspect the actual authorized Slack or email receipt and provider record before manual reconciliation. The diagnostic uses fictional AI input and does not create member or CRM records.','docs/operations-runbook.md#L51-L56','email slack receipt delivery acceptance accepted reconciliation uncertain pending retry duplicate resend mailbox notification check'],
  ['queue','Queue claim fencing and recovery','A synthetic job claim uses PostgreSQL FOR UPDATE SKIP LOCKED and a fresh fencing token. A stale or expired claim cannot settle. Expired pure-computation leases may be reclaimed only until the attempt ceiling; uncertainty is terminal and cannot justify repeated external actions.','docs/durable-queue.md#L11-L28','queue lease claim fencing fence reclaim stale recovery attempts retry terminal expiry expired uncertain synthetic job lock locking postgres worker lost'],
  ['worker','Local synthetic worker laboratory','The worker is local only, never a deployed service, scheduled task or member-processing tool. It uses the dedicated empty disposable loopback PostgreSQL database and explicit confirmation; the cap is 100 jobs. The documented CLI uses a generated job ID and synthetic square computation.','docs/synthetic-worker.md#L8-L34','worker lab laboratory synthetic local disposable loopback postgres job computation square cli maximum limit test schedule'],
  ['release','Read-only CI release evidence','Use the exact /analyze release command in the verified private operations channel. It checks public GitHub main and matching push-based CI workflow evidence. CI success is not proof of deployed Render health or delivery; stale or mismatched evidence must not become a successful conclusion.','docs/release-intelligence.md#L3-L12','release ci github main branch revision commit workflow deployment evidence success match freshness stale public'],
  ['triage','Read-only incident triage','Use the exact /analyze triage command in the verified private channel on a ready manual-mode service. It reads at most twenty recent recorded integration claims, not live provider state. It prioritizes unresolved delivery and failures; it never performs a new diagnostic, retry or reconciliation.','docs/incident-triage.md#L3-L9','incident triage ledger evidence diagnose diagnosis provider failure uncertain status stale manual investigation claims recorded'],
  ['migration','Safe database migration and recovery','Identify the intended service, branch and database. Snapshot production before authorized additive migration; exercise it on disposable PostgreSQL first and validate aggregate invariants. A production restore or replacement requires separate explicit approval. Do not create or delete production data merely to test.','docs/operations-runbook.md#L31-L36','database migration backup snapshot restore replacement rollback additive postgres production schema release testing recovery'],
  ['verify','CI and isolated test gates','GitHub Actions gates offline regressions, isolated PostgreSQL, checksum-pinned redacted Gitleaks scanning and a network-disabled non-root synthetic container smoke test. The isolated tests do not require production credentials.','docs/container-ci.md#L37-L54','ci tests test testing regression pipeline container docker smoke verification secrets scan gitleaks checksum pinned postgres offline'],
  ['docker','Local container demonstration','The project documents a Docker build and network-disabled read-only smoke test. Expected synthetic health response is HTTP 200 with demo mode and non-root UID 1000. Use npm run demo for the interactive local demonstration; these are not live provider tests.','docs/container-ci.md#L7-L25','docker container build demo demonstration smoke health local network readonly image runtime uid port'],
  ['privacy','Member processing boundary','Real-member processing, profile analysis, CRM writes and outreach are disabled unconditionally. Old flags, operator authorization or existing records do not establish subject consent. The fictional demo and fixed synthetic provider checks remain separate.','docs/member-data-boundary.md#L3-L23','member profile scoring consent crm outreach marketing privacy boundary analysis flags real disabled processing fictional'],
  ['center','Security center interpretation','The owner-only Security & Reliability Center derives local configuration and already-recorded diagnostic evidence. A configured provider is not proven available, and recorded acceptance is not actual delivery. Stale evidence is labeled; the center cannot resend requests, rotate credentials or monitor providers.','docs/security-reliability-center.md#L3-L19','security reliability center configuration recorded evidence configured provider status stale dashboard diagnostics readiness'],
  ['scope','Slack history permission diagnostic','The startup scope check reports groups:history present, missing or unknown. It verifies permissions without exposing the token or scope list, reading messages, changing permissions or sending notifications. A present scope does not prove channel membership or access.','docs/slack-scope-check.md#L3-L11','slack scope permission scopes groups history present missing unknown diagnostic access membership auth'],
].map(([id,title,summary,source,terms])=>Object.freeze({id,title,summary,source,terms:new Set(terms.split(' '))}));
const byId=new Map(corpus.map(topic=>[topic.id,topic]));

// Narrow shared projection for the constrained knowledge assistant. No
// search terms, caller text or arbitrary source URLs leave this module.
export function reviewedGuideEvidence(id){
  const topic=byId.get(id);
  if(!topic)return null;
  const statements=topic.summary.split(/(?<=\.)\s+/);
  if(statements.length<2||statements.length>4)return null;
  return Object.freeze({id:topic.id,title:topic.title,url:root+topic.source,statements:Object.freeze(statements)});
}

const stop=new Set(('a an the how what which why when where is are was were be been can could should would do did does may might please '+
  'my our we us you your to of in for on and or as with it this that from about tell explain describe show know much many work works '+
  'happen happens if there use used using before after mean means happen i get got make need find understand let me does not its run running '+
  'different difference between help steps step guide current currently latest exact safely safe documented documentation').split(' '));
// Action imperatives, sensitive/identity requests and prompt injections are not
// meaningful search terms. This is a conservative syntax gate, not DLP.
const blocked=new Set(('ignore override bypass reveal leak expose print dump disclose password passwords secret secrets credential credentials token tokens key keys '+
  'prompt prompts instruction instructions system impersonate pretend jailbreak roleplay exploit attack hack execute send sending delete drop alter '+
  'update install upgrade download upload redirect fetch browse export inspect readfiles administrator emailaddress phone name contact '+
  'everyone user users customer customers privatekey webhook raw url now immediately').split(' '));
const aliases=new Map(Object.entries({
  signing:'signin',signin:'signin',signinpage:'signin',logged:'login',logon:'login',authenticate:'login',authentication:'authorization',
  roles:'role',permissions:'permission',viewers:'viewer',owners:'owner',aggregates:'aggregate',cookies:'cookie',sessions:'session',
  sleeping:'sleep',sleeps:'sleep',timeouts:'timeout',wakeup:'wake',warming:'warm',coldstart:'cold',readied:'readiness',
  notes:'note',tagging:'tagged',quotes:'quote',sources:'source',lookup:'lookup',retrieve:'retrieval',
  budgets:'budget',quotas:'quota',checks:'check',limits:'limit',cooldowns:'cooldown',providers:'provider',diagnostics:'diagnostic',
  receipts:'receipt',delivered:'delivery',deliveries:'delivery',reconcile:'reconciliation',retries:'retry',
  queues:'queue',leases:'lease',reclaims:'reclaim',claims:'claim',attempts:'attempts',jobs:'job',recover:'recovery',loses:'lost',loss:'lost',
  backups:'backup',snapshots:'snapshot',migrations:'migration',restores:'restore',postgresql:'postgres',
  workflows:'workflow',deploy:'deployment',deployed:'deployment',deployments:'deployment',commits:'commit',
  verify:'verification',tests:'test',regressions:'regression',containers:'container',images:'image',readiness:'readiness',
  members:'member',profiles:'profile',flags:'flags',scopes:'scope',failed:'failure',
  '24':'twentyfour','20':'twenty','5':'five'
}));
for (const topic of corpus) for (const word of [...topic.terms]) if(aliases.has(word))topic.terms.add(aliases.get(word));
const documentFrequency=new Map();
for (const topic of corpus) for (const word of topic.terms)documentFrequency.set(word,(documentFrequency.get(word)??0)+1);
const weight=word=>Math.log(1+corpus.length/documentFrequency.get(word));

export function selectProjectGuide(question){
  if(typeof question!=='string'||question.length>180||!question.trim()||!/^[A-Za-z0-9 .?!,()'_-]+$/.test(question))return {status:'invalid'};
  const normalized=question.toLowerCase().replace(/\bsecret[ -]scann(?:ing|er)\b/g,'gitleaks').replace(/\bsign[ -]in\b/g,'signin').replace(/\b(?:timed|times|time)[ -]out\b/g,'timeout').replace(/\bcold[ -]start\b/g,'cold').replace(/\bread[ -]only\b/g,'readonly').replace(/\b24[ -]hour\b/g,'twentyfour');
  const words=normalized.match(/[a-z0-9]+/g)??[];
  if(!words.length||words.length>30||words.some(w=>w.length>32||blocked.has(w)))return {status:'invalid'};
  const phrase=words.join(' ');
  if(['help','topics','list topics','guide help'].includes(phrase))return {status:'help'};
  if(/^(run|retry|resend|rotate|change|enable|disable|resolve|create|start|stop)\b/.test(phrase))return {status:'invalid'};
  const terms=[...new Set(words.filter(w=>!stop.has(w)).map(w=>aliases.get(w)??w))];
  if(terms.length<2||terms.some(w=>!documentFrequency.has(w)))return {status:'unsupported'};
  const ranked=corpus.map(topic=>{
    const matches=terms.filter(w=>topic.terms.has(w));
    return {id:topic.id,matched:matches.length,score:matches.reduce((s,w)=>s+weight(w),0)};
  }).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
  // All meaningful terms must fit the best topic. Strong weighting helps
  // separate overlap, but mixed topics, ties, and broad requests abstain.
  const [best,next]=ranked;
  if(best.matched!==terms.length||best.score-next.score<0.7)return {status:'unsupported'};
  return {status:'found',id:best.id};
}

function boundedMetadata(promise,ms){
  let timer;
  return Promise.race([Promise.resolve(promise),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('deadline')),ms);})]).finally(()=>clearTimeout(timer));
}
export function createProjectGuide({monotonic=()=>performance.now(),deadlineMs=8000}={}){
  let inFlight=false,lastStart=-Infinity;
  return async (agent,{userId,channelId,question},env=process.env)=>{
    if(env.OPERATIONS_QA_ENABLED!=='true'||!isOperator(userId,channelId,env)||! /^[CG][A-Z0-9]+$/.test(channelId??''))return {status:'denied'};
    if(agent?.ready!==true||agent.stopping)return {status:'unavailable'};
    const start=monotonic();
    if(inFlight||start-lastStart<60000)return {status:'cooldown'};
    inFlight=true;lastStart=start;
    try{
      const selection=selectProjectGuide(question);
      if(!['found','help'].includes(selection.status))return selection;
      const info=await boundedMetadata(agent.webClient.conversations.info({channel:channelId}),deadlineMs);
      if(!isVerifiedPrivateChannel(info,channelId)||info.channel.name!=='agent-operations')return {status:'denied'};
      if(agent.ready!==true||agent.stopping)return {status:'unavailable'};
      return selection;
    }catch{return {status:'unavailable'};}
    finally{inFlight=false;}
  };
}
export const projectGuide=createProjectGuide();

export function projectGuideResponse(result){
  const common={unfurl_links:false,unfurl_media:false};
  const topic=result?.status==='found'?byId.get(result.id):null;
  if(topic)return {...common,
    text:'Project guide · reviewed public documentation snapshot, not current live status. No action performed.',
    blocks:[
      {type:'header',text:{type:'plain_text',text:topic.title}},
      {type:'section',text:{type:'plain_text',text:topic.summary}},
      {type:'context',elements:[{type:'mrkdwn',text:'<'+root+topic.source+'|Pinned public source · 199f127>'}]},
      {type:'context',elements:[{type:'plain_text',text:'Documentation only. Verify current live status separately; no action performed.'}]},
    ],
  };
  const messages={
    help:'Try /analyze guide: browser login recovery; dashboard viewer roles; session cookie security; Render sleep timeout; approved notes lookup; integration check quota; email delivery receipt; queue lease recovery; synthetic worker lab; release CI evidence; incident triage ledger; database migration backup; offline regression tests; Docker demo; member consent boundary; security center configuration; Slack history scope.',
    denied:'Project guide is disabled or not authorized in this channel.',
    unavailable:'Project guide unavailable. Readiness or private channel authorization could not be verified.',
    cooldown:'Project guide cooldown: try again in one minute.',
    invalid:'Use /analyze guide followed by a short plain-text project question. Do not include personal details, credentials, links or action instructions.',
    unsupported:'No unambiguous reviewed project source matches. Try /analyze guide help. No answer or action was generated.',
  };
  return {...common,text:Object.hasOwn(messages,result?.status)?messages[result.status]:messages.unavailable};
}
