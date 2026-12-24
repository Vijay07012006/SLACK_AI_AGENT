import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID} from 'node:crypto';
import {neonConfig} from '@neondatabase/serverless';
import {createTenantHttpAccessStore} from '../src/services/tenant-access.js';
import {createOptionalTenantRuntime} from '../src/services/slack-tenant-identity.js';
const fixtureUri=()=>{
 const u=new URL('postgresql://ep-fictional.c-1.us-east-1.aws.neon.tech/neondb');
 u.username='slack_agent_tenant_reader';u.password=randomUUID();return u.toString();
};
test('HTTPS adapter is explicitly opt-in and rejects invalid destination or elevated role',()=>{
 const uri=fixtureUri(),env={TENANT_ACCESS_ENABLED:'true',TENANT_DATABASE_TRANSPORT:'neon_https',TENANT_DATABASE_URI:uri};
 assert.equal(typeof createOptionalTenantRuntime(env)?.probe,'function');
 for(const mutate of [
  e=>e.TENANT_ACCESS_ENABLED='false',e=>e.TENANT_DATABASE_TRANSPORT='other',
  e=>e.TENANT_DATABASE_URI=e.TENANT_DATABASE_URI.replace('slack_agent_tenant_reader','neondb_owner'),
  e=>e.TENANT_DATABASE_URI=e.TENANT_DATABASE_URI.replace('neon.tech','example.org'),
  e=>e.DATABASE_URI=e.TENANT_DATABASE_URI,e=>e.DB_SSL_ENABLED='false'
 ]){const copy={...env};mutate(copy);assert.equal(createOptionalTenantRuntime(copy),null);}
});
test('HTTP store uses a read-only transaction, exact privilege predicate and transaction-local context',async()=>{
 const calls=[],sql={query:(text,values=[])=>({text,values}),transaction:async(queries,options)=>{calls.push({queries,options});return [[],[],[{safe:true}],[{context_set:true}],[{role:'owner'}]];}};
 const s=createTenantHttpAccessStore(sql),w=randomUUID(),p=randomUUID();
 assert.deepEqual(await s.resolve(p,w,'workspace.read'),{allowed:true,role:'owner'});
 const {queries,options}=calls[0];assert.equal(options.readOnly,true);assert.equal(options.fetchOptions.redirect,'error');
 assert.equal(queries[0].text,"SET LOCAL statement_timeout='3s'");assert.equal(queries[1].text,"SET LOCAL lock_timeout='2s'");
 assert.match(queries[2].text,/NOT r.rolbypassrls/);assert.match(queries[3].text,/WITH gate AS MATERIALIZED.*|WITH gate AS MATERIALIZED/s);
 assert.match(queries[3].text,/set_config\('slack_agent.tenant_workspace',\$1,true\)/);assert.match(queries[4].text,/gate.safe/);
 assert.deepEqual(queries[3].values,[w,p]);assert.deepEqual(queries[4].values,[w,p]);
 assert.deepEqual(await s.resolve('bad',w,'workspace.read'),{allowed:false});assert.equal(calls.length,1);
 sql.transaction=async()=>[[],[],[{safe:false}],[],[]];await assert.rejects(s.resolve(p,w,'workspace.read'),/privilege check failed/);
});
test('installed Neon HTTP driver sends a TLS URL, read-only batch and no redirects',async()=>{
 const prior=neonConfig.fetchFunction,priorEndpoint=neonConfig.fetchEndpoint;const calls=[];
 const empty={fields:[],rows:[],rowCount:0,command:'SET'};
 const response=(name,value,oid)=>({fields:[{name,dataTypeID:oid}],rows:[[value]],rowCount:1,command:'SELECT'});
 try{
  neonConfig.fetchFunction=async(url,options)=>{
   const body=JSON.parse(options.body);
   calls.push({url:String(url),redirect:options.redirect,count:body.queries?.length,headers:options.headers});
   return new Response(JSON.stringify({results:[empty,empty,response('safe','t',16),response('ready','t',16)]}),{status:200,headers:{'content-type':'application/json'}});
  };
  const runtime=createOptionalTenantRuntime({TENANT_ACCESS_ENABLED:'true',TENANT_DATABASE_TRANSPORT:'neon_https',TENANT_DATABASE_URI:fixtureUri()});
  assert.equal(await runtime.probe(),true);assert.equal(calls.length,1);assert.equal(calls[0].url,'https://ep-fictional.c-1.us-east-1.aws.neon.tech/sql');assert.equal(calls[0].redirect,'error');assert.equal(calls[0].count,4);
  const headers=new Headers(calls[0].headers);assert.equal(headers.get('Neon-Batch-Read-Only'),'true');
 }finally{neonConfig.fetchFunction=prior;neonConfig.fetchEndpoint=priorEndpoint;}
});
