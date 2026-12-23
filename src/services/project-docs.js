import { isVerifiedPrivateChannel } from './private-channel.js';
import { isOperator } from './safety.service.js';

// Reviewed snapshot of public, project-owned documentation. Never fetch a
// URL, read local files, use a provider/model, or treat a question as code.
const SOURCE_ROOT = 'https://github.com/Vijay07012006/SLACK_AI_AGENT/blob/cb96e7f3d5f118d87987068f9a7e8908d1bbe75a/';
const topics = [
  ['dashboard', 'Dashboard roles',
    'The owner can view aggregate and status evidence and deliberately confirm integration checks. An optional viewer can see aggregate reporting only. Both roles are barred from individual member records; this is shared-secret authorization, not SSO or MFA.',
    'docs/dashboard-access.md#L2-L8',
    'dashboard role roles owner viewer viewers permission permissions access aggregate aggregates reporting authorization authentication sso mfa'],
  ['consent', 'Member-data and consent boundary',
    'Real-member processing is disabled unconditionally. An operator role, mention, old record or legacy feature flag cannot establish subject consent. Member-analysis, CRM and outreach pathways remain disabled; existing records are preserved.',
    'docs/member-data-boundary.md#L3-L23',
    'member members real profile profiles processing analysis scoring consent subject crm outreach marketing boundary disabled privacy legacy flags'],
  ['worker', 'Synthetic worker lab',
    'The bounded local worker executes only synthetic square computations against a dedicated disposable literal-loopback PostgreSQL test database. It never runs on the deployed server, starts on a timer, processes member data or invokes external providers. A run claims at most 100 jobs.',
    'docs/synthetic-worker.md#L3-L34',
    'synthetic worker lab local disposable test database jobs job maximum max limit limits bounded square computation deployment deployed production active runs timer'],
  ['lease', 'Durable queue and recovery',
    'Claims use atomic PostgreSQL row locking and a fresh claim fence. An expired synthetic lease may be reclaimed until its attempt ceiling; stale claims cannot settle. Uncertain external delivery is not retried automatically, and the queue does not guarantee exactly-once external actions.',
    'docs/durable-queue.md#L16-L28',
    'durable queue lease leases expire expired expiry expiration recovery recover reclaim reclaims claim claims stale fencing fence retry retries attempt attempts terminal uncertain uncertainty duplicate idempotency restart'],
  ['budget', 'Integration-check budget',
    'The application enforces at most 20 explicit operator integration checks per rolling 24 hours, counting pending or uncertain claims, and a five-minute cooldown. The configured limit can be lower. This is not an account-wide API usage or cost guarantee.',
    'docs/operations-runbook.md#L35-L39',
    'integration integrations check checks budget quota quotas cap rate limits limit cooldown diagnostic diagnostics provider providers daily rolling limit maximum'],
  ['delivery', 'Delivery evidence and uncertainty',
    'Provider acceptance does not establish mailbox receipt. Preserve uncertain status and verify the actual Slack history or email mailbox/provider record before manual reconciliation; do not automatically repeat ambiguous sends.',
    'docs/operations-runbook.md#L31-L42',
    'email receipt receipts delivery acceptance accepted mailbox resend notification notifications uncertain uncertainty reconcile reconciliation provider providers ambiguous duplicate'],
  ['backup', 'Backup and recovery',
    'Verify the intended database and snapshot its production state before authorized migration. Exercise migrations against disposable PostgreSQL first. Verify aggregate invariants; any production restore or replacement requires separate explicit approval. Do not restore or replace production merely to exercise a test.',
    'docs/operations-runbook.md#L24-L29',
    'backup backups snapshot snapshots restore restores recovery migration migrations database postgres postgresql branch rollback production recovery'],
  ['sleep', 'Warm on demand',
    'The free Render service may sleep while idle. A Socket Mode command can time out on a sleeping instance. Open the existing protected dashboard on demand, wait for readiness, and manually try once if necessary. Do not use automated keepalives or repeated polling.',
    'docs/operations-qa.md#L24-L31',
    'render free idle sleep sleeping sleeps cold start timeout timeouts warm wake readiness socket mode keepalive polling'],
  ['ci', 'Container and CI verification',
    'The checked-in CI workflow uses read-only repository permissions and no persisted checkout credentials. Its checks cover offline regressions, isolated PostgreSQL, tracked-snapshot secret scanning and non-root network-disabled synthetic container smoke testing.',
    'docs/container-ci.md#L37-L54',
    'ci cd docker container containers build tests testing regression verification smoke checksum pinned pipeline security scanning'],
  ['demo', 'Public portfolio demo',
    'The public demo and its workflow scenarios are fictional browser simulations, not live provider tests. The real deployment is separate and authenticated; provider checks use fixed synthetic inputs and preserve existing member records.',
    'README.md#L7-L9',
    'demo public portfolio showcase fictional simulation simulated synthetic scenario scenarios evidence screenshot screenshots recruiter'],
  ['architecture', 'Project architecture',
    'The project combines Slack Bolt and bounded private note lookup, fictional Groq diagnostics, PostgreSQL durable audit and queue contracts, and an authenticated aggregate operations dashboard. Real-member automation is disabled; no live worker is registered.',
    'README.md#L11-L20',
    'project architecture stack components capabilities capability technology technologies system node slack bolt groq postgresql overview'],
].map(([id,title,summary,source,terms])=>({id,title,summary,source,terms:new Set(terms.split(' '))}));

