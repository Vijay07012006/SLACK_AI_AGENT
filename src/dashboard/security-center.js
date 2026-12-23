// Owner-only status projection and presentation. No provider requests, database
// reads, raw configuration values, identities or credentials are returned.
import {escapeHTML as h,dashboardCredentials,parseIds} from '../services/safety.service.js';
import {dashboardOrigin} from '../services/dashboard-http-auth.js';
import {dailyCheckLimit} from '../services/production-check.js';
import {INTEGRATION_HISTORY_LIMIT,PROVIDERS,providerState,providerBadge} from './integration-history.js';

const evidenceFreshMs=24*60*60*1000; // Display freshness, not an SLA or retry trigger.
const present=value=>typeof value==='string'&&value.trim()!=='';
const inputs=(values,{optional=false}={})=>values.every(present)?'configured':optional&&!values.some(present)?'not_configured':'incomplete';

// Called in the owner branch only, after the existing read-only transaction
// succeeds. The returned object contains a closed vocabulary, never raw env.
export function buildSecurityCenterStatus(agent,env=process.env,{dashboardReadSucceeded=false}={}){
 const credentials=dashboardCredentials(env);
 const slackInputs=inputs([env.SLACK_BOT_TOKEN,env.SLACK_SIGNING_SECRET,env.SLACK_APP_TOKEN,env.SLACK_PRIVATE_CHANNEL_ID,env.SLACK_OPERATOR_IDS]);
 const slack=slackInputs==='configured'&&/^[CG][A-Z0-9]+$/.test(env.SLACK_PRIVATE_CHANNEL_ID)&&parseIds(env.SLACK_OPERATOR_IDS).size>0?'configured':'incomplete';
 const sheetsInputs=inputs([env.GOOGLE_CREDENTIALS,env.GOOGLE_SHEET_ID],{optional:true});
 const limit=dailyCheckLimit(env);
 return Object.freeze({
  database:inputs([env.DATABASE_URI]),
  groq:inputs([env.GROQ_API_KEY]),
  slack,
  sheets:sheetsInputs==='configured'&&!agent?.sheetsAuth?'incomplete':sheetsInputs,
  email:inputs([env.RESEND_API_KEY,env.ALERT_EMAIL_FROM,env.ALERT_EMAIL_TO],{optional:true}),
  browserOrigin:dashboardOrigin(env)?'configured':'incomplete',
  viewerAccess:credentials.viewer?'configured':'not_configured',
  budget:limit===null?'incomplete':limit===0?'disabled':'configured',
  rollout:agent?.readOnly===true?'read_only':agent?.readOnly===false?'manual':'unknown',
  operationalNotes:env.OPERATIONS_QA_ENABLED==='true'?'configured':'disabled',
  dashboardRead:dashboardReadSucceeded===true?'observed':'unknown',
  readiness:agent?.ready===true&&agent?.stopping!==true?'reported_ready':'not_verified',
  socket:agent?.slackConnected===true?'observed':'not_verified',
  privateChannel:agent?.privateChannelVerified===true?'observed':'not_verified'
 });
}

