// Tenant workflow catalog, immutable definition revision, proposal and
// separate approval. No execution, provider action or HTTP route exists here.
import {validWorkflowDefinition,WORKFLOW_VERSION} from './workflow-engine.js';
import {roleAllows} from './tenant-access.js';
const id=x=>typeof x==='string'&&x.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const revision=x=>Number.isInteger(x)&&x>=1&&x<=50;
const tables=['workflow_templates','workflow_revisions','workflow_proposals','workflow_approvals'];
const namespace='agent_tenant.';
const q=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const active=`workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND EXISTS (SELECT 1 FROM agent_tenant.workspaces w WHERE w.id::text=current_setting('slack_agent.tenant_workspace',true) AND w.state='active')
 AND EXISTS (SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active')`;
const actor=(column,roles)=>`(${active}) AND ${column}::text=current_setting('slack_agent.tenant_principal',true)
 AND EXISTS (SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active' AND m.role IN (${roles}))`;
const designRoles="'owner','admin'",requestRoles="'owner','admin','operator'";
const stepCheck=`CHECK (array_ndims(steps)=1 AND array_lower(steps,1)=1 AND cardinality(steps) BETWEEN 1 AND 3
 AND array_position(steps,NULL) IS NULL AND steps[1]='database' AND steps <@ ARRAY['database','release_evidence','recorded_diagnostics']::text[]
 AND (cardinality(steps)<2 OR steps[2]<>'database') AND (cardinality(steps)<3 OR steps[3] NOT IN ('database',steps[2])))`;

