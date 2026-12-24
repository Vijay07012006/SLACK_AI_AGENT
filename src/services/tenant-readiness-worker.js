// Internal, dormant single-run adapter. No timer, scheduler, API, arbitrary
// evaluator callback or provider client. The trusted caller supplies a scoped
// verified identity and exact run, and must never expose the lease.
import {createTenantDispatchStore} from './tenant-dispatch.js';
const publicStates=new Set(['queued','running','succeeded','failed','cancelled','expired','revoked','uncertain','denied','unavailable','busy','not_due','budget_exhausted','workspace_budget_exhausted','invalid','conflict']);
function sanitized(result){
 if(!publicStates.has(result?.status))return {status:'uncertain'};
 const value={status:result.status};
 for(const k of ['stepIndex','stepAttempt','attemptsUsed'])if(Number.isInteger(result[k])&&result[k]>=0&&result[k]<=6)value[k]=result[k];
 if(result.reason==='tenant_evidence_unavailable')value.reason=result.reason;
 return value;
}
export function createTenantReadinessWorker(pool){
 const store=createTenantDispatchStore(pool);
 return {async runOnce(identity,runId){
  let claim;
  try{
   claim=await store.claim(identity,runId);
   if(claim.status!=='claimed')return sanitized(claim);
   const result=await store.evaluateAndSettle(identity,runId,claim);
   return sanitized(result);
  }catch{
   // No provider action was attempted. On uncertain persistence/transport,
   // never retry automatically. Best-effort terminalize only the exact lease;
   // if that is unavailable a future claim sees expiry and stops uncertain.
   if(claim?.status==='claimed')try{await store.settle(identity,runId,claim,'uncertain');}catch{}
   return {status:'uncertain'};
  }
 }};
}