const labelMap={
 configured:['Configured','neutral'],
 not_configured:['Not configured','neutral'],
 incomplete:['Needs configuration','caution'],
 disabled:['Disabled','neutral'],
 observed:['Recorded','success'],
 reported_ready:['Ready reported','success'],
 not_verified:['Not verified','caution'],
 read_only:['Read-only rollout','neutral'],
 manual:['Manual operations','neutral'],
 unknown:['Unknown','caution']
};
function statusBadge(value){
 const [label,tone]=typeof value==='string'&&Object.hasOwn(labelMap,value)?labelMap[value]:labelMap.unknown;
 return `<strong class="check-badge" data-tone="${tone}">${label}</strong>`;
}
const configRows=[
 ['database','Database connection settings','Host-side connection configuration.'],
 ['groq','Groq inference key','Presence only; no inference request.'],
 ['slack','Slack socket and operator settings','Required socket inputs, channel and operator format.'],
 ['sheets','Google Sheets settings','Inputs present and local service-account client initialized.'],
 ['email','Email sender and recipient settings','Presence only; no delivery or domain verification.'],
 ['browserOrigin','Browser sign-in origin','Valid HTTPS origin configuration, not a sign-in attempt.'],
 ['viewerAccess','Optional viewer access','Viewer can see aggregates only. An absent viewer is valid.'],
 ['budget','Integration-check budget','Configured gate only; remaining requests are not calculated.'],
 ['operationalNotes','Private operational note lookup','Feature flag only; private channel/operator checks still apply.']
];
const observedRows=[
 ['dashboardRead','Dashboard database read','Recorded only after this request completes the existing read-only transaction.'],
 ['readiness','App readiness flag','In-memory flag at page render; not a fresh probe.'],
 ['socket','Slack socket observation','Last known startup connection state; not current provider health.'],
 ['privateChannel','Private channel observation','Last known startup verification; not a new channel query.'],
 ['rollout','Operational mode','Read-only or manual mode; member workflows remain denied.']
];

