import assert from 'node:assert/strict';
import test from 'node:test';
import {roleAllows,createTenantAccessStore} from '../src/services/tenant-access.js';
test('tenant permission matrix is least privilege, with owner-only approval',()=>{
 const matrix={
  owner:['workspace.read','membership.manage','integration.manage','workflow.design','workflow.request','workflow.approve','run.read'],
  admin:['workspace.read','integration.manage','workflow.design','workflow.request','run.read'],
  operator:['workspace.read','workflow.request','run.read'],
  viewer:['workspace.read','run.read'],
 };
 const actions=[...new Set(Object.values(matrix).flat()),'deployment.execute','secret.read','workflow.execute','constructor','toString','*',''];
 for(const [role,allowed] of Object.entries(matrix))for(const permission of actions)assert.equal(roleAllows(role,permission),allowed.includes(permission));
 for(const role of [null,undefined,'OWNER','constructor','__proto__','toString',{},['owner']])assert.equal(roleAllows(role,'workspace.read'),false);
});
test('invalid tenant context and unknown permissions are denied before any SQL',async()=>{
 const store=createTenantAccessStore({connect(){throw Error('Unexpected connection');}});
 const id='fa000000-0000-4000-8000-000000000001';
 for(const bad of [null,undefined,'',{},[id],'owner','FA000000-0000-4000-8000-000000000001',id+'\n']){
  assert.deepEqual(await store.resolve(bad,id,'workspace.read'),{allowed:false});
  assert.deepEqual(await store.resolve(id,bad,'workspace.read'),{allowed:false});
 }
 for(const bad of [null,{},'secret.read','workflow.execute','constructor'])assert.deepEqual(await store.resolve(id,id,bad),{allowed:false});
});
