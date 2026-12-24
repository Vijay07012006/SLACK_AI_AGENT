import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createTenantDispatchStore} from '../src/services/tenant-dispatch.js';
import {createTenantReadinessWorker} from '../src/services/tenant-readiness-worker.js';
test('dispatch rejects malformed scope, run and lease before database access',async()=>{
 const store=createTenantDispatchStore({connect(){throw Error('must not connect');}}),run=randomUUID(),who={workspaceId:randomUUID(),principalId:randomUUID()};
 assert.deepEqual(await store.claim({},run),{status:'denied'});
 assert.deepEqual(await store.enqueue(who,'invalid'),{status:'denied'});
 for(const [claim,outcome] of [[{},'passed'],[{lease:'invalid',version:1},'passed'],[{lease:'a'.repeat(43),version:1},'external_write'],[{lease:'a'.repeat(43),version:'1'},'passed']])assert.deepEqual(await store.settle(who,run,claim,outcome),{status:'invalid'});
});

test('fixed readiness adapter rejects invalid scope and lease before a database/evaluator call',async()=>{
 let calls=0;const pool={connect(){calls++;throw Error('private fixture error');}};
 const worker=createTenantReadinessWorker(pool),store=createTenantDispatchStore(pool),run=randomUUID(),who={workspaceId:randomUUID(),principalId:randomUUID()};
 assert.deepEqual(await worker.runOnce({},run),{status:'denied'});
 assert.deepEqual(await worker.runOnce(who,'bad'),{status:'denied'});
 assert.deepEqual(await store.evaluateAndSettle(who,run,{lease:'fake',version:0}),{status:'invalid'});
 assert.equal(calls,0);
 assert.deepEqual(await worker.runOnce(who,run),{status:'uncertain'});
 assert.equal(calls,1);
});
