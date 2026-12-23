import {observeOwnerMutation} from './observability.js';
import {hasDuplicateHeader} from './safety.service.js';
import {initOperationsExecutions,executionProjection,normalizeExecution,createOperationsExecutionStore,executeAuthorizedWorkflow} from './operations-executions.js';

const TABLE='operations_action_proposals';
const DAY="(clock_timestamp() AT TIME ZONE 'UTC')::date";
const states=new Set(['pending','approved','rejected','expired']);
export function validActionDay(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
 const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value&&value>='2000-01-01'&&value<='9999-12-31';
}
export async function initOperationsActions(client){
 await client.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
  proposal_day DATE PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'future_integration_check' CHECK(kind='future_integration_check'),
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','approved','rejected','expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp()+INTERVAL '24 hours'),
  decided_at TIMESTAMPTZ,
  CHECK(proposal_day=(created_at AT TIME ZONE 'UTC')::date),
  CHECK(expires_at>=created_at AND expires_at<=created_at+INTERVAL '24 hours'+INTERVAL '1 second'),
  CHECK((state IN ('approved','rejected') AND decided_at IS NOT NULL AND decided_at>=created_at AND decided_at<expires_at)
     OR (state IN ('pending','expired') AND decided_at IS NULL))
 )`);
 // Expired pending rows become terminal on next explicit mutation. The partial
 // index provides an independent database fence against two pending plans.
 await client.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_operations_action_single_pending ON ${TABLE} ((1)) WHERE state='pending'`);
 await initOperationsExecutions(client);
}
const query=(client,text,values=[])=>client.query({text,values,query_timeout:3000});
const currentState="CASE WHEN state='pending' AND expires_at<=clock_timestamp() THEN 'expired' ELSE state END";
const projection=`to_char(proposal_day,'YYYY-MM-DD') AS day,${currentState} AS state,
 to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "createdAt",
 to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "expiresAt"`;
const validTimestamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)&&Number.isFinite(Date.parse(value));
function normalizeRow(row){
 if(!validActionDay(row?.day)||!states.has(row?.state)||!validTimestamp(row?.createdAt)||!validTimestamp(row?.expiresAt))throw Error('Invalid action status');
 return {day:row.day,state:row.state,createdAt:row.createdAt,expiresAt:row.expiresAt,executionEligible:row.executionEligible===true,execution:normalizeExecution(row.execution)};
}
export function createOperationsActionStore(pool){
 async function transaction(work){
  const client=await pool.connect();let committed=false;
  try{
   await query(client,'BEGIN');
   await query(client,"SET LOCAL statement_timeout='3s'");
   await query(client,"SET LOCAL lock_timeout='2s'");
   await query(client,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-ops-action-center-v1'))");
   // New table only; no production member/CRM/diagnostic history changes.
   await query(client,`DELETE FROM ${TABLE} WHERE proposal_day<${DAY}-29`);
   await query(client,`UPDATE ${TABLE} SET state='expired' WHERE state='pending' AND expires_at<=clock_timestamp()`);
   const result=await work(client);
   await query(client,'COMMIT');committed=true;
   return result;
  }finally{if(!committed)try{await query(client,'ROLLBACK');}catch{}client.release(committed?undefined:true);}
 }
 return {
  async list(){
   const q=await query(pool,`SELECT to_char(${DAY},'YYYY-MM-DD') AS today,
    COALESCE((SELECT jsonb_agg(p ORDER BY p.day DESC) FROM (
     SELECT ${projection},(p.state='approved' AND p.expires_at>clock_timestamp()+INTERVAL '10 seconds') AS "executionEligible",
     (SELECT ${executionProjection} FROM operations_action_executions WHERE proposal_day=p.proposal_day) AS execution FROM ${TABLE} p WHERE proposal_day>=${DAY}-29 ORDER BY proposal_day DESC LIMIT 30
    ) p),'[]'::jsonb) AS proposals`);
   const row=q.rows[0];if(!validActionDay(row?.today)||!Array.isArray(row.proposals)||row.proposals.length>30)throw Error('Action status unavailable');
   return {today:row.today,proposals:row.proposals.map(normalizeRow)};
  },
  async propose(day){
   if(!validActionDay(day))return {state:'invalid'};
   return transaction(async client=>{
    // Time sampled once per statement avoids a UTC midnight mismatch.
    const result=await query(client,`WITH t AS (SELECT clock_timestamp() AS now)
     INSERT INTO ${TABLE}(proposal_day,created_at,expires_at)
     SELECT $1::date,t.now,t.now+INTERVAL '24 hours' FROM t
     WHERE $1::date=(t.now AT TIME ZONE 'UTC')::date
       AND NOT EXISTS (SELECT 1 FROM ${TABLE} WHERE state='pending')
     ON CONFLICT(proposal_day) DO NOTHING RETURNING state`,[day]);
    if(result.rowCount===1)return {state:'pending'};
    const prior=await query(client,`SELECT ${currentState} AS state FROM ${TABLE} WHERE proposal_day=$1::date`,[day]);
    return {state:states.has(prior.rows[0]?.state)?prior.rows[0].state:'conflict'};
   });
  },
  async decide(day,decision){
   if(!validActionDay(day)||!['approved','rejected'].includes(decision))return {state:'invalid'};
   return transaction(async client=>{
    const result=await query(client,`WITH t AS (SELECT clock_timestamp() AS now)
      UPDATE ${TABLE} SET state=$2,decided_at=t.now FROM t
      WHERE proposal_day=$1::date AND state='pending' AND expires_at>t.now RETURNING state`,[day,decision]);
    if(result.rowCount===1)return {state:decision};
    const prior=await query(client,`SELECT ${currentState} AS state FROM ${TABLE} WHERE proposal_day=$1::date`,[day]);
    return {state:prior.rows[0]?.state===decision?decision:prior.rows[0]?.state==='expired'?'expired':'conflict'};
   });
  }
 };
}
const isSessionOwner=req=>req.dashboardSession===true&&req.dashboardRole==='owner';
export function registerOperationsActions(app,agent,auth,originGuard){
 const store=agent.operationsActionStore??createOperationsActionStore(agent.pool);
 const executions=agent.operationsExecutionStore??createOperationsExecutionStore(agent.pool);
 const ready=()=>agent.ready===true&&agent.stopping!==true&&agent.readOnly===false;
 const deny=(req,res,next)=>{if(!isSessionOwner(req))return res.sendStatus(403);if(!ready())return res.status(503).json({status:'unavailable'});next();};
 // No body/query is used by any action. Fixed path and UTC date are the only
 // inputs; header gate applies even when the browser auto-sends cookies.
 const mutate=(req,res,next)=>{
  if(req.get('x-agent-action')!=='review'||hasDuplicateHeader(req,'x-agent-action')||
    req.get('transfer-encoding')!==undefined||(req.get('content-length')!==undefined&&req.get('content-length')!=='0')||
    Object.keys(req.query??{}).length!==0)return res.sendStatus(403);
  if(!validActionDay(req.params.day)||(!['propose','approve','reject'].includes(req.params.operation)))return res.status(400).json({status:'invalid'});
  next();
 };
 // Separate route/header/confirmation from proposal review. No body, query,
 // provider name, destination or job selection beyond fixed plan/attempt.
 let executionInFlight=false,lastExecution=-Infinity;
 const executionGate=(req,res,next)=>{
  if(req.get('x-agent-execution')!=='confirm-read-only'||hasDuplicateHeader(req,'x-agent-execution')||
    req.get('transfer-encoding')!==undefined||(req.get('content-length')!==undefined&&req.get('content-length')!=='0')||
    Object.keys(req.query??{}).length!==0)return res.sendStatus(403);
  if(!validActionDay(req.params.day)||(req.params.attempt!==undefined&&!['0','1'].includes(req.params.attempt)))return res.status(400).json({status:'invalid'});
  next();
 };
 const execute=async(req,res)=>{
  const now=performance.now();if(executionInFlight||now-lastExecution<1000)return res.status(429).json({status:'cooldown'});
  executionInFlight=true;lastExecution=now;
  try{
   const initial=req.params.attempt===undefined;
   const result=await executeAuthorizedWorkflow(executions,agent.pool,req.params.day,initial?0:Number(req.params.attempt),{initial,stillReady:ready});
   const status=result?.status;
   return res.status(status==='conflict'||status==='expired'?409:status==='unavailable'?503:200).json({status:['queued','running','recoverable','completed','failed','expired','conflict'].includes(status)?status:'unavailable'});
  }catch{return res.status(503).json({status:'unavailable'});}
  finally{executionInFlight=false;}
 };
 app.post('/ops/executions/:day/execute',originGuard,auth,deny,executionGate,observeOwnerMutation(agent,'workflow_execution'),execute);
 app.post('/ops/executions/:day/resume/:attempt',originGuard,auth,deny,executionGate,observeOwnerMutation(agent,'workflow_execution'),execute);
 let inFlight=false,last=-Infinity;
 app.get('/ops/actions',auth,deny,async(req,res)=>{
  if(Object.keys(req.query??{}).length!==0)return res.status(400).json({status:'invalid'});
  try{return res.json(await store.list());}catch{return res.status(503).json({status:'unavailable'});}
 });
 app.post('/ops/actions/:day/:operation',originGuard,auth,deny,mutate,observeOwnerMutation(agent,'proposal_review'),async(req,res)=>{
  const now=performance.now();if(inFlight||now-last<1000)return res.status(429).json({status:'cooldown'});
  inFlight=true;last=now;
  try{
   const {day,operation}=req.params;
   const result=operation==='propose'?await store.propose(day):await store.decide(day,operation==='approve'?'approved':'rejected');
   const state=result?.state;
   return res.status(states.has(state)&&state!=='expired'?200:state==='expired'||state==='conflict'?409:400).json({status:states.has(state)||state==='conflict'?state:'invalid'});
  }catch{return res.status(503).json({status:'unavailable'});}
  finally{inFlight=false;}
 });
}
