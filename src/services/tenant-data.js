// Single-owner pilot APIs, deliberately disabled until independently scoped
// TLS credentials are provisioned and their ordinary-role probes pass.
import pg from 'pg';
import express from 'express';
import {databaseConfig} from './db-config.js';
import {privateHeaders,exactOrigin} from './dashboard-http-auth.js';
import {hasDuplicateHeader,escapeHTML} from './safety.service.js';
import {hasExplicitTenantSelector} from './legacy-tenant-boundary.js';
import {TENANT_COOKIE,tenantCookie,pairingConfiguration,tenantBrowserAuthorizationAllowed} from './tenant-pairing.js';
import {createTenantPreferenceStore,assertTenantPreferencesRuntime} from './tenant-preferences.js';
import {createTenantWorkflowStore,assertTenantWorkflowRuntime} from './tenant-workflows.js';
import {createTenantProviderStore,assertTenantProviderRuntime} from './tenant-provider-evidence.js';

const specs={
 preferences:{key:'TENANT_PREFERENCES_DATABASE_URI',role:'slack_agent_tenant_preferences',make:createTenantPreferenceStore,assert:assertTenantPreferencesRuntime,tables:['workspace_preferences']},
 workflows:{key:'TENANT_WORKFLOW_DATABASE_URI',role:'slack_agent_tenant_workflow',make:createTenantWorkflowStore,assert:assertTenantWorkflowRuntime,tables:['workflow_templates','workflow_revisions','workflow_proposals','workflow_approvals']},
 providers:{key:'TENANT_PROVIDER_DATABASE_URI',role:'slack_agent_tenant_provider_reader',make:p=>createTenantProviderStore(p,{readOnly:true}),assert:c=>assertTenantProviderRuntime(c,{readOnly:true}),tables:['provider_bindings','provider_binding_revocations','provider_release_evidence']}
};
const sameTarget=(a,b)=>a.hostname===b.hostname&&(a.port||'5432')===(b.port||'5432')&&a.pathname===b.pathname;
function validatedURI(env,spec,target){
 const uri=env[spec.key];
 if(typeof uri!=='string'||!uri||[env.DATABASE_URI,env.TENANT_DATABASE_URI,env.TENANT_PROVISION_DATABASE_URI,env.TENANT_SESSION_DATABASE_URI,
    ...Object.values(specs).filter(s=>s.key!==spec.key).map(s=>env[s.key])].includes(uri))return null;
 try{
  const config=databaseConfig({DATABASE_URI:uri,DB_SSL_ENABLED:'true'}),u=new URL(config.connectionString);
  if(u.username!==spec.role||!u.password||!sameTarget(u,target))return null;
  return config;
 }catch{return null;}
}
export function createOptionalTenantDataRuntimes(env=process.env){
 if(env.TENANT_DATA_ENABLED!=='true'||!pairingConfiguration(env)||!env.TENANT_SESSION_DATABASE_URI)return null;
 let target;try{target=new URL(databaseConfig({DATABASE_URI:env.TENANT_SESSION_DATABASE_URI,DB_SSL_ENABLED:'true'}).connectionString);}
 catch{return null;}
 if(target.username!=='slack_agent_tenant_session'||!target.password)return null;
 const runtimes={};
 for(const [name,spec] of Object.entries(specs)){
  const config=validatedURI(env,spec,target);if(!config)continue;
  const pool=new pg.Pool({...config,max:2,connectionTimeoutMillis:3000,idleTimeoutMillis:10000});pool.on('error',()=>{});
  const runtime={verified:false,store:spec.make(pool),async probe(){
   const c=await pool.connect();let completed=false;
   try{
    await c.query('BEGIN READ ONLY');await c.query("SET LOCAL statement_timeout='3s'");await spec.assert(c);
    await c.query("SELECT set_config('slack_agent.tenant_workspace','',true),set_config('slack_agent.tenant_principal','',true)");
    const r=await c.query('SELECT '+spec.tables.map(t=>'NOT EXISTS(SELECT 1 FROM agent_tenant.'+t+')').join(' AND ')+' AS safe');
    if(r.rows.length!==1||r.rows[0].safe!==true)throw Error('Tenant data role unavailable');
    await c.query('COMMIT');completed=true;runtime.verified=true;
   }finally{if(!completed)try{await c.query('ROLLBACK');}catch{}c.release(completed?undefined:true);}
  },async close(){runtime.verified=false;await pool.end();}};
  runtimes[name]=runtime;
 }
 return runtimes;
}
export function tenantDataAvailable(agent,env=process.env){
 return env.TENANT_DATA_ENABLED==='true'&&agent.tenantPairingController?.ready()===true&&Object.values(agent.tenantDataRuntimes??{}).some(r=>r.verified===true);
}
const fields=(body,keys)=>body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).length===keys.length&&keys.every(k=>Object.hasOwn(body,k));
const headers=res=>privateHeaders(res).set('Referrer-Policy','same-origin').set('Content-Security-Policy',"default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
const fail=(res,status)=>headers(res).status(status).json({status:'unavailable'});
const response=(res,result)=>{
 const codes={ok:200,saved:200,created:201,proposed:201,approved:200,invalid:400,denied:403,conflict:409};
 if(!Object.hasOwn(codes,result?.status))return fail(res,503);
 return res.status(codes[result.status]).json(result);
};
// Explicitly select safe display fields: no principal, tenant ID, raw
// installation account/repo identifiers, tokens or provider payloads.
const providerView=result=>result.status!=='ok'?result:{status:'ok',
 bindings:result.bindings.map(b=>({provider:b.provider,proofKind:b.proof_kind,state:b.state})),
 evidence:result.evidence.map(e=>({runId:Number(e.run_id),attempt:e.attempt,sha:e.head_sha,conclusion:e.conclusion,updatedAt:e.updated_at}))};
const h=value=>escapeHTML(String(value));
const page=content=>'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tenant operations</title><link rel="stylesheet" href="/dashboard-assets/dashboard.css"></head><body><main id="main"><section class="panel"><div class="panel-head"><div><p class="eyebrow">VERIFIED TENANT PILOT</p><h1>Workspace operations</h1><p class="muted">Scoped records only · no execution or provider routing</p></div><a href="/tenant/session">Session</a></div><div class="ops-grid">'+content+'</div></section></main></body></html>';

export function registerTenantDataRoutes(app,agent,env=process.env){
 let inFlight=0;
 const runtime=name=>agent.tenantDataRuntimes?.[name];
 const enabled=()=>tenantDataAvailable(agent,env);
 const gate=(req,res,next)=>{
  headers(res);
  if(!enabled())return res.status(404).end();
  if(req.originalUrl.includes('?')||hasExplicitTenantSelector(req)||!tenantBrowserAuthorizationAllowed(req)||hasDuplicateHeader(req,'origin')||hasDuplicateHeader(req,'cookie'))return fail(res,400);
  const site=req.get('sec-fetch-site');
  if(req.method==='GET'&&site!==undefined&&site!=='same-origin'&&site!=='none')return fail(res,403);
  return next();
 };
 const parser=express.json({limit:'1kb',strict:true,inflate:false});
 const mutation=(req,res,next)=>exactOrigin(req,env)&&req.is('application/json')&&!hasDuplicateHeader(req,'content-type')?parser(req,res,err=>err?fail(res,400):next()):fail(res,403);
 // Every call starts from the distinct cookie and resolves current role. The
 // receiving store separately checks active membership and permissions in SQL.
 const run=work=>async(req,res)=>{
  if(inFlight>=3)return fail(res,429);inFlight++;
  try{
   const session=await agent.tenantPairingController.resolve(tenantCookie(req,TENANT_COOKIE));
   if(!session||session.role!=='owner'||!session.identity)return fail(res,401);
   if(!enabled())return fail(res,503);
   return await work(req,res,session.identity);
  }catch{return fail(res,503);}finally{inFlight--;}
 };
 const route=(name,work)=>run(async(req,res,identity)=>{
  const selected=runtime(name);if(selected?.verified!==true||!selected.store)return fail(res,503);
  return response(res,await work(selected.store,req,identity));
 });
 app.get('/tenant/data/preferences',gate,route('preferences',(s,_req,i)=>s.read(i)));
 app.post('/tenant/data/preferences',gate,mutation,route('preferences',(s,req,i)=>{
  const b=req.body;if(!fields(b,['observationMinutes','density','expectedVersion']))return {status:'invalid'};
  return s.save(i,{observationMinutes:b.observationMinutes,density:b.density},b.expectedVersion);
 }));
 app.get('/tenant/data/workflows',gate,route('workflows',(s,_req,i)=>s.list(i)));
 app.post('/tenant/data/workflows/templates',gate,mutation,route('workflows',(s,req,i)=>{
  const b=req.body;return fields(b,['templateId','steps'])?s.createTemplate(i,b.templateId,b.steps):{status:'invalid'};
 }));
 app.post('/tenant/data/workflows/revisions',gate,mutation,route('workflows',(s,req,i)=>{
  const b=req.body;return fields(b,['templateId','expectedRevision','steps'])?s.appendRevision(i,b.templateId,b.expectedRevision,b.steps):{status:'invalid'};
 }));
 app.post('/tenant/data/workflows/proposals',gate,mutation,route('workflows',(s,req,i)=>{
  const b=req.body;return fields(b,['runId','templateId','revision'])?s.propose(i,b.runId,b.templateId,b.revision):{status:'invalid'};
 }));
 // No approve/execute or provider-binding/revoke route in single-owner pilot.
 app.get('/tenant/data/providers',gate,route('providers',async(s,_req,i)=>providerView(await s.list(i))));
 app.get('/tenant/data',gate,run(async(_req,res,identity)=>{
  const safe=async(name,method)=>{const r=runtime(name);if(r?.verified!==true)return null;try{const v=await r.store[method](identity);return v.status==='ok'?v:null;}catch{return null;}};
  const pref=await safe('preferences','read'),work=await safe('workflows','list'),providers=await safe('providers','list');
  const card=(name,body,link)=>'<div class="check-provider"><strong>'+name+'</strong><p>'+body+'</p>'+(link?'<a href="'+link+'">View scoped data</a>':'')+'</div>';
  return res.send(page(card('Preferences',pref?h(pref.preferences.observationMinutes)+' min · '+h(pref.preferences.density):'Unavailable',pref?'/tenant/data/preferences':'')+
   card('Workflow registry',work?h(work.templates.length)+' templates · '+h(work.proposals.length)+' proposals':'Unavailable',work?'/tenant/data/workflows':'')+
   card('Provider quarantine',providers?h(providers.bindings.length)+' bindings · '+h(providers.evidence.length)+' signed receipts':'Unavailable',providers?'/tenant/data/providers':'')));
 }));
}
