import {validWorkflowDefinition,WORKFLOW_VERSION,workflowRequestGuards} from './workflow-engine.js';

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[0-9a-f]{3}-[89ab][a-f0-9]{3}-[0-9a-f]{12}$/;
// Canonical UUIDv4 validation includes the exact length.
const idValid=x=>typeof x==='string'&&x.length===36&&UUID.test(x);
const scopeValid=x=>typeof x==='string'&&x.length===64&&/^[a-f0-9]{64}$/.test(x);
const versionValid=x=>Number.isInteger(x)&&x>=0&&x<=1000;
const exactKeys=(value,keys)=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
export const validTemplateSave=x=>exactKeys(x,['id','expectedVersion','steps'])&&idValid(x.id)&&(x.expectedVersion===null||versionValid(x.expectedVersion))&&validWorkflowDefinition(x.steps);
export const validTemplateArchive=x=>exactKeys(x,['id','expectedVersion'])&&idValid(x.id)&&versionValid(x.expectedVersion);

export async function initWorkflowTemplates(c){
 await c.query(`CREATE TABLE IF NOT EXISTS public.workspace_workflow_templates (
  slot SMALLINT PRIMARY KEY CHECK(slot BETWEEN 1 AND 100),
  namespace CHAR(64) NOT NULL CHECK(namespace ~ '^[a-f0-9]{64}$'),
  template_id UUID UNIQUE NOT NULL,
  definition_version TEXT NOT NULL CHECK(definition_version='readiness.v1'),
  steps TEXT[] NOT NULL CHECK(array_ndims(steps)=1 AND array_lower(steps,1)=1 AND cardinality(steps) BETWEEN 1 AND 3
    AND array_position(steps,NULL) IS NULL AND steps[1]='database' AND steps <@ ARRAY['database','release_evidence','recorded_diagnostics']::text[]
    AND (cardinality(steps)<2 OR steps[2]<>'database') AND (cardinality(steps)<3 OR steps[3] NOT IN ('database',steps[2]))),
  version INTEGER NOT NULL DEFAULT 0 CHECK(version BETWEEN 0 AND 1001),
  created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  archived_at TIMESTAMPTZ,
  CHECK(updated_at>=created_at AND (archived_at IS NULL OR archived_at>=updated_at))
 )`);
 await c.query('REVOKE ALL ON public.workspace_workflow_templates FROM PUBLIC');
 await c.query('ALTER TABLE public.workspace_workflow_templates ENABLE ROW LEVEL SECURITY');
 await c.query('ALTER TABLE public.workspace_workflow_templates FORCE ROW LEVEL SECURITY');
 await c.query(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='workspace_workflow_templates' AND policyname='workflow_templates_allow_v1') THEN
   CREATE POLICY workflow_templates_allow_v1 ON public.workspace_workflow_templates USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='workspace_workflow_templates' AND policyname='workflow_templates_scope_v1') THEN
   CREATE POLICY workflow_templates_scope_v1 ON public.workspace_workflow_templates AS RESTRICTIVE USING (namespace=current_setting('slack_agent.workflow_template_namespace',true)) WITH CHECK (namespace=current_setting('slack_agent.workflow_template_namespace',true));
  END IF;
 END $$`);
}
const query=(c,text,values=[])=>c.query({text,values,query_timeout:3000});
const projection='template_id,definition_version,steps,version,created_at,updated_at,archived_at';
const normalize=r=>{
 if(!r||!idValid(r.template_id)||r.definition_version!==WORKFLOW_VERSION||!validWorkflowDefinition(r.steps)||!Number.isInteger(r.version)||r.version<0||r.version>1000||
  !(r.created_at instanceof Date)||!Number.isFinite(r.created_at.getTime())||!(r.updated_at instanceof Date)||!Number.isFinite(r.updated_at.getTime())||r.archived_at!==null)throw Error('Workflow template unavailable');
 return {id:r.template_id,definitionVersion:r.definition_version,steps:r.steps,version:r.version,createdAt:r.created_at.toISOString(),updatedAt:r.updated_at.toISOString()};
};
export function createWorkflowTemplateStore(pool){
 async function transaction(scope,work){
  if(!scopeValid(scope))throw Error('Workflow template scope unavailable');
  const c=await pool.connect();let commit=false;
  try{
   await query(c,'BEGIN');await query(c,"SET LOCAL statement_timeout='3s'");await query(c,"SET LOCAL lock_timeout='2s'");
   await query(c,"SELECT set_config('slack_agent.workflow_template_namespace',$1,true)",[scope]);
   const v=await work(c);await query(c,'COMMIT');commit=true;return v;
  }finally{if(!commit)try{await query(c,'ROLLBACK');}catch{}c.release(commit?undefined:true);}
 }
 return {
  list:scope=>transaction(scope,async c=>(await query(c,`SELECT ${projection} FROM public.workspace_workflow_templates WHERE namespace=$1 AND archived_at IS NULL ORDER BY updated_at DESC,template_id LIMIT 10`,[scope])).rows.map(normalize)),
  save:async(scope,body)=>{
   if(!validTemplateSave(body))return {status:'invalid'};
   const {id,expectedVersion,steps}=body;
   return transaction(scope,async c=>{
    await query(c,"SELECT pg_advisory_xact_lock(hashtext('slack-agent-workflow-templates-v1'))");
    if(expectedVersion!==null){
     const r=await query(c,`UPDATE public.workspace_workflow_templates SET steps=$3,version=version+1,updated_at=clock_timestamp() WHERE namespace=$1 AND template_id=$2 AND archived_at IS NULL AND version=$4 AND version<1000 RETURNING ${projection}`,[scope,id,steps,expectedVersion]);
     return r.rowCount===1?{status:'updated',template:normalize(r.rows[0])}:{status:'conflict'};
    }
    // Archived definitions only; immutable workflow run snapshots are never deleted.
    await query(c,"DELETE FROM public.workspace_workflow_templates WHERE archived_at<clock_timestamp()-INTERVAL '30 days'");
    const prior=(await query(c,`SELECT ${projection} FROM public.workspace_workflow_templates WHERE namespace=$1 AND template_id=$2`,[scope,id])).rows[0];
    if(prior)return prior.archived_at===null&&JSON.stringify(prior.steps)===JSON.stringify(steps)?{status:'existing',template:normalize(prior)}:{status:'conflict'};
    const capacity=await query(c,"SELECT count(*)<10 AS available FROM public.workspace_workflow_templates WHERE namespace=$1 AND archived_at IS NULL",[scope]);
    if(capacity.rows[0]?.available!==true)return {status:'capacity'};
    const r=await query(c,`INSERT INTO public.workspace_workflow_templates(slot,namespace,template_id,definition_version,steps)
     SELECT n,$1,$2,'readiness.v1',$3 FROM generate_series(1,100) n WHERE NOT EXISTS(SELECT 1 FROM public.workspace_workflow_templates t WHERE t.slot=n)
     ORDER BY n LIMIT 1 ON CONFLICT DO NOTHING RETURNING ${projection}`,[scope,id,steps]);
    return r.rowCount===1?{status:'created',template:normalize(r.rows[0])}:{status:'capacity_or_conflict'};
   });
  },
  archive:async(scope,body)=>{
   if(!validTemplateArchive(body))return {status:'invalid'};
   return transaction(scope,async c=>{
    const r=await query(c,`UPDATE public.workspace_workflow_templates SET archived_at=clock_timestamp(),version=version+1
     WHERE namespace=$1 AND template_id=$2 AND version=$3 AND archived_at IS NULL AND version<=1000 RETURNING template_id`,[scope,body.id,body.expectedVersion]);
    return {status:r.rowCount===1?'archived':'conflict'};
   });
  }
 };
}
export function registerWorkflowTemplateRoutes(app,agent,auth,jsonParser,env=process.env){
 const store=agent.workflowTemplateStore??createWorkflowTemplateStore(agent.pool);
 const {scope,fail,gate,readGate,mutation}=workflowRequestGuards(agent,jsonParser,env);
 app.get('/workflows/templates',readGate,auth,gate,async(req,res)=>{
  try{return res.json({templates:await store.list(req.workflowScope)});}catch{return fail(res,503);}
 });
 for(const action of ['save','archive']){
  app.post('/workflows/templates/'+action,mutation,auth,gate,async(req,res)=>{
   if(!(action==='save'?validTemplateSave:validTemplateArchive)(req.body))return fail(res,400);
   if(scope()!==req.workflowScope)return fail(res,503);
   try{const r=await store[action](req.workflowScope,req.body);return res.status(r.status==='created'?201:['existing','updated','archived'].includes(r.status)?200:r.status==='invalid'?400:409).json(r);}catch{return fail(res,503);}
  });
 }
}
