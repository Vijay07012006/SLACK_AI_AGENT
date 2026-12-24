import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createMigrationScope,planLegacyMigration} from '../src/services/tenant-migration-plan.js';
const team='TFIXTURE', owner='UFIXTURE', channel='CFIXTURE';
const env={SLACK_PRIVATE_CHANNEL_ID:channel,SLACK_OPERATOR_IDS:owner};
const facts={auth:{ok:true,team_id:team,user_id:'UBOT',bot_id:'BFIXTURE'},user:{ok:true,user:{id:owner,team_id:team,is_owner:true,deleted:false,is_bot:false,is_restricted:false,is_ultra_restricted:false}},channel:{ok:true,channel:{id:channel,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}},members:{ok:true,members:[owner]}};
const proof=()=>createMigrationScope(facts,owner,env);
const empty={preferencesPresent:false,templateIds:[]};
const row=(namespace,id=randomUUID(),archived=false)=>({namespace,id,definitionVersion:'readiness.v1',steps:['database','release_evidence'],version:3,archived});
test('verified one-use scope, explicit disposition, no historical attribution or automatic execution',()=>{
 const p=proof();assert.ok(p);const other='0'.repeat(64);const good=row(p.namespace),withArchive=row(p.namespace,randomUUID(),true),unmapped=row(other);
 const snapshot={preferences:[{namespace:p.namespace,observationMinutes:15,density:'compact'},{namespace:other,observationMinutes:60,density:'comfortable'}],templates:[good,withArchive,unmapped]};
 assert.deepEqual(planLegacyMigration({...p},snapshot,empty),{status:'denied'});
 const result=planLegacyMigration(p,snapshot,empty);
 assert.equal(result.status,'review_required');assert.deepEqual(result.imports.preferences,{observationMinutes:15,density:'compact'});
 assert.deepEqual(result.imports.templates,[{id:good.id,steps:good.steps,legacyVersion:3}]);
 assert.deepEqual(result.counts,{unmappedPreferences:1,unmappedTemplates:1,archivedTemplates:1,preferenceConflict:0,templateConflicts:0,capacityBlocked:0});
 assert.equal(result.digest.length,64);assert.ok(Object.isFrozen(result.imports.templates[0].steps));
 assert.deepEqual(planLegacyMigration(p,snapshot,empty),{status:'denied'});
 const p2=proof(),collision=planLegacyMigration(p2,snapshot,{preferencesPresent:true,templateIds:[good.id]});
 assert.equal(collision.imports.preferences,null);assert.equal(collision.imports.templates.length,0);assert.equal(collision.counts.preferenceConflict,1);assert.equal(collision.counts.templateConflicts,1);
});
test('invalid mapping, shape, input, duplicate identifiers and capacity fail closed',()=>{
 assert.equal(createMigrationScope({...facts,members:{ok:true,members:[]}},owner,env),null);
 assert.equal(createMigrationScope({...facts,channel:{...facts.channel,channel:{...facts.channel.channel,is_shared:true}}},owner,env),null);
 const p=proof(),a=row(p.namespace);
 assert.deepEqual(planLegacyMigration(p,{preferences:[],templates:[{...a,secret:'refuse'}]},empty),{status:'invalid'});
 assert.deepEqual(planLegacyMigration(proof(),{preferences:[],templates:[a,a]},empty),{status:'invalid'});
 assert.deepEqual(planLegacyMigration(proof(),{preferences:[],templates:[{...a,steps:['database','arbitrary']}]},empty),{status:'invalid'});
 const result=planLegacyMigration(proof(),{preferences:[],templates:[a]},{preferencesPresent:false,templateIds:Array.from({length:10},()=>randomUUID())});
 assert.equal(result.counts.capacityBlocked,1);assert.equal(result.imports.templates.length,0);
});

test('review digest binds canonical target inventory even when candidates and counts do not change',()=>{
 const p=proof(),snapshot={preferences:[],templates:[row(p.namespace)]};
 const a=randomUUID(),b=randomUUID(),c=randomUUID();
 const one=planLegacyMigration(p,snapshot,{preferencesPresent:false,templateIds:[a,b]});
 const reordered=planLegacyMigration(proof(),snapshot,{preferencesPresent:false,templateIds:[b,a]});
 const changed=planLegacyMigration(proof(),snapshot,{preferencesPresent:false,templateIds:[a,c]});
 assert.deepEqual(one.imports,changed.imports);assert.deepEqual(one.counts,changed.counts);
 assert.equal(one.digest,reordered.digest);assert.notEqual(one.digest,changed.digest);
});

test('fresh same-owner proof, original plan and explicit exact reviewed template are required',async()=>{
 const {confirmReviewedTemplateImport,consumeReviewedTemplateImport}=await import('../src/services/tenant-migration-plan.js');
 const p=proof(),a=row(p.namespace),b=row(p.namespace);
 const plan=planLegacyMigration(p,{preferences:[],templates:[a,b]},empty);
 const selection={digest:plan.digest,templateId:a.id,confirm:true};
 assert.equal(confirmReviewedTemplateImport({...plan},proof(),selection),null);
 assert.equal(confirmReviewedTemplateImport(plan,proof(),{...selection,confirm:false}),null);
 assert.equal(confirmReviewedTemplateImport(plan,proof(),{...selection,digest:'a'.repeat(64)}),null);
 assert.equal(confirmReviewedTemplateImport(plan,proof(),{...selection,templateId:randomUUID()}),null);
 const different= createMigrationScope({...facts,auth:{...facts.auth,team_id:'TOTHER'},user:{...facts.user,user:{...facts.user.user,team_id:'TOTHER'}}},owner,env);
 assert.equal(confirmReviewedTemplateImport(plan,different,selection),null);
 const cap=confirmReviewedTemplateImport(plan,proof(),selection);assert.ok(cap);
 assert.equal(consumeReviewedTemplateImport({...cap}),null);
 assert.equal(confirmReviewedTemplateImport(plan,proof(),selection),null);
 const chosen=consumeReviewedTemplateImport(cap);
 assert.equal(chosen.template.id,a.id);assert.equal(chosen.digest,plan.digest);
 assert.deepEqual(chosen.targetIds,[]);assert.equal(consumeReviewedTemplateImport(cap),null);
 const p2=proof(),mixed=planLegacyMigration(p2,{preferences:[{namespace:p2.namespace,observationMinutes:15,density:'compact'}],templates:[a]},empty);
 assert.equal(confirmReviewedTemplateImport(mixed,proof(),{digest:mixed.digest,templateId:a.id,confirm:true}),null);
});
