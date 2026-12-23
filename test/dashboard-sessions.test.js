import test from 'node:test';
import assert from 'node:assert/strict';
import {createDashboardSessionStore} from '../src/services/dashboard-sessions.js';
import {randomBytes} from 'node:crypto';

test('session store rejects malformed inputs without DB access and fails closed on DB failure',async()=>{
 const fail=()=>{throw Error('DB inaccessible');};
 const store=createDashboardSessionStore({query:fail,connect:fail});
 const token=randomBytes(32).toString('base64url');
 assert.equal(await store.reserveLoginAttempt('unknown'),false);
 assert.equal(await store.resolve('bad',{DASHBOARD_TOKEN:token}),null);
 assert.equal(await store.resolve(token,{}),null);
 assert.equal(await store.revoke('bad'),false);
 await assert.rejects(store.issue('owner','short'),/credential unavailable/);
 await assert.rejects(store.issue('viewer','short'),/credential unavailable/);
 await assert.rejects(store.issue('unknown',token),/credential unavailable/);
 await assert.rejects(store.reserveLoginAttempt('owner'),/DB inaccessible/);
 await assert.rejects(store.issue('owner',token),/DB inaccessible/);
 await assert.rejects(store.resolve(token,{DASHBOARD_TOKEN:token}),/DB inaccessible/);
 await assert.rejects(store.revoke(token),/DB inaccessible/);
});