const providerAdvice={
 database:'Check the existing database connection settings and redacted host logs.',
 groq:'Check the configured inference provider and limits; only fictional test input is permitted.',
 sheets:'Check the configured service-account access and spreadsheet metadata; do not create production CRM records.',
 privateChannel:'Verify only the explicitly configured private operations channel and operator authorization.',
 slack:'Inspect the actual Slack receipt and authorized destination before any repeat request.',
 email:'Inspect the configured recipient inbox and provider receipt before any repeat request.'
};
const dateFormat=new Intl.DateTimeFormat('en-IN',{timeZone:'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'});
function validDate(value,now){return value instanceof Date&&Number.isFinite(value.getTime())&&value.getTime()<=now;}
const historyStage=row=>['completed','pending','review'].includes(row?.stage)?row.stage:'review';
function displayHistory(history,available,now){
 const rows=available&&Array.isArray(history)?history.slice(0,INTEGRATION_HISTORY_LIMIT):[];
 const pending=rows.filter(row=>historyStage(row)==='pending').length;
 const recorded=rows.filter(row=>historyStage(row)==='completed').length;
 const review=rows.length-pending-recorded;
 const latest=rows.filter(row=>validDate(row?.started,now)&&validDate(row?.finished,now)&&row.finished>=row.started).sort((a,b)=>b.finished.getTime()-a.finished.getTime())[0]??null;
 const freshness=latest===null?'No completed evidence':now-latest.finished.getTime()>evidenceFreshMs?'Older than 24 hours':'Within 24 hours';
 const tone=latest&&now-latest.finished.getTime()<=evidenceFreshMs?'neutral':'caution';
 const newest=rows[0]?historyStage(rows[0]):null;
 const newestLabel={pending:'Latest claim pending',completed:'Latest claim recorded · receipts unchecked',review:'Latest claim needs review'}[newest]??'No claim evidence';
 const known=latest?PROVIDERS.map(([key,name])=>({key,name,state:providerState(key,latest.results?.[key])})):null;
 const failed=known?.filter(p=>p.state==='failed').length??null;
 const unresolved=known?.filter(p=>!['passed','verified','accepted','failed'].includes(p.state)).length??null;
 const providerRows=latest?`<ul class="security-provider-list" aria-label="Latest recorded provider outcomes">${known.map(p=>`<li><div><strong>${p.name}</strong>${providerBadge(p.key,p.state)}</div>${!['passed','verified','accepted'].includes(p.state)?`<p>${providerAdvice[p.key]}</p>`:''}</li>`).join('')}</ul>`:'<p class="muted">No provider outcome is asserted without completed evidence.</p>';
 return `<article class="security-card"><h3>Durable diagnostic evidence</h3><p class="muted">${available?'Latest 20 claims at most; not a complete audit or quota balance.':'History unavailable in this rollout; no evidence query or provider request was made for this section.'}</p>
  <div class="security-history-counts"><div><span>Recorded*</span><strong>${available?recorded:'—'}</strong></div><div><span>Pending claims</span><strong>${available?pending:'—'}</strong></div><div><span>Need review</span><strong>${available?review:'—'}</strong></div></div>
  <p class="security-history-note">*Recorded claims do not confirm recipient receipts.</p>
  <div class="security-freshness"><strong>${newestLabel}</strong><span class="check-badge" data-tone="${tone}">${freshness}</span><p>${latest?'Most recent finish: '+h(dateFormat.format(latest.finished))+' IST':'No verified finish timestamp available.'}</p></div>
  <p class="security-history-note">${latest?`Latest finished claim: ${failed} reported failure${failed===1?'':'s'}; ${unresolved} uncertain, unconfigured or unreported outcome${unresolved===1?'':'s'}.`:'Failure summary is unknown.'} The 24-hour display threshold is not live health evidence.</p>
  ${providerRows}
 </article>`;
}
const renderStatusRows=(rows,status)=>`<ul class="security-status-list">${rows.map(([key,label,detail])=>`<li><div><strong>${label}</strong><p>${detail}</p></div>${statusBadge(status?.[key])}</li>`).join('')}</ul>`;
export function renderSecurityCenter({status,history,historyAvailable=false,now=Date.now()}={}){
 const safeNow=Number.isFinite(now)?now:Date.now();
 const needsConfiguration=configRows.some(([key])=>status?.[key]==='incomplete');
 return `<section class="panel security-center" id="security-center" aria-label="Security and reliability center">
  <div class="panel-head"><div><p class="eyebrow">OWNER · SECURITY &amp; RELIABILITY</p><h2>Security &amp; reliability center</h2><p class="muted">Enforced release controls, status-only configuration and existing diagnostic evidence. Read-only; no new scan, provider call or notification.</p></div><span class="tag">Owner-only</span></div>
  <article class="security-boundary"><div><p class="eyebrow">ENFORCED RELEASE BOUNDARY</p><h3>Real-member workflows denied</h3><p>No runtime flag or operator role can grant member consent. Real member lookup, automatic analysis, CRM writes, outreach, reminders and digests are disabled. Existing records remain retained; a consent registry is not implemented.</p></div><span class="check-badge" data-tone="success">Enforced in code</span></article>
  <div class="security-guard-grid"><div><strong>Access separation</strong><p>Owner-only operational details; viewer aggregate access only.</p></div><div><strong>Controlled diagnostics</strong><p>Fixed fictional inputs and an explicit owner action elsewhere. Five-minute durable claim cooldown and bounded app budget (maximum 20 per rolling day).</p></div><div><strong>Minimal data</strong><p>No keys, lengths, identities, destinations, host IDs, raw errors or provider payloads in this center.</p></div></div>
  <div class="security-center-grid">
   <article class="security-card"><h3>Configuration readiness</h3><p class="muted">Local inputs and validation only. “Configured” never means provider credentials work.</p>${renderStatusRows(configRows,status)}</article>
   <article class="security-card"><h3>Recorded runtime observations</h3><p class="muted">Existing request and in-memory observations, not additional checks.</p>${renderStatusRows(observedRows,status)}</article>
   ${displayHistory(history,historyAvailable===true,safeNow)}
  </div>
  <div class="security-next"><h3>Recommended next steps</h3><ul><li>Keep the denied real-member paths disabled until a separately approved purpose-specific workflow is implemented and verified.</li><li>${needsConfiguration?'Review only the items marked “Needs configuration” privately in the hosting/provider settings.':'Review configuration readiness privately if any integration changes.'} Never paste credentials here.</li><li>Inspect pending, failed, uncertain or stale diagnostic evidence and actual receipts before considering a new explicitly approved test. This center cannot resend or change a record.</li></ul></div>
 </section>`;
}
