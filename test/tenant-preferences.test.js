import test from 'node:test';
import assert from 'node:assert/strict';
import {createTenantPreferenceStore} from '../src/services/tenant-preferences.js';

test('tenant preference validation refuses invalid IDs, versions, extra fields, and values without acquiring a connection',async()=>{
 const store=createTenantPreferenceStore({connect:async()=>{throw Error('unexpected connection')}});
 const identity={workspaceId:'11111111-1111-4111-8111-111111111111',principalId:'22222222-2222-4222-8222-222222222222'};
 const good={observationMinutes:60,density:'compact'};
 for(const x of [null,{}, {...identity,workspaceId:'fictional'}, {...identity,principalId:'fictional'}]){
  assert.deepEqual(await store.read(x),{status:'denied'});assert.deepEqual(await store.save(x,good,null),{status:'denied'});
 }
 for(const v of [-1,1.5,2147483647,'0',undefined])assert.deepEqual(await store.save(identity,good,v),{status:'invalid'});
 for(const x of [null,{...good,workspaceId:identity.workspaceId},{...good,density:'html'},{...good,observationMinutes:100}])assert.deepEqual(await store.save(identity,x,null),{status:'invalid'});
});