export async function initTenantWorkflows(c){
 await c.query(`CREATE TABLE IF NOT EXISTS agent_tenant.workflow_templates (
  workspace_id UUID NOT NULL, template_id UUID NOT NULL, slot SMALLINT NOT NULL CHECK(slot BETWEEN 1 AND 10),
  created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,template_id), UNIQUE(workspace_id,slot),
  FOREIGN KEY(workspace_id,created_by) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
 )`);
 await c.query(`CREATE TABLE IF NOT EXISTS agent_tenant.workflow_revisions (
  workspace_id UUID NOT NULL, template_id UUID NOT NULL, revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 50),
  previous_revision INTEGER GENERATED ALWAYS AS (CASE WHEN revision>1 THEN revision-1 ELSE NULL END) STORED,
  definition_version TEXT NOT NULL CHECK(definition_version='readiness.v1'), steps TEXT[] NOT NULL ${stepCheck},
  created_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,template_id,revision),
  FOREIGN KEY(workspace_id,template_id) REFERENCES agent_tenant.workflow_templates(workspace_id,template_id) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,template_id,previous_revision) REFERENCES agent_tenant.workflow_revisions(workspace_id,template_id,revision) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,created_by) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
 )`);
 await c.query(`CREATE TABLE IF NOT EXISTS agent_tenant.workflow_proposals (
  workspace_id UUID NOT NULL, run_id UUID NOT NULL, slot SMALLINT NOT NULL CHECK(slot BETWEEN 1 AND 50),
  template_id UUID NOT NULL, revision INTEGER NOT NULL,
  requested_by UUID NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (clock_timestamp()+INTERVAL '24 hours'),
  CHECK(expires_at>created_at AND expires_at<=created_at+INTERVAL '24 hours 1 second'),
  PRIMARY KEY(workspace_id,run_id), UNIQUE(workspace_id,slot), UNIQUE(workspace_id,run_id,requested_by),
  FOREIGN KEY(workspace_id,template_id,revision) REFERENCES agent_tenant.workflow_revisions(workspace_id,template_id,revision) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,requested_by) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
 )`);
 await c.query(`CREATE TABLE IF NOT EXISTS agent_tenant.workflow_approvals (
  workspace_id UUID NOT NULL, run_id UUID NOT NULL, requested_by UUID NOT NULL, approved_by UUID NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(), CHECK(requested_by<>approved_by),
  PRIMARY KEY(workspace_id,run_id),
  FOREIGN KEY(workspace_id,run_id,requested_by) REFERENCES agent_tenant.workflow_proposals(workspace_id,run_id,requested_by) ON DELETE RESTRICT,
  FOREIGN KEY(workspace_id,approved_by) REFERENCES agent_tenant.memberships(workspace_id,principal_id) ON DELETE RESTRICT
 )`);
 const approval=`(${actor('approved_by',"'owner'")}) AND EXISTS (SELECT 1 FROM agent_tenant.workflow_proposals p
  WHERE p.workspace_id=workflow_approvals.workspace_id AND p.run_id=workflow_approvals.run_id AND p.requested_by=workflow_approvals.requested_by
  AND p.requested_by<>workflow_approvals.approved_by AND p.expires_at>clock_timestamp()
  AND workflow_approvals.approved_at>=p.created_at AND workflow_approvals.approved_at<=clock_timestamp())`;
 const inserts={workflow_templates:actor('created_by',designRoles),workflow_revisions:actor('created_by',designRoles),
  workflow_proposals:`(${actor('requested_by',requestRoles)}) AND created_at<=clock_timestamp() AND expires_at>clock_timestamp()`,
  workflow_approvals:approval};
 for(const table of tables){
  await c.query('REVOKE ALL ON '+namespace+table+' FROM PUBLIC');
  await c.query('ALTER TABLE '+namespace+table+' ENABLE ROW LEVEL SECURITY');
  await c.query('ALTER TABLE '+namespace+table+' FORCE ROW LEVEL SECURITY');
  for(const [suffix,definition] of [
   ['read','FOR SELECT USING(true)'],['read_fence',`AS RESTRICTIVE FOR SELECT USING(${active})`],
   ['insert','FOR INSERT WITH CHECK(true)'],['insert_fence',`AS RESTRICTIVE FOR INSERT WITH CHECK(${inserts[table]})`],
   ['no_update','AS RESTRICTIVE FOR UPDATE USING(false) WITH CHECK(false)'],['no_delete','AS RESTRICTIVE FOR DELETE USING(false)']
  ])await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='${table}' AND policyname='tenant_workflow_${suffix}') THEN
    CREATE POLICY tenant_workflow_${suffix} ON agent_tenant.${table} ${definition};
   END IF; END $$`);
 }
}
export async function assertTenantWorkflowRuntime(c){
 const r=await q(c,`SELECT (
 current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
 AND NOT EXISTS (SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
 AND NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
 AND NOT EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('agent_tenant','public') AND n.nspowner=r.oid)
 AND has_schema_privilege(current_user,'agent_tenant','USAGE') AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE')
 AND NOT has_schema_privilege(current_user,'public','CREATE') AND NOT has_database_privilege(current_user,current_database(),'CREATE')
 AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname IN ('agent_tenant','public') AND c.relkind IN ('r','p','v','m','f')
 AND (n.nspname='public' OR c.relname NOT IN ('workspaces','memberships','workflow_templates','workflow_revisions','workflow_proposals','workflow_approvals'))
 AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
 AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='agent_tenant'
 AND c.relname IN ('workspaces','memberships','workflow_templates','workflow_revisions','workflow_proposals','workflow_approvals') AND c.relowner=r.oid)
 AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['agent_tenant.workspaces','agent_tenant.memberships']) t(name)
 WHERE NOT has_table_privilege(current_user,t.name,'SELECT') OR NOT row_security_active(t.name)
 OR has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'INSERT,UPDATE,REFERENCES'))
 AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['agent_tenant.workflow_templates','agent_tenant.workflow_revisions','agent_tenant.workflow_proposals','agent_tenant.workflow_approvals']) t(name)
 WHERE NOT row_security_active(t.name) OR NOT has_table_privilege(current_user,t.name,'SELECT') OR NOT has_table_privilege(current_user,t.name,'INSERT')
 OR has_table_privilege(current_user,t.name,'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,t.name,'UPDATE,REFERENCES'))
 ) AS safe FROM pg_roles r WHERE rolname=current_user`);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant workflow runtime privilege check failed');
}
const denied=()=>({status:'denied'}),conflict=()=>({status:'conflict'}),invalid=()=>({status:'invalid'});
export function createTenantWorkflowStore(pool){
 // Only a trusted identity adapter may supply this pair. All roles are looked
 // up inside each transaction; never use headers, legacy namespace or caller role.
 async function tx(identity,permission,write,work){
  if(!identity||!id(identity.workspaceId)||!id(identity.principalId))return denied();
  const w=identity.workspaceId,p=identity.principalId,c=await pool.connect();let committed=false;
  try{
   await q(c,write?'BEGIN':'BEGIN READ ONLY');
   await q(c,"SET LOCAL statement_timeout='3s'");await q(c,"SET LOCAL lock_timeout='2s'");
   await assertTenantWorkflowRuntime(c);
   await q(c,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[w,p]);
   if(write)await q(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-tenant-workflow-v1:' || $1))",[w]);
   const auth=await q(c,`SELECT m.role FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.state='active' AND w.state='active'`,[w,p]);
   const role=auth.rows.length===1?auth.rows[0].role:null;
   const result=roleAllows(role,permission)?await work(c,w,p):denied();
   await q(c,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await q(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 const latest=async(c,w,t)=>(await q(c,'SELECT max(revision)::int AS n FROM agent_tenant.workflow_revisions WHERE workspace_id=$1 AND template_id=$2',[w,t])).rows[0].n;
 return {
  list:identity=>tx(identity,'run.read',false,async(c,w)=>{
   const templates=(await q(c,`SELECT DISTINCT ON (template_id) template_id,revision,definition_version,steps FROM agent_tenant.workflow_revisions
    WHERE workspace_id=$1 ORDER BY template_id,revision DESC LIMIT 10`,[w])).rows;
   const proposals=(await q(c,`SELECT p.run_id,p.template_id,p.revision,r.definition_version,r.steps,
     CASE WHEN p.expires_at<=clock_timestamp() THEN 'expired' WHEN a.run_id IS NOT NULL THEN 'approval_recorded' ELSE 'proposed' END AS state
    FROM agent_tenant.workflow_proposals p JOIN agent_tenant.workflow_revisions r USING(workspace_id,template_id,revision)
    LEFT JOIN agent_tenant.workflow_approvals a USING(workspace_id,run_id) WHERE p.workspace_id=$1 ORDER BY p.slot LIMIT 50`,[w])).rows;
   return {status:'ok',templates,proposals};
  }),
  async createTemplate(identity,templateId,steps){
   if(!id(templateId)||!validWorkflowDefinition(steps))return invalid();
   return tx(identity,'workflow.design',true,async(c,w,p)=>{
    const r=await q(c,`INSERT INTO agent_tenant.workflow_templates(workspace_id,template_id,slot,created_by)
     SELECT $1,$2,s,$3 FROM generate_series(1,10) s WHERE NOT EXISTS(SELECT 1 FROM agent_tenant.workflow_templates WHERE workspace_id=$1 AND slot=s)
     ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING template_id`,[w,templateId,p]);
    if(r.rowCount!==1)return conflict();
    await q(c,'INSERT INTO agent_tenant.workflow_revisions(workspace_id,template_id,revision,definition_version,steps,created_by) VALUES($1,$2,1,$3,$4,$5)',[w,templateId,WORKFLOW_VERSION,steps,p]);
    return {status:'created',revision:1};
   });
  },
  async appendRevision(identity,templateId,expected,steps){
   if(!id(templateId)||!revision(expected)||expected===50||!validWorkflowDefinition(steps))return invalid();
   return tx(identity,'workflow.design',true,async(c,w,p)=>{
    if(await latest(c,w,templateId)!==expected)return conflict();
    const r=await q(c,'INSERT INTO agent_tenant.workflow_revisions(workspace_id,template_id,revision,definition_version,steps,created_by) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING revision',[w,templateId,expected+1,WORKFLOW_VERSION,steps,p]);
    return r.rowCount===1?{status:'created',revision:expected+1}:conflict();
   });
  },
  async propose(identity,runId,templateId,selected){
   if(!id(runId)||!id(templateId)||!revision(selected))return invalid();
   return tx(identity,'workflow.request',true,async(c,w,p)=>{
    const exists=await q(c,'SELECT 1 FROM agent_tenant.workflow_revisions WHERE workspace_id=$1 AND template_id=$2 AND revision=$3',[w,templateId,selected]);
    if(exists.rowCount!==1)return conflict();
    const r=await q(c,`INSERT INTO agent_tenant.workflow_proposals(workspace_id,run_id,slot,template_id,revision,requested_by)
     SELECT $1,$2,s,$3,$4,$5 FROM generate_series(1,50) s WHERE NOT EXISTS(SELECT 1 FROM agent_tenant.workflow_proposals WHERE workspace_id=$1 AND slot=s)
     ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING run_id`,[w,runId,templateId,selected,p]);
    return r.rowCount===1?{status:'proposed'}:conflict();
   });
  },
  async approve(identity,runId){
   if(!id(runId))return invalid();
   return tx(identity,'workflow.approve',true,async(c,w,p)=>{
    const r=await q(c,`INSERT INTO agent_tenant.workflow_approvals(workspace_id,run_id,requested_by,approved_by)
     SELECT workspace_id,run_id,requested_by,$3 FROM agent_tenant.workflow_proposals WHERE workspace_id=$1 AND run_id=$2
     AND requested_by<>$3 AND expires_at>clock_timestamp() ON CONFLICT DO NOTHING RETURNING run_id`,[w,runId,p]);
    return r.rowCount===1?{status:'approved'}:conflict();
   });
  }
 };
}
