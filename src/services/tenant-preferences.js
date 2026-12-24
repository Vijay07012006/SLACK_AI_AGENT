// New tenant-owned data foundation. Intentionally no HTTP route, credential
// or legacy backfill yet. Only a future verified identity adapter may call it.
import {validPreferences} from './workspace-preferences.js';
const id=value=>typeof value==='string'&&value.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const version=value=>Number.isInteger(value)&&value>=0&&value<2147483647;
const defaults=Object.freeze({observationMinutes:60,density:'comfortable',version:null});
const table='agent_tenant.workspace_preferences';
const scopeFit=`workspace_id::text=current_setting('slack_agent.tenant_workspace',true)
 AND EXISTS (SELECT 1 FROM agent_tenant.workspaces w WHERE w.id=workspace_id AND w.state='active')
 AND EXISTS (SELECT 1 FROM agent_tenant.memberships m WHERE m.workspace_id=workspace_preferences.workspace_id
  AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true) AND m.state='active')`;
const ownerFit=`(${scopeFit}) AND EXISTS (SELECT 1 FROM agent_tenant.memberships m
 WHERE m.workspace_id=workspace_preferences.workspace_id AND m.principal_id::text=current_setting('slack_agent.tenant_principal',true)
 AND m.state='active' AND m.role='owner')`;

