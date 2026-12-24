// Single-workspace dashboard credentials are NOT tenant identities. This
// isolated access layer is reserved for verified identity adapters and future
// tenant-scoped services; no HTTP input or legacy dashboard role is accepted.
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validId=value=>typeof value==='string'&&value.length===36&&uuid.test(value);
const roles=Object.freeze({
 owner:Object.freeze(['workspace.read','membership.manage','integration.manage','workflow.design','workflow.request','workflow.approve','run.read']),
 admin:Object.freeze(['workspace.read','integration.manage','workflow.design','workflow.request','run.read']),
 operator:Object.freeze(['workspace.read','workflow.request','run.read']),
 viewer:Object.freeze(['workspace.read','run.read'])
});
const permissions=new Set(Object.values(roles).flat());
export function roleAllows(role,permission){return typeof role==='string'&&Object.hasOwn(roles,role)&&typeof permission==='string'&&roles[role].includes(permission);}

// The migration/provisioning principal must be distinct from the future
// application runtime. No grants to the legacy pool or PUBLIC are introduced.
export async function initTenantAccess(client){
 await client.query('CREATE SCHEMA IF NOT EXISTS agent_tenant');
 await client.query('REVOKE ALL ON SCHEMA agent_tenant FROM PUBLIC');
 await client.query(`CREATE TABLE IF NOT EXISTS agent_tenant.workspaces (
   id UUID PRIMARY KEY, state TEXT NOT NULL CHECK(state IN ('active','suspended'))
 )`);
 await client.query(`CREATE TABLE IF NOT EXISTS agent_tenant.memberships (
   workspace_id UUID NOT NULL REFERENCES agent_tenant.workspaces(id) ON DELETE RESTRICT,
   principal_id UUID NOT NULL, role TEXT NOT NULL CHECK(role IN ('owner','admin','operator','viewer')),
   state TEXT NOT NULL CHECK(state IN ('active','revoked')),
   PRIMARY KEY(workspace_id,principal_id)
 )`);
 await client.query('REVOKE ALL ON ALL TABLES IN SCHEMA agent_tenant FROM PUBLIC');
 for(const table of ['workspaces','memberships']){
  await client.query('ALTER TABLE agent_tenant.'+table+' ENABLE ROW LEVEL SECURITY');
  await client.query('ALTER TABLE agent_tenant.'+table+' FORCE ROW LEVEL SECURITY');
 }
 // Restrictive AND guards remain effective even if another permissive policy
 // is added. These policies apply to ordinary roles, not superuser/BYPASSRLS.
 await client.query(`DO $$ BEGIN
   IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workspaces' AND policyname='tenant_workspace_read') THEN
     CREATE POLICY tenant_workspace_read ON agent_tenant.workspaces FOR SELECT USING (true);
   END IF;
   IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workspaces' AND policyname='tenant_workspace_fence') THEN
     CREATE POLICY tenant_workspace_fence ON agent_tenant.workspaces AS RESTRICTIVE FOR SELECT
       USING (id::text=current_setting('slack_agent.tenant_workspace',true) AND state='active'
        AND EXISTS (SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id=workspaces.id
          AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active'));
   END IF;
   IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='memberships' AND policyname='tenant_membership_read') THEN
     CREATE POLICY tenant_membership_read ON agent_tenant.memberships FOR SELECT USING (true);
   END IF;
   IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='memberships' AND policyname='tenant_membership_fence') THEN
     CREATE POLICY tenant_membership_fence ON agent_tenant.memberships AS RESTRICTIVE FOR SELECT
       USING (workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
        AND principal_id::text=current_setting('slack_agent.tenant_principal',true) AND state='active');
   END IF;
 END $$`);
}
const query=(client,text,values=[])=>client.query({text,values,query_timeout:3000});
// Require a dedicated, non-elevated login, not SET ROLE on a privileged pool.
// Recheck on every transaction, so grant/role drift fails closed. Provisioning
// is separate; the read-only runtime has no authority to create memberships.
const tenantRuntimeAssertionSQL=`SELECT (
   current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
   AND NOT EXISTS (SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
   AND NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
   AND NOT EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('agent_tenant','public') AND n.nspowner=r.oid)
   AND has_schema_privilege(current_user,'agent_tenant','USAGE')
   AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE')
   AND row_security_active('agent_tenant.workspaces') AND row_security_active('agent_tenant.memberships')
   AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
     WHERE n.nspname='agent_tenant' AND c.relname IN ('workspaces','memberships') AND c.relowner=r.oid)
   AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
     WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
       AND has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
   AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['agent_tenant.workspaces','agent_tenant.memberships']) t(name)
     WHERE NOT has_table_privilege(current_user,t.name,'SELECT') OR has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'))
 ) AS safe FROM pg_roles r WHERE r.rolname=current_user`;
