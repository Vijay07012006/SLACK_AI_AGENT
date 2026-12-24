import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createTenantWorkflowStore} from '../src/services/tenant-workflows.js';

test('tenant workflows reject malformed identifiers and definitions without acquiring a connection',async()=>{
 const store=createTenantWorkflowStore({connect:async()=>{throw Error('unexpected connection')}});
 const identity={workspaceId:randomUUID(),principalId:randomUUID()},template=randomUUID(),run=randomUUID();
 for(const bad of [null,{}, {...identity,workspaceId:'fake'}]){
  assert.deepEqual(await store.list(bad),{status:'denied'});
  assert.deepEqual(await store.createTemplate(bad,template,['database']),{status:'denied'});
  assert.deepEqual(await store.propose(bad,run,template,1),{status:'denied'});
 }
 for(const steps of [[],['release_evidence'],['database','database'],['database','external_send'],null]){
  assert.deepEqual(await store.createTemplate(identity,template,steps),{status:'invalid'});
  assert.deepEqual(await store.appendRevision(identity,template,1,steps),{status:'invalid'});
 }
 assert.deepEqual(await store.appendRevision(identity,template,50,['database']),{status:'invalid'});
 assert.deepEqual(await store.propose(identity,'bad',template,1),{status:'invalid'});
 assert.deepEqual(await store.approve(identity,'bad'),{status:'invalid'});
});
