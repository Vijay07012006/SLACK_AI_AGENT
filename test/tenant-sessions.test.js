import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {createTenantSessionStore} from '../src/services/tenant-sessions.js';

test('malformed or unbranded identity and credentials fail before database acquisition',async()=>{
 const store=createTenantSessionStore({connect:async()=>{throw Error('unexpected connection')}});
 const raw=randomBytes(32).toString('base64url');
 for(const identity of [null,{}, {workspaceId:'11111111-1111-4111-8111-111111111111',principalId:'22222222-2222-4222-8222-222222222222'}]){
  assert.deepEqual(await store.issueChallenge(identity,raw),{status:'denied'});
 }
 for(const invalid of [null,'',123,'a'.repeat(44),'a'.repeat(42)]){
  assert.deepEqual(await store.exchange(invalid,raw),{status:'denied'});
  assert.deepEqual(await store.exchange(raw,invalid),{status:'denied'});
  assert.deepEqual(await store.resolve(invalid),{status:'denied'});
  assert.deepEqual(await store.revoke(invalid),{status:'denied'});
 }
});
