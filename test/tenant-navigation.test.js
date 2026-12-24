import test from 'node:test';
import assert from 'node:assert/strict';
import {renderDashboard,renderViewerDashboard,demoDashboardView} from '../src/dashboard/render.js';
test('pairing entry is visible only on verified owner dashboard when pilot is available',()=>{
 const view={sessionAuthenticated:true,tenantPairingAvailable:true};
 const owner=renderDashboard(view);assert.match(owner,/href="\/tenant\/pair">Pair workspace/);assert.match(owner,/href="\/tenant\/session">Open paired session/);
 for(const v of [{...view,sessionAuthenticated:false},{...view,tenantPairingAvailable:false},{...demoDashboardView(),...view,demo:true}]){
  assert.doesNotMatch(renderDashboard(v),/href="\/tenant\/pair"/);
 }
 assert.doesNotMatch(renderViewerDashboard(10,{sessionAuthenticated:true}),/href="\/tenant\/pair"/);
});
