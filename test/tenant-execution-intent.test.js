import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {validExecutionIntent,createTenantExecutionIntentStore} from '../src/services/tenant-execution-intents.js';
test('execution intent requires exact revision, explicit confirmation and bounded date shape before DB access',async()=>{
 const valid={runId:randomUUID(),templateId:randomUUID(),revision:1,scheduledAt:null,confirm:true};
 assert.equal(validExecutionIntent(valid),true);
 assert.equal(validExecutionIntent({...valid,scheduledAt:'2026-12-24T12:00:00.000Z'}),true);
 const pool={connect(){throw Error('Unexpected connection');}},store=createTenantExecutionIntentStore(pool),actor={workspaceId:randomUUID(),principalId:randomUUID()};
 for(const x of [{...valid,confirm:false},{...valid,revision:51},{...valid,scheduledAt:'2026-12-24'},{...valid,workspaceId:randomUUID()},{...valid,runId:'wrong'}]){
  assert.equal(!!validExecutionIntent(x),false);assert.deepEqual(await store.confirm(actor,x),{status:'invalid'});
 }
 assert.deepEqual(await store.confirm({},valid),{status:'denied'});
});