export async function initTenantPreferences(client){
 await client.query(`CREATE TABLE IF NOT EXISTS ${table} (
  workspace_id UUID PRIMARY KEY REFERENCES agent_tenant.workspaces(id) ON DELETE RESTRICT,
  observation_minutes SMALLINT NOT NULL CHECK(observation_minutes IN (15,60)),
  density TEXT NOT NULL CHECK(density IN ('comfortable','compact')),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0)
 )`);
 await client.query('REVOKE ALL ON '+table+' FROM PUBLIC');
 await client.query('ALTER TABLE '+table+' ENABLE ROW LEVEL SECURITY');
 await client.query('ALTER TABLE '+table+' FORCE ROW LEVEL SECURITY');
 // The permissive policy enables only SELECT/INSERT/UPDATE; restrictive
 // policies always constrain them, even if another permissive policy appears.
 await client.query(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workspace_preferences' AND policyname='tenant_preferences_read') THEN
   CREATE POLICY tenant_preferences_read ON ${table} FOR SELECT USING(true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workspace_preferences' AND policyname='tenant_preferences_fence') THEN
   CREATE POLICY tenant_preferences_fence ON ${table} AS RESTRICTIVE FOR ALL USING(${scopeFit}) WITH CHECK(${scopeFit});
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workspace_preferences' AND policyname='tenant_preferences_insert') THEN
   CREATE POLICY tenant_preferences_insert ON ${table} FOR INSERT WITH CHECK(true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workspace_preferences' AND policyname='tenant_preferences_owner_insert') THEN
   CREATE POLICY tenant_preferences_owner_insert ON ${table} AS RESTRICTIVE FOR INSERT WITH CHECK(${ownerFit});
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workspace_preferences' AND policyname='tenant_preferences_update') THEN
   CREATE POLICY tenant_preferences_update ON ${table} FOR UPDATE USING(true) WITH CHECK(true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workspace_preferences' AND policyname='tenant_preferences_owner_update') THEN
   CREATE POLICY tenant_preferences_owner_update ON ${table} AS RESTRICTIVE FOR UPDATE USING(${ownerFit}) WITH CHECK(${ownerFit});
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='agent_tenant' AND tablename='workspace_preferences' AND policyname='tenant_preferences_no_delete') THEN
   CREATE POLICY tenant_preferences_no_delete ON ${table} AS RESTRICTIVE FOR DELETE USING(false);
  END IF;
 END $$`);
}

const query=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
export async function assertTenantPreferencesRuntime(c){
 const r=await query(c,`SELECT (
  current_user=session_user AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole AND NOT r.rolcreatedb AND NOT r.rolreplication
  AND NOT EXISTS (SELECT 1 FROM pg_roles other WHERE other.oid<>r.oid AND pg_has_role(r.oid,other.oid,'MEMBER'))
  AND NOT EXISTS (SELECT 1 FROM pg_database d WHERE d.datname=current_database() AND d.datdba=r.oid)
  AND NOT EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname IN ('agent_tenant','public') AND n.nspowner=r.oid)
  AND has_schema_privilege(current_user,'agent_tenant','USAGE')
  AND NOT has_schema_privilege(current_user,'agent_tenant','CREATE')
  AND NOT has_schema_privilege(current_user,'public','CREATE')
  AND NOT has_database_privilege(current_user,current_database(),'CREATE')
  AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
    WHERE n.nspname IN ('public','agent_tenant') AND c.relkind IN ('r','p','v','m','f')
     AND (n.nspname='public' OR c.relname NOT IN ('workspaces','memberships','workspace_preferences'))
     AND (has_table_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR has_any_column_privilege(current_user,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')))
  AND NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid
    WHERE n.nspname='agent_tenant' AND c.relname IN ('workspaces','memberships','workspace_preferences') AND c.relowner=r.oid)
  AND NOT EXISTS (SELECT 1 FROM unnest(ARRAY['agent_tenant.workspaces','agent_tenant.memberships']) t(name)
    WHERE NOT has_table_privilege(current_user,t.name,'SELECT') OR NOT row_security_active(t.name)
      OR has_table_privilege(current_user,t.name,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      OR has_any_column_privilege(current_user,t.name,'INSERT,UPDATE,REFERENCES'))
  AND row_security_active('agent_tenant.workspace_preferences')
  AND has_table_privilege(current_user,'agent_tenant.workspace_preferences','SELECT')
  AND has_table_privilege(current_user,'agent_tenant.workspace_preferences','INSERT')
  AND has_table_privilege(current_user,'agent_tenant.workspace_preferences','UPDATE')
  AND NOT has_table_privilege(current_user,'agent_tenant.workspace_preferences','DELETE,TRUNCATE,REFERENCES,TRIGGER')
  AND NOT has_any_column_privilege(current_user,'agent_tenant.workspace_preferences','REFERENCES')
 ) AS safe FROM pg_roles r WHERE rolname=current_user`);
 if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant preferences runtime privilege check failed');
}
const decode=row=>{
 if(!row)return {...defaults};
 const prefs={observationMinutes:row.observation_minutes,density:row.density};
 if(!validPreferences(prefs)||!version(row.version))throw Error('Tenant preference unavailable');
 return {...prefs,version:row.version};
};

export function createTenantPreferenceStore(pool){
 async function transaction(identity,permission,work){
  if(!identity||!id(identity.workspaceId)||!id(identity.principalId))return {status:'denied'};
  // The application layer must supply a verified identity. This store never
  // uses an arbitrary request field, header, legacy namespace or dashboard role.
  const values=[identity.workspaceId,identity.principalId];
  const c=await pool.connect();let committed=false;
  try{
   await query(c,permission==='read'?'BEGIN READ ONLY':'BEGIN');
   await query(c,"SET LOCAL statement_timeout='3s'");await query(c,"SET LOCAL lock_timeout='2s'");
   await assertTenantPreferencesRuntime(c);
   await query(c,"SELECT set_config('slack_agent.tenant_workspace',$1,true),set_config('slack_agent.tenant_principal',$2,true)",values);
   const auth=await query(c,`SELECT m.role FROM agent_tenant.memberships m JOIN agent_tenant.workspaces w ON w.id=m.workspace_id
    WHERE m.workspace_id=$1 AND m.principal_id=$2 AND m.state='active' AND w.state='active'`,values);
   const role=auth.rows.length===1?auth.rows[0].role:null;
   const allowed=permission==='read'?['owner','admin','operator','viewer'].includes(role):role==='owner';
   const result=allowed?await work(c,values[0]):{status:'denied'};
   await query(c,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await query(c,'ROLLBACK');}catch{}c.release(committed?undefined:true);}
 }
 return {
  read:identity=>transaction(identity,'read',async(c,w)=>{
   const r=await query(c,`SELECT observation_minutes,density,version FROM ${table} WHERE workspace_id=$1`,[w]);
   return {status:'ok',preferences:decode(r.rows[0])};
  }),
  save:async(identity,input,expectedVersion)=>{
   if(!validPreferences(input)||!(expectedVersion===null||version(expectedVersion)))return {status:'invalid'};
   return transaction(identity,'write',async(c,w)=>{
    const args=[w,input.observationMinutes,input.density];
    const r=expectedVersion===null?
     await query(c,`INSERT INTO ${table}(workspace_id,observation_minutes,density) VALUES($1,$2,$3)
     ON CONFLICT(workspace_id) DO NOTHING RETURNING observation_minutes,density,version`,args):
     await query(c,`UPDATE ${table} SET observation_minutes=$2,density=$3,version=version+1
      WHERE workspace_id=$1 AND version=$4 AND version<2147483646 RETURNING observation_minutes,density,version`,[...args,expectedVersion]);
    return r.rowCount===1?{status:'saved',preferences:decode(r.rows[0])}:{status:'conflict'};
   });
  }
 };
}
