import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateTenantContracts,TENANT_EVAL_HASH} from '../src/services/tenant-evaluation.js';
import {renderTenantStudio} from '../src/dashboard/tenant-studio.js';
test('versioned tenant evaluation runs fixed production contracts deterministically',()=>{
 const a=evaluateTenantContracts(),b=evaluateTenantContracts();
 assert.deepEqual(a,b);
 assert.equal(a.datasetHash,TENANT_EVAL_HASH);
 assert.match(a.datasetHash,/^[a-f0-9]{64}$/);
 assert.equal(a.total,60);
 assert.equal(a.passed,a.total);
 assert.equal(new Set(a.cases.map(c=>c.category+'/'+c.id)).size,a.total);
 assert.deepEqual(a.categories.map(c=>c.total),[10,10,8,9,6,7,10]);
 assert.equal(a.categories.reduce((n,c)=>n+c.passed,0),a.passed);
 assert.doesNotMatch(JSON.stringify(a),/xoxb|UFIXTURE|TFICTIONAL|access_token/);
});
test('quality panel distinguishes fixed offline results and current scoped proposal inventory',()=>{
 const html=renderTenantStudio({workflows:{templates:[],proposals:[{state:'proposed'},{state:'approval_recorded'},{state:'expired'}]}});
 assert.match(html,/60 \/ 60/);
 for(const id of ['proposed','approved','expired'])assert.match(html,new RegExp('id="tenant-quality-'+id+'">1<'));
 assert.match(html,/id="tenant-quality-slots">3 \/ 50</);
 assert.match(html,/Live model quality &amp; spend<\/span><strong>Unavailable/);
 const unavailable=renderTenantStudio({workflows:{proposals:[{state:'<img onerror=alert(1)>'}]}});
 assert.doesNotMatch(unavailable,/<img|onerror/);
 assert.match(unavailable,/id="tenant-quality-proposed">—</);
 assert.match(renderTenantStudio(),/id="tenant-quality-slots">—</);
});
