// Dark foundation. No runtime role, HTTP/Slack route or production copy is
// enabled. The separate writer is for a reviewed snapshot, never legacy SQL.
import {consumeReviewedTemplateImport} from './tenant-migration-plan.js';
import {WORKFLOW_VERSION} from './workflow-engine.js';
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const table='agent_tenant.migration_receipts';
const names=['workflow_templates','workflow_revisions','migration_receipts'];
const readable=['workspaces','memberships',...names];
const ownerScope=`workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND EXISTS(SELECT 1 FROM agent_tenant.workspaces w WHERE w.id=migration_receipts.workspace_id AND w.state='active')
 AND EXISTS(SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id=migration_receipts.workspace_id
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active' AND m.role='owner')`;
export async function initTenantMigrationReceipts(c){
 await c.query(`CREATE TABLE IF NOT EXISTS ${table} (
  workspace_id UUID NOT NULL,template_id UUID NOT NULL,revision INTEGER NOT NULL DEFAULT 1 CHECK(revision=1),
  reviewed_by UUID NOT NULL,legacy_version INTEGER NOT NULL CHECK(legacy_version BETWEEN 0 AND 1000),
  plan_digest CHAR(64) NOT NULL CHECK(plan_digest ~ '^[0-9a-f]{64}$'),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,template_id),UNIQUE(workspace_id,plan_digest),
  FOREIGN KEY(workspace_id,template_id,revision) REFERENCES agent_tenant.workflow_revisions(workspace_id,template_id,revision) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,reviewed_by) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
 )`);
 await c.query('REVOKE ALL ON '+table+' FROM PUBLIC');
 await c.query('ALTER TABLE '+table+' ENABLE ROW LEVEL SECURITY');
 await c.query('ALTER TABLE '+table+' FORCE ROW LEVEL SECURITY');
 // The ready-to-apply snapshot is bound to an actual first revision authored by
 // the current owner. Receipt cannot be rewritten, deleted or assigned to an
 // unrelated existing revision. The ordinary writer remains trusted to set scope.
 const insert=`(${ownerScope}) AND reviewed_by::text=current_setting('slack_agent.tenant_principal',true)
  AND EXISTS(SELECT 1 FROM agent_tenant.workflow_revisions r WHERE r.workspace_id=migration_receipts.workspace_id
  AND r.template_id=migration_receipts.template_id AND r.revision=1 AND r.created_by=migration_receipts.reviewed_by)
  AND EXISTS(SELECT 1 FROM agent_tenant.workflow_templates t WHERE t.workspace_id=migration_receipts.workspace_id
  AND t.template_id=migration_receipts.template_id AND t.created_by=migration_receipts.reviewed_by)`;
 for(const [suffix,definition] of [
  ['read','FOR SELECT USING(true)'],['read_fence',`AS RESTRICTIVE FOR SELECT USING(${ownerScope})`],
  ['insert','FOR INSERT WITH CHECK(true)'],['insert_fence',`AS RESTRICTIVE FOR INSERT WITH CHECK(${insert})`],
  ['no_update','AS RESTRICTIVE FOR UPDATE USING(false) WITH CHECK(false)'],['no_delete','AS RESTRICTIVE FOR DELETE USING(false)']
 ])await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='migration_receipts' AND policyname='tenant_migration_${suffix}') THEN
  CREATE POLICY tenant_migration_${suffix} ON ${table} ${definition};
 END IF; END $$`);
}
const list=xs=>xs.map(x=>"'"+x+"'").join(',');
const scoped=xs=>list(xs.map(x=>'agent_tenant.'+x));
export async function assertTenantMigrationRuntime(c){
 const r=await q(c,`SELECT (
 current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
 AND NOT EXISTS(SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
 AND NOT EXISTS(SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
 AND NOT EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('agent_tenant','public') AND n.nspowner=r.oid)
 AND has_schema_privilege(current_user,'agent_tenant','USAGE')
 AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE') AND NOT has_schema_privilege(current_user,'public','CREATE')
 AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','agent_tenant') AND c.relkind IN ('r','p','v','m','f')
   AND (n.nspname='public' OR c.relname NOT IN (${list(readable)}))
   AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 AND NOT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='agent_tenant' AND c.relname IN (${list(readable)}) AND c.relowner=r.oid)
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[${scoped(['workspaces','memberships'])}]) t(name)
  WHERE NOT row_security_active(t.name) OR NOT has_table_privilege(current_user,t.name,'SELECT')
   OR has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'INSERT,UPDATE,REFERENCES'))
 AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[${scoped(names)}]) t(name)
  WHERE NOT row_security_active(t.name) OR NOT has_table_privilege(current_user,t.name,'SELECT') OR NOT has_table_privilege(current_user,t.name,'INSERT')
   OR has_table_privilege(current_user,t.name,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'UPDATE,REFERENCES'))
 ) AS safe FROM pg_roles r WHERE r.rolname=current_user`);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant migration runtime privilege check failed');
}
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function createTenantMigrationStore(pool){
 return {async apply(capability){
  const reviewed=consumeReviewedTemplateImport(capability);
  if(!reviewed)return {status:'denied'};
  const {workspaceId:w,principalId:p,template:t,digest,targetIds}=reviewed;
  const c=await pool.connect();let committed=false;
  try{
   // READ COMMITTED matches the existing workflow writer. Each SELECT after
   // the shared lock sees commits made by the preceding lock holder; a
   // transaction-wide snapshot taken before waiting would miss them.
   await q(c,'BEGIN ISOLATION LEVEL READ COMMITTED');
   await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await assertTenantMigrationRuntime(c);
   await q(c,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[w,p]);
   // Serialize against existing template create/append path; no source writes.
   await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-workflow-v1:' || $1))",[w]);
   const authorized=await q(c,`SELECT 1 FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.role='owner' AND m.state='active' AND w.state='active'`,[w,p]);
   if(authorized.rowCount!==1)return {status:'denied'};
   const existing=(await q(c,`SELECT template_id FROM agent_tenant.workflow_templates WHERE workspace_id=$1 ORDER BY template_id`,[w])).rows.map(x=>x.template_id);
   if(!equal(existing,targetIds)||existing.length>=10||existing.includes(t.id))return {status:'conflict'};
   const revisions=(await q(c,`SELECT DISTINCT ON(template_id) steps FROM agent_tenant.workflow_revisions WHERE workspace_id=$1 ORDER BY template_id,revision DESC`,[w])).rows;
   if(revisions.some(x=>equal(x.steps,t.steps)))return {status:'duplicate'};
   const used=await q(c,`SELECT 1 FROM ${table} WHERE workspace_id=$1 AND plan_digest=$2`,[w,digest]);
   if(used.rowCount!==0)return {status:'conflict'};
   const root=await q(c,`INSERT INTO agent_tenant.workflow_templates(workspace_id,template_id,slot,created_by)
    SELECT $1,$2,s,$3 FROM generate_series(1,10) s WHERE NOT EXISTS(SELECT 1 FROM agent_tenant.workflow_templates WHERE workspace_id=$1 AND slot=s)
    ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING template_id`,[w,t.id,p]);
   if(root.rowCount!==1)return {status:'conflict'};
   await q(c,'INSERT INTO agent_tenant.workflow_revisions(workspace_id,template_id,revision,definition_version,steps,created_by) VALUES($1,$2,1,$3,$4,$5)',[w,t.id,WORKFLOW_VERSION,t.steps,p]);
   await q(c,`INSERT INTO ${table}(workspace_id,template_id,reviewed_by,legacy_version,plan_digest) VALUES($1,$2,$3,$4,$5)`,[w,t.id,p,t.legacyVersion,digest]);
   await q(c,'COMMIT');committed=true;return {status:'created',revision:1};
  }catch(e){
   // Conflicting writes mean the reviewer must create a fresh plan.
   if(e?.code==='40001'||e?.code==='23505')return {status:'conflict'};
   throw e;
  }finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }};
}
