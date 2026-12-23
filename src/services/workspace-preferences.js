import {createHash} from 'node:crypto';
import {isVerifiedPrivateChannel} from './private-channel.js';
import {exactOrigin,privateHeaders} from './dashboard-http-auth.js';
import {hasDuplicateHeader} from './safety.service.js';

const DEFAULT=Object.freeze({observationMinutes:60,density:'comfortable'});
const namespacePattern=/^[a-f0-9]{64}$/;
const channelPattern=/^[CG][A-Z0-9]{1,79}$/;
const scopedNamespace=channel=>typeof channel==='string'&&channelPattern.test(channel)?createHash('sha256').update('slack-agent:workspace-preferences:v1\0').update(channel).digest('hex'):null;

export function verifiedWorkspaceNamespace(response,configuredChannel){
 return isVerifiedPrivateChannel(response,configuredChannel)?scopedNamespace(configuredChannel):null;
}
export function activeWorkspaceNamespace(agent,env=process.env){
 const scope=scopedNamespace(env.SLACK_PRIVATE_CHANNEL_ID);
 return scope&&agent?.workspacePreferenceNamespace===scope&&agent.privateChannelVerified===true&&agent.ready===true&&agent.readOnly===false&&agent.stopping!==true?scope:null;
}
export function validPreferences(value){
 return value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===2&&Object.hasOwn(value,'observationMinutes')&&Object.hasOwn(value,'density')&&[15,60].includes(value.observationMinutes)&&['compact','comfortable'].includes(value.density);
}
export async function initWorkspacePreferences(client){
 await client.query(`CREATE TABLE IF NOT EXISTS public.workspace_preferences (
   namespace CHAR(64) PRIMARY KEY CHECK(namespace ~ '^[a-f0-9]{64}$'),
   observation_minutes SMALLINT NOT NULL CHECK(observation_minutes IN (15,60)),
   density TEXT NOT NULL CHECK(density IN ('comfortable','compact'))
 )`);
 await client.query('ALTER TABLE public.workspace_preferences ENABLE ROW LEVEL SECURITY');
 await client.query('ALTER TABLE public.workspace_preferences FORCE ROW LEVEL SECURITY');
 // The DO block runs inside the existing migration advisory lock. A separate
 // policy is explicitly scoped even for ordinary SQL roles with table grants.
 await client.query(`DO $$ BEGIN
   IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='workspace_preferences' AND policyname='workspace_preferences_scope_v1') THEN
     CREATE POLICY workspace_preferences_scope_v1 ON public.workspace_preferences
       USING (namespace=current_setting('slack_agent.workspace_namespace',true))
       WITH CHECK (namespace=current_setting('slack_agent.workspace_namespace',true));
   END IF;
 END $$`);
}

const query=(client,text,values=[])=>client.query({text,values,query_timeout:3000});
export function createWorkspacePreferenceStore(pool){
 async function transaction(namespace,work){
  if(typeof namespace!=='string'||!namespacePattern.test(namespace))throw Error('Workspace unavailable');
  const client=await pool.connect();let committed=false;
  try{
   await query(client,'BEGIN');
   await query(client,"SET LOCAL statement_timeout='3s'");
   await query(client,"SET LOCAL lock_timeout='2s'");
   await query(client,"SELECT set_config('slack_agent.workspace_namespace',$1,true)",[namespace]);
   const result=await work(client);await query(client,'COMMIT');committed=true;return result;
  }finally{if(!committed)try{await query(client,'ROLLBACK');}catch{}client.release(committed?undefined:true);}
 }
 const decode=row=>{
  if(!row)return {...DEFAULT,saved:false};
  const value={observationMinutes:row.observation_minutes,density:row.density};
  if(!validPreferences(value))throw Error('Workspace preferences unavailable');
  return {...value,saved:true};
 };
 return {
  get:namespace=>transaction(namespace,async client=>decode((await query(client,'SELECT observation_minutes,density FROM public.workspace_preferences WHERE namespace=$1',[namespace])).rows[0])),
  save:async(namespace,value)=>{
   if(!validPreferences(value))throw Error('Invalid preferences');
   return transaction(namespace,async client=>{
    const r=await query(client,`INSERT INTO public.workspace_preferences(namespace,observation_minutes,density) VALUES($1,$2,$3)
      ON CONFLICT(namespace) DO UPDATE SET observation_minutes=EXCLUDED.observation_minutes,density=EXCLUDED.density
      RETURNING observation_minutes,density`,[namespace,value.observationMinutes,value.density]);
    if(r.rowCount!==1)throw Error('Workspace preferences unavailable');
    return decode(r.rows[0]);
   });
  }
 };
}
export function registerWorkspacePreferences(app,agent,auth,jsonParser,env=process.env){
 const store=agent.workspacePreferenceStore??createWorkspacePreferenceStore(agent.pool);
 const available=()=>activeWorkspaceNamespace(agent,env)!==null;
 const fail=(res,status)=>res.status(status).json({status:'unavailable'});
 const scope=(req,res,next)=>{
  privateHeaders(res);
  if(req.dashboardSession!==true||req.dashboardRole!=='owner')return fail(res,403);
  if(Object.keys(req.query??{}).length!==0||['x-tenant-id','x-workspace-id','x-slack-team-id'].some(header=>req.get(header)!==undefined))return fail(res,400);
  const namespace=activeWorkspaceNamespace(agent,env);if(!namespace)return fail(res,503);
  // Only this captured trusted server context reaches the SQL store; no
  // client IDs, route parameters or custom tenant headers are consulted.
  req.workspacePreferenceScope=namespace;return next();
 };
 const mutation=(req,res,next)=>{
  privateHeaders(res);
  if(!exactOrigin(req,env)||req.get('x-agent-workspace-preferences')!=='save'||hasDuplicateHeader(req,'x-agent-workspace-preferences')||!req.is('application/json'))return fail(res,403);
  return jsonParser(req,res,error=>error?fail(res,400):next());
 };
 const readGate=(req,res,next)=>{
  privateHeaders(res);const site=req.get('sec-fetch-site'),origin=req.get('origin');
  if(req.get('x-agent-workspace-preferences')!=='read'||hasDuplicateHeader(req,'x-agent-workspace-preferences')||(site!==undefined&&site!=='same-origin')||(origin!==undefined&&!exactOrigin(req,env)))return fail(res,403);
  return next();
 };
 app.get('/workspace/preferences',readGate,auth,scope,async(req,res)=>{
  try{return res.json(await store.get(req.workspacePreferenceScope));}catch{return fail(res,503);}
 });
 app.post('/workspace/preferences',mutation,auth,scope,async(req,res)=>{
  if(!validPreferences(req.body))return fail(res,400);
  if(activeWorkspaceNamespace(agent,env)!==req.workspacePreferenceScope)return fail(res,503);
  try{return res.json(await store.save(req.workspacePreferenceScope,req.body));}catch{return fail(res,503);}
 });
 return available;
}
