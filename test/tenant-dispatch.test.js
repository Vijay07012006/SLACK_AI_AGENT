import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createTenantDispatchStore} from '../src/services/tenant-dispatch.js';
test('dispatch rejects malformed scope, run and lease before database access',async()=>{
 const store=createTenantDispatchStore({connect(){throw Error('must not connect');}}),run=randomUUID(),who={workspaceId:randomUUID(),principalId:randomUUID()};
 assert.deepEqual(await store.claim({},run),{status:'denied'});
 assert.deepEqual(await store.enqueue(who,'invalid'),{status:'denied'});
 for(const [claim,outcome] of [[{},'passed'],[{lease:'invalid',version:1},'passed'],[{lease:'a'.repeat(43),version:1},'external_write'],[{lease:'a'.repeat(43),version:'1'},'passed']])assert.deepEqual(await store.settle(who,run,claim,outcome),{status:'invalid'});
});
