// The running dashboard represents one configured Slack installation, not an
// authenticated tenant principal. Reject explicit tenant-routing attempts at
// the HTTP boundary before session lookup, SQL, or provider work. Future
// multi-workspace routes must use a separate verified identity adapter.
import {privateHeaders} from './dashboard-http-auth.js';

const selectors=new Set([
 'tenant','tenantid','workspace','workspaceid','team','teamid',
 'slackteam','slackteamid','principal','principalid',
 'organization','organizationid','organisation','organisationid','org','orgid'
]);
const normalize=value=>value.toLowerCase().replace(/[^a-z0-9]/g,'');
function selectorKey(value){
 // Express may parse bracket/dot notation into nested keys; inspect the raw
 // decoded key, rather than trusting its parsed shape or selecting a value.
 const segments=value.split(/[.\[\]]+/).filter(Boolean);
 return segments.some(key=>selectors.has(normalize(key)));
}
export function hasExplicitTenantSelector(req){
 const headers=req.headers??{};
 for(const name of Object.keys(headers)){
  const canonical=normalize(name);
  if(selectors.has(canonical)||canonical.startsWith('x')&&selectors.has(canonical.slice(1)))return true;
 }
 const url=req.originalUrl??req.url??'';
 const pos=url.indexOf('?');
 if(pos===-1)return false;
 const query=new URLSearchParams(url.slice(pos+1));
 return [...query.keys()].some(selectorKey);
}

export function legacyTenantBoundary(req,res,next){
 if(!hasExplicitTenantSelector(req))return next();
 // Fixed response; do not echo a requested tenant identifier or token.
 return privateHeaders(res).status(400).json({status:'unsupported_workspace_selection'});
}

// Explicit readiness guard for the legacy server: an environment setting
// must not accidentally purport to activate unfinished tenant routing.
export function assertSingleWorkspaceMode(env=process.env){
 if(env.TENANT_ROUTING_MODE!==undefined&&env.TENANT_ROUTING_MODE!=='single_workspace')
  throw Error('Unsupported tenant routing mode');
}