export async function assertTenantRuntime(client){
 const r=await query(client,tenantRuntimeAssertionSQL);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant runtime privilege check failed');
}

// A snapshot authorization decision for future read paths only. Callers MUST
// derive principalId from a verified identity adapter, never from a request
// body, query, header, cookie without verification, or old owner/viewer token.
// No authorization decision may be reused for a deferred write or execution.
export function createTenantAccessStore(pool){
 return {async resolve(principalId,workspaceId,permission){
   if(!validId(principalId)||!validId(workspaceId)||typeof permission!=='string'||!permissions.has(permission))return {allowed:false};
   const client=await pool.connect();let committed=false;
   try{
    await query(client,'BEGIN READ ONLY');
    await query(client,"SET LOCAL statement_timeout='3s'");
    await query(client,"SET LOCAL lock_timeout='2s'");
    await assertTenantRuntime(client);
    await query(client,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",[workspaceId,principalId]);
    const r=await query(client,`SELECT m.role FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
      WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.state='active' AND w.state='active'`,[workspaceId,principalId]);
    const role=r.rows.length===1?r.rows[0].role:null;
    const result=roleAllows(role,permission)?{allowed:true,role}:{allowed:false};
    await query(client,'COMMIT');committed=true;return result;
   }finally{if(!committed)try{await query(client,'ROLLBACK');}catch{}client.release(committed?undefined:true);}
 }};
}

// Neon HTTPS transactions cannot branch between statements in JavaScript.
// Reapply the identical database privilege gate in both the context-setting
// and membership SELECT statements, then verify the gate result. Read-only
// transaction and RLS stay in force, and no privileged URI fallback exists.
const httpContextSQL=`WITH gate AS MATERIALIZED (${tenantRuntimeAssertionSQL})
 SELECT (set_config('slack_agent.tenant_workspace',$1,true) IS NOT NULL
  AND set_config('slack_agent.tenant_principal',$2,true) IS NOT NULL) AS context_set
 FROM gate WHERE safe`;
const httpRoleSQL=`WITH gate AS MATERIALIZED (${tenantRuntimeAssertionSQL})
 SELECT m.role FROM gate JOIN agent_tenant.memberships m ON gate.safe JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
 WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.state='active' AND w.state='active'`;
const probeSQL=`WITH gate AS MATERIALIZED (${tenantRuntimeAssertionSQL})
 SELECT CASE WHEN safe THEN NOT EXISTS(SELECT 1 FROM agent_tenant.workspaces)
  AND NOT EXISTS(SELECT 1 FROM agent_tenant.memberships) ELSE false END AS ready FROM gate`;
const httpTransaction=(sql,statements)=>sql.transaction([
 sql.query("SET LOCAL statement_timeout='3s'"),
 sql.query("SET LOCAL lock_timeout='2s'"),
 ...statements
],{readOnly:true,isolationMode:'ReadCommitted',fetchOptions:{signal:AbortSignal.timeout(15000),redirect:'error'}});
const checkedGate=rows=>Array.isArray(rows)&&rows.length===1&&rows[0].safe===true;
export function createTenantHttpAccessStore(sql){
 return {
  async probe(){
   const out=await httpTransaction(sql,[sql.query(tenantRuntimeAssertionSQL),sql.query(probeSQL)]);
   if(!checkedGate(out[2])||out[3]?.length!==1||out[3][0].ready!==true)throw Error('Tenant runtime privilege check failed');
   return true;
  },
  async resolve(principalId,workspaceId,permission){
   if(!validId(principalId)||!validId(workspaceId)||typeof permission!=='string'||!permissions.has(permission))return {allowed:false};
   const values=[workspaceId,principalId];
   const out=await httpTransaction(sql,[sql.query(tenantRuntimeAssertionSQL),sql.query(httpContextSQL,values),sql.query(httpRoleSQL,values)]);
   if(!checkedGate(out[2])||out[3]?.length!==1||out[3][0].context_set!==true)throw Error('Tenant runtime privilege check failed');
   const rows=out[4];
   const role=Array.isArray(rows)&&rows.length===1?rows[0].role:null;
   return roleAllows(role,permission)?{allowed:true,role}:{allowed:false};
  }
 };
}
