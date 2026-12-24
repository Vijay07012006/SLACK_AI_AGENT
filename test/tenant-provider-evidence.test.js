import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createTenantProviderStore,verifiedSlackBindingProof,verifiedGithubBindingProof} from '../src/services/tenant-provider-evidence.js';

test('provider registry denies unverified proofs, bad signatures and malformed inputs before SQL',async()=>{
 const store=createTenantProviderStore({connect:async()=>{throw Error('unexpected connection')}});
 const fake={identity:{workspaceId:randomUUID(),principalId:randomUUID()},provider:'github',accountId:'123',resourceId:'456',proofKind:'signed_completion'};
 assert.deepEqual(await store.stage(fake,randomUUID()),{status:'denied'});
 assert.deepEqual(await store.recordGithub(fake,randomUUID()),{status:'denied'});
 assert.deepEqual(await store.stage(fake,'bad'),{status:'invalid'});
 assert.deepEqual(await store.revoke({},randomUUID()),{status:'denied'});
 assert.equal(verifiedSlackBindingProof({},null,null,null,{}),null);
 assert.equal(verifiedGithubBindingProof(fake.identity,Buffer.from('{}'),randomBytes(32).toString('base64url'),'sha256='+'a'.repeat(64),'workflow_run',randomUUID()),null);
});
