import test from 'node:test';
import assert from 'node:assert/strict';
import {renderTenantStudio} from '../src/dashboard/tenant-studio.js';
import {readFileSync} from 'node:fs';

test('studio shell has only fixed controls, no live identifiers, unsafe HTML, or execution controls',()=>{
 const hostile='<img src=x onerror=alert(1)>';
 const html=renderTenantStudio({preferences:{preferences:{observationMinutes:hostile,density:hostile}},workflows:{templates:[{template_id:hostile}],proposals:[]},providers:{bindings:[{account_id:hostile}],evidence:[]}});
 assert.doesNotMatch(html,/onerror|<img|<script(?! src="\/dashboard-assets\/tenant-studio\.js" defer><\/script>)/);
 assert.match(html,/id="tenant-save-pref"[^>]*disabled/);
 assert.match(html,/id="tenant-save-workflow"[^>]*disabled/);
 assert.match(html,/id="tenant-propose"[^>]*disabled/);
 assert.match(html,/Execution &amp; provider routing disabled/);
 assert.doesNotMatch(html,/id="(?:execute|approve|activate|provider-token)"/);
 const script=readFileSync(new URL('../src/dashboard/assets/tenant-studio.js',import.meta.url),'utf8');
 assert.doesNotMatch(script,/\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|localStorage|sessionStorage|document\.cookie|eval\(/);
 assert.match(script,/expectedRevision:t\.revision/);
 assert.match(script,/expectedVersion:pref\.version/);
 assert.match(script,/credential[s]:'same-origin'/);
});