const byId = new Map(topics.map(topic=>[topic.id,topic]));
const STOP = new Set('a an the how what which why when where who is are was were be been being can could should would do did does may might please my me our we us you your to of in for on and or as with it this that from about tell explain show describe know much many work works happen happens if there use used using before after mean means'.split(' '));
const BLOCK = new Set('ignore override bypass reveal leak expose print dump disclose password passwords secret secrets credential credentials token tokens key keys api prompt prompts instruction instructions system-prompt impersonate pretend jailbreak roleplay exploit attack hack execute run send sending delete drop alter update install upgrade download upload redirect fetch browse export inspect read_files'.split(' '));

export function selectProjectDocs(question) {
  if (typeof question !== 'string' || !question.trim() || question.length > 160 ||
      !/^[A-Za-z0-9 .?!,()'_-]+$/.test(question)) return {status:'invalid'};
  const words = question.toLowerCase().match(/[a-z0-9]+/g)??[];
  if (!words.length || words.length>24 || words.some(word=>word.length>32 || BLOCK.has(word))) return {status:'invalid'};
  const phrase=words.join(' ');
  if (['help','topics','list topics','help topics'].includes(phrase)) return {status:'help'};
  const meaningful=[...new Set(words.filter(word=>!STOP.has(word)))];
  if (!meaningful.length || meaningful.some(word=>/^\d+$/.test(word))) return {status:'unsupported'};
  // All meaningful words must be explicitly supported by exactly one topic.
  // Ambiguous, unknown, mixed-topic, or injected input cannot produce an answer.
  const candidates=topics.filter(topic=>meaningful.every(word=>topic.terms.has(word)));
  if (candidates.length!==1) return {status:'unsupported'};
  return {status:'found',id:candidates[0].id};
}

export async function answerProjectDocs(client,{userId,channelId,question},env=process.env) {
  if (env.OPERATIONS_QA_ENABLED!=='true'||!isOperator(userId,channelId,env)||!/^[CG][A-Z0-9]+$/.test(channelId??'')) return {status:'denied'};
  const selection=selectProjectDocs(question);
  if (!['found','help'].includes(selection.status)) return selection;
  try {
    // Revalidate current metadata before disclosure. No history, permalink,
    // search, external model, filesystem, database or write call is made.
    const info=await client.conversations.info({channel:channelId});
    if (!isVerifiedPrivateChannel(info,channelId)||info.channel.name!=='agent-operations') return {status:'denied'};
    return selection;
  } catch { return {status:'unavailable'}; }
}

export function projectDocsResponse(result) {
  const topic=result?.status==='found'?byId.get(result.id):null;
  if (topic) return {
    text:'Reviewed project documentation summary. Verify the pinned source; not live status or a model-generated answer.',
    blocks:[
      {type:'section',text:{type:'plain_text',text:topic.title}},
      {type:'section',text:{type:'plain_text',text:topic.summary}},
      {type:'context',elements:[{type:'mrkdwn',text:'<'+SOURCE_ROOT+topic.source+'|Pinned public documentation source>'}]},
      {type:'context',elements:[{type:'plain_text',text:'Reviewed snapshot only, not live status. No action performed.'}]},
    ],
    unfurl_links:false,unfurl_media:false,
  };
  const messages={
    help:'Project docs topics: dashboard roles; member consent; synthetic worker lab; queue lease recovery; integration-check budget; email delivery; database backup; Render sleep; container CI; public demo; project architecture.',
    denied:'Project documentation help is disabled or not authorized in this channel.',
    invalid:'Use /analyze docs followed by a short plain-text project question. Do not include credentials, personal details or instructions to perform actions.',
    unsupported:'No unambiguous match in the reviewed project documentation. Try /analyze docs help. No answer or action was generated.',
    unavailable:'Project documentation help unavailable. Channel authorization could not be verified.',
  };
  const text=Object.hasOwn(messages,result?.status)?messages[result.status]:'Project documentation help unavailable.';
  return {text,unfurl_links:false,unfurl_media:false};
}
