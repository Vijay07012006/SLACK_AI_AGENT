import {randomUUID} from 'node:crypto';
import {readIntegrationHistory,normalizeHistory,latestCompleted} from '../dashboard/integration-history.js';

const TABLE='operations_action_executions',MAX_ATTEMPTS=2,LEASE_SECONDS=20;
const jobStates=new Set(['queued','running','recoverable','completed','failed','expired']);
const historyStates=new Set(['none','no_finished','recent','stale']);
const query=(client,text,values=[])=>client.query({text,values,query_timeout:3000});
const validDay=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&value>='2000-01-01'&&value<='9999-12-31'&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
const validToken=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export async function initOperationsExecutions(client){
 // Existing proposal schema is initialized first under the same migration lock.
 await client.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
  proposal_day DATE PRIMARY KEY REFERENCES operations_action_proposals(proposal_day) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'read_only_operational_diagnostic.v1' CHECK(kind='read_only_operational_diagnostic.v1'),
  state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','completed','failed','expired')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 2),
  authorized_at TIMESTAMPTZ NOT NULL,
  authorization_expires_at TIMESTAMPTZ NOT NULL,
  lease_until TIMESTAMPTZ, claim_token UUID,
  finished_at TIMESTAMPTZ,
  history_status TEXT CHECK(history_status IN ('none','no_finished','recent','stale')),
  history_count INTEGER CHECK(history_count BETWEEN 0 AND 20),
  pending_count INTEGER CHECK(pending_count BETWEEN 0 AND 20),
  review_count INTEGER CHECK(review_count BETWEEN 0 AND 20),
  CHECK(authorization_expires_at>authorized_at AND authorization_expires_at<=authorized_at+INTERVAL '24 hours'),
  CHECK((state='running' AND claim_token IS NOT NULL AND lease_until IS NOT NULL AND lease_until<=authorization_expires_at)
    OR (state<>'running' AND claim_token IS NULL AND lease_until IS NULL)),
  CHECK((state IN ('completed','failed','expired') AND finished_at IS NOT NULL) OR (state IN ('queued','running') AND finished_at IS NULL)),
  CHECK((state='completed' AND history_status IS NOT NULL AND history_count IS NOT NULL AND pending_count IS NOT NULL AND review_count IS NOT NULL
     AND pending_count+review_count<=history_count AND ((history_count=0 AND history_status='none') OR (history_count>0 AND history_status<>'none')))
    OR (state<>'completed' AND history_status IS NULL AND history_count IS NULL AND pending_count IS NULL AND review_count IS NULL))
 )`);
}
// Project only fixed status/counts, never claim tokens, raw responses or IDs.
const effectiveState=`CASE WHEN state IN ('queued','running') AND authorization_expires_at<=clock_timestamp() THEN 'expired'
 WHEN state='running' AND lease_until<=clock_timestamp() AND attempts>=${MAX_ATTEMPTS} THEN 'failed'
 WHEN state='running' AND lease_until<=clock_timestamp() THEN 'recoverable' ELSE state END`;
export const executionProjection=`jsonb_build_object('state',${effectiveState},'attempts',attempts,
 'historyStatus',history_status,'historyCount',history_count,'pendingCount',pending_count,'reviewCount',review_count,
 'authorizedAt',to_char(authorized_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
 'finishedAt',CASE WHEN finished_at IS NULL THEN NULL ELSE to_char(finished_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') END)`;
const timestamp=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v)&&Number.isFinite(Date.parse(v));
const count=v=>Number.isInteger(v)&&v>=0&&v<=20;
export function normalizeExecution(value){
 if(value===null||value===undefined)return null;
 if(!jobStates.has(value.state)||!Number.isInteger(value.attempts)||value.attempts<0||value.attempts>2||!timestamp(value.authorizedAt)||(value.finishedAt!==null&&!timestamp(value.finishedAt)))throw Error('Invalid execution status');
 if(value.state==='completed'){
  if(!timestamp(value.finishedAt)||!historyStates.has(value.historyStatus)||!count(value.historyCount)||!count(value.pendingCount)||!count(value.reviewCount)||value.pendingCount+value.reviewCount>value.historyCount)throw Error('Invalid execution evidence');
 }else if([value.historyStatus,value.historyCount,value.pendingCount,value.reviewCount].some(v=>v!==null))throw Error('Invalid execution evidence');
 return {state:value.state,attempts:value.attempts,authorizedAt:value.authorizedAt,finishedAt:value.finishedAt,historyStatus:value.historyStatus,historyCount:value.historyCount,pendingCount:value.pendingCount,reviewCount:value.reviewCount};
}
export function createOperationsExecutionStore(pool){
 return {
  async get(day){
   if(!validDay(day))return null;
   const r=await query(pool,`SELECT ${executionProjection} AS execution FROM ${TABLE} WHERE proposal_day=$1::date`,[day]);
   return normalizeExecution(r.rows[0]?.execution);
  },
  async enqueue(day){
   if(!validDay(day))return false;
   const r=await query(pool,`WITH t AS (SELECT clock_timestamp() AS now)
    INSERT INTO ${TABLE}(proposal_day,authorized_at,authorization_expires_at)
    SELECT p.proposal_day,t.now,p.expires_at FROM operations_action_proposals p,t
    WHERE p.proposal_day=$1::date AND p.state='approved' AND p.expires_at>t.now+INTERVAL '10 seconds'
    ON CONFLICT(proposal_day) DO NOTHING RETURNING proposal_day`,[day]);
   return r.rowCount===1;
  },
  async claim(day,expected){
   if(!validDay(day)||!Number.isInteger(expected)||expected<0||expected>=MAX_ATTEMPTS)return null;
   const token=randomUUID();
   const r=await query(pool,`WITH t AS (SELECT clock_timestamp() AS now)
    UPDATE ${TABLE} j SET state='running',attempts=j.attempts+1,claim_token=$3,
      lease_until=LEAST(t.now+INTERVAL '${LEASE_SECONDS} seconds',j.authorization_expires_at)
    FROM t,operations_action_proposals p
    WHERE j.proposal_day=$1::date AND p.proposal_day=j.proposal_day AND p.state='approved' AND p.expires_at>t.now
      AND j.authorization_expires_at>t.now+INTERVAL '10 seconds' AND j.attempts=$2 AND j.attempts<${MAX_ATTEMPTS}
      AND (j.state='queued' OR (j.state='running' AND j.lease_until<=t.now))
    RETURNING j.attempts`,[day,expected,token]);
   return r.rowCount===1?{day,token,attempts:r.rows[0].attempts}:null;
  },
  async settle(claim,evidence){
   if(!validDay(claim?.day)||!validToken(claim?.token))return false;
   const good=evidence&&historyStates.has(evidence.historyStatus)&&count(evidence.historyCount)&&count(evidence.pendingCount)&&count(evidence.reviewCount)&&evidence.pendingCount+evidence.reviewCount<=evidence.historyCount&&((evidence.historyCount===0)===(evidence.historyStatus==='none'));
   const r=await query(pool,`WITH t AS (SELECT clock_timestamp() AS now)
    UPDATE ${TABLE} SET state=CASE WHEN $3 THEN 'completed' WHEN attempts>=${MAX_ATTEMPTS} THEN 'failed' ELSE 'queued' END,
     finished_at=CASE WHEN $3 OR attempts>=${MAX_ATTEMPTS} THEN t.now ELSE NULL END,
     history_status=$4,history_count=$5,pending_count=$6,review_count=$7,claim_token=NULL,lease_until=NULL
    FROM t WHERE proposal_day=$1::date AND claim_token=$2 AND state='running'
     AND lease_until>t.now AND authorization_expires_at>t.now RETURNING proposal_day`,
    [claim.day,claim.token,!!good,good?evidence.historyStatus:null,good?evidence.historyCount:null,good?evidence.pendingCount:null,good?evidence.reviewCount:null]);
   return r.rowCount===1;
  }
 };
}
function bounded(promise,ms,onLate){
 let timer,expired=false;
 return Promise.race([Promise.resolve(promise).then(value=>{if(expired)onLate?.(value);return value;}),new Promise((_,reject)=>{timer=setTimeout(()=>{expired=true;reject(Error('deadline'));},ms);})]).finally(()=>clearTimeout(timer));
}
// Fixed read-only workflow. The only external system used is the configured DB,
// and only fixed SELECT 1 + existing bounded integration-check projection.
export async function runReadOnlyDiagnostic(pool){
 const deadline=performance.now()+8000,remaining=()=>{const ms=Math.ceil(deadline-performance.now());if(ms<=0)throw Error('deadline');return ms;};
 let client,committed=false;
 try{
  const ms=remaining();client=await bounded(pool.connect(),ms,late=>late.release(true));
  const read=async text=>{const timeout=remaining();return bounded(client.query({text,query_timeout:timeout}),timeout);};
  await read('BEGIN READ ONLY');await read("SET LOCAL statement_timeout='2s'");
  const reachable=await read('SELECT 1 AS reachable');if(reachable.rows?.[0]?.reachable!==1)throw Error('unavailable');
  const history=await readIntegrationHistory({query:async text=>{const result=await read(text);if(!Array.isArray(result?.rows)||result.rows.length>20)throw Error('unavailable');return result;}});
  await read('COMMIT');committed=true;
  const now=Date.now(),rows=normalizeHistory(history,now),latest=latestCompleted(rows);
  return {historyStatus:!rows.length?'none':!latest?'no_finished':now-latest.finished.getTime()>86400000?'stale':'recent',historyCount:rows.length,pendingCount:rows.filter(r=>r.stage==='pending').length,reviewCount:rows.filter(r=>r.stage==='review').length};
 }catch{return null;}
 finally{client?.release(!committed);}
}
export async function executeAuthorizedWorkflow(store,pool,day,expected,{initial=false,stillReady=()=>true}={}){
 // Initial request replay NEVER resumes an existing job. Explicit resume is
 // versioned by expected attempt number and cannot claim a later attempt.
 if(!stillReady())return {status:'unavailable'};
 if(initial&&!await store.enqueue(day)){const prior=await store.get(day);return {status:prior?.state??'conflict'};}
 if(!stillReady())return {status:'queued'};
 const claim=await store.claim(day,expected);
 if(!claim){const prior=await store.get(day);return {status:prior?.state??'conflict'};}
 const result=stillReady()?await runReadOnlyDiagnostic(pool):null;
 await store.settle(claim,result);
 const current=await store.get(day);return {status:current?.state??'unavailable'};
}
