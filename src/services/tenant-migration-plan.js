// Offline planning only: no database, Slack client, write authority or HTTP route.
// The caller must supply independently fetched SDK facts, never a request body.
import {createHash} from 'node:crypto';
import {verifiedSlackBootstrapIdentity} from './slack-tenant-identity.js';
import {verifiedWorkspaceNamespace,validPreferences} from './workspace-preferences.js';
import {validWorkflowDefinition,WORKFLOW_VERSION} from './workflow-engine.js';

const UUID=/^[a-f0-9]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const scopeFormat=/^[a-f0-9]{64}$/;
const issued=new WeakSet(),reviewPlans=new WeakMap(),confirmed=new WeakMap();
const exact=(x,keys)=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const validId=x=>typeof x==='string'&&UUID.test(x);
const validVersion=(x,archived)=>Number.isInteger(x)&&x>=0&&x<=(archived?1001:1000);
const validTargetId=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const bounded=(xs,n)=>Array.isArray(xs)&&xs.length<=n;
const safeHash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');

// Proof is deliberately short-lived and one-use. It does not grant database
// permissions; a future apply flow requires explicit owner confirmation and
// independent transactional authorization. No credentials are accepted.
export function createMigrationScope(facts,owner,env){
 const identity=verifiedSlackBootstrapIdentity(facts,owner,env);
 const scope=verifiedWorkspaceNamespace(facts?.channel,env?.SLACK_PRIVATE_CHANNEL_ID);
 if(!identity||!scope)return null;
 const proof=Object.freeze({workspaceId:identity.workspaceId,principalId:identity.principalId,namespace:scope,issuedAt:performance.now()});
 issued.add(proof);return proof;
}

function validateSnapshot(snapshot){
 if(!exact(snapshot,['preferences','templates'])||!bounded(snapshot.preferences,100)||!bounded(snapshot.templates,100))return false;
 const seenPreferences=new Set(), seenTemplates=new Set();
 for(const row of snapshot.preferences){
  if(!exact(row,['namespace','observationMinutes','density'])||typeof row.namespace!=='string'||!scopeFormat.test(row.namespace)||
   !validPreferences({observationMinutes:row.observationMinutes,density:row.density})||seenPreferences.has(row.namespace))return false;
  seenPreferences.add(row.namespace);
 }
 for(const row of snapshot.templates){
  if(!exact(row,['namespace','id','definitionVersion','steps','version','archived'])||typeof row.namespace!=='string'||!scopeFormat.test(row.namespace)||
   !validId(row.id)||row.definitionVersion!==WORKFLOW_VERSION||!validWorkflowDefinition(row.steps)||!validVersion(row.version,row.archived)||
   typeof row.archived!=='boolean'||seenTemplates.has(row.id))return false;
  seenTemplates.add(row.id);
 }
 return true;
}

// A current owner may review a new import, not invent past attribution or
// reconstruct missing revisions. Archived and unmapped records stay untouched.
export function planLegacyMigration(proof,snapshot,target){
 if(!proof||!issued.has(proof))return {status:'denied'};
 issued.delete(proof);
 if(performance.now()-proof.issuedAt>60000)return {status:'denied'};
 if(!validateSnapshot(snapshot)||!exact(target,['preferencesPresent','templateIds'])||typeof target.preferencesPresent!=='boolean'||
  !bounded(target.templateIds,10)||target.templateIds.some(x=>!validTargetId(x))||new Set(target.templateIds).size!==target.templateIds.length)return {status:'invalid'};
 const matched=snapshot.preferences.filter(x=>x.namespace===proof.namespace);
 const prefs=matched[0];
 const candidates=snapshot.templates.filter(x=>x.namespace===proof.namespace&&!x.archived).sort((a,b)=>a.id.localeCompare(b.id));
 const existing=new Set(target.templateIds);
 const available=candidates.filter(x=>!existing.has(x.id));
 const capacity=10-existing.size;
 const counts=Object.freeze({unmappedPreferences:snapshot.preferences.length-matched.length,unmappedTemplates:snapshot.templates.filter(x=>x.namespace!==proof.namespace).length,
  archivedTemplates:snapshot.templates.filter(x=>x.namespace===proof.namespace&&x.archived).length,
  preferenceConflict:prefs&&target.preferencesPresent?1:0,templateConflicts:candidates.length-available.length,capacityBlocked:available.length>capacity?available.length:0});
 // Fail closed on capacity; no arbitrary partial selection.
 const imports=Object.freeze({preferences:prefs&&!target.preferencesPresent?Object.freeze({observationMinutes:prefs.observationMinutes,density:prefs.density}):null,
  templates:Object.freeze(available.length>capacity?[]:available.map(x=>Object.freeze({id:x.id,steps:Object.freeze([...x.steps]),legacyVersion:x.version})))});
 // Internal review evidence only: digest binds exact target and proposed values;
 // public report must retain counts/status, not IDs or hashes.
 const inventory=Object.freeze({preferencesPresent:target.preferencesPresent,templateIds:Object.freeze([...target.templateIds].sort())});
 const plan=Object.freeze({status:'review_required',workspaceId:proof.workspaceId,principalId:proof.principalId,imports,counts,
  digest:safeHash({workspaceId:proof.workspaceId,principalId:proof.principalId,target:inventory,imports,counts})});
 reviewPlans.set(plan,{inventory,namespace:proof.namespace,issuedAt:performance.now()});return plan;
}

// Internal review capability, never issued to an HTTP caller. The fresh proof
// must come from an independently verified owner/private-channel adapter.
// Only one explicit selected template is authorized; preferences are excluded.
// The owner confirms exact snapshot content, not a claim of historical authorship
// or that the source still has the same version. No source mutation is allowed.
export function confirmReviewedTemplateImport(plan,proof,selection){
 if(!proof||!issued.has(proof))return null;
 issued.delete(proof);
 const review=plan&&reviewPlans.get(plan);
 if(!review||performance.now()-review.issuedAt>300000||performance.now()-proof.issuedAt>60000||
  proof.workspaceId!==plan.workspaceId||proof.principalId!==plan.principalId||proof.namespace!==review.namespace||
  !exact(selection,['digest','templateId','confirm'])||selection.confirm!==true||selection.digest!==plan.digest||
  !validId(selection.templateId)||plan.imports.preferences!==null)return null;
 const selected=plan.imports.templates.find(t=>t.id===selection.templateId);
 if(!selected)return null;
 reviewPlans.delete(plan);
 const capability=Object.freeze({});
 confirmed.set(capability,Object.freeze({workspaceId:plan.workspaceId,principalId:plan.principalId,
  digest:plan.digest,template: selected,targetIds:review.inventory.templateIds,issuedAt:performance.now()}));
 return capability;
}
export function consumeReviewedTemplateImport(capability){
 if(!capability||typeof capability!=='object')return null;
 const reviewed=confirmed.get(capability);confirmed.delete(capability);
 return reviewed&&performance.now()-reviewed.issuedAt<=60000?reviewed:null;
}
