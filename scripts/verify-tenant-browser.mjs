import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {readFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import https from 'node:https';
import http from 'node:http';
import express from 'express';
import pg from 'pg';
import {createRequire} from 'node:module';
const {chromium}=createRequire(import.meta.url)('playwright');
import {registerDashboardAssets,renderDashboard,dashboardHeaders} from '../src/dashboard/render.js';
import {createDashboardSessionStore} from '../src/services/dashboard-sessions.js';
import {registerDashboardSessionRoutes,sessionDashboardAuth} from '../src/services/dashboard-http-auth.js';
import {createTenantPairingController,pairingConfiguration,registerTenantPairingRoutes} from '../src/services/tenant-pairing.js';
import {registerTenantDataRoutes,tenantDataAvailable} from '../src/services/tenant-data.js';
import {createTenantSessionStore,assertTenantSessionRuntime} from '../src/services/tenant-sessions.js';
import {createTenantPreferenceStore,assertTenantPreferencesRuntime} from '../src/services/tenant-preferences.js';
import {createTenantWorkflowStore,assertTenantWorkflowRuntime} from '../src/services/tenant-workflows.js';
import {createTenantProviderStore,assertTenantProviderRuntime} from '../src/services/tenant-provider-evidence.js';
import {legacyTenantBoundary} from '../src/services/legacy-tenant-boundary.js';

// Refuse any non-disposable database before importing the agent or its DB pool.
const isolated=process.env.SLACK_AGENT_TEST_DATABASE_URI;
let target;try{target=new URL(isolated);}catch{throw Error('Dedicated loopback test database URI required');}
if(!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||!/^\/slack_agent_test_[a-z0-9_]+$/.test(target.pathname)||target.search||!['postgres:','postgresql:'].includes(target.protocol))throw Error('Refusing non-local/non-test database');
process.env.DATABASE_URI=isolated;process.env.DB_SSL_ENABLED='false';
const {SlackAIAgent}=await import('../index.js');
const {default:db,initDatabase,closeDatabase}=await import('../db.js');
const rand=()=>randomBytes(32).toString('base64url');
const screenshots=mkdtempSync(join(tmpdir(),'tenant-browser-proof-'));
let browser,server,external;const pools=[];
try{
 assert.equal((await db.query("SELECT to_regclass('member_analyses') AS relation")).rows[0].relation,null,'Database must start empty');
 await initDatabase();
 const specs=[
 ['session','SELECT,INSERT,UPDATE','login_challenges,browser_sessions',assertTenantSessionRuntime],
 ['preferences','SELECT,INSERT,UPDATE','workspace_preferences',assertTenantPreferencesRuntime],
 ['workflows','SELECT,INSERT','workflow_templates,workflow_revisions,workflow_proposals,workflow_approvals',assertTenantWorkflowRuntime],
 ['providers','SELECT','provider_bindings,provider_binding_revocations,provider_release_evidence',c=>assertTenantProviderRuntime(c,{readOnly:true})]
 ];
 for(const [key,grants,tables,verify] of specs){
  const role='browser_lab_'+key+'_'+randomUUID().replaceAll('-',''),password=rand(),uri=new URL(process.env.DATABASE_URI);uri.username=role;uri.password=password;
  await db.query('CREATE ROLE '+role+' LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD '+ "'"+password+"'");
  await db.query('GRANT USAGE ON SCHEMA agent_tenant TO '+role);
  await db.query('GRANT SELECT ON agent_tenant.workspaces,agent_tenant.memberships TO '+role);
  await db.query('GRANT '+grants+' ON '+tables.split(',').map(t=>'agent_tenant.'+t).join(',')+' TO '+role);
  const p=new pg.Pool({connectionString:uri.toString(),ssl:false,max:2});pools.push(p);const c=await p.connect();try{await verify(c);}finally{c.release();}
 }
 const app=express();server=https.createServer({key:readFileSync(process.env.TEST_TLS_KEY),cert:readFileSync(process.env.TEST_TLS_CERT)},app);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='https://127.0.0.1:'+server.address().port;
 const env={TENANT_PAIRING_ENABLED:'true',TENANT_DATA_ENABLED:'true',TENANT_PAIRING_TEAM_ID:'TBROWSERFIXTURE',TENANT_PAIRING_OWNER_SLACK_ID:'UBROWSERFIXTURE',TENANT_PAIRING_APP_ID:'ABROWSERFIXTURE',SLACK_PRIVATE_CHANNEL_ID:'CBROWSERFIXTURE',SLACK_OPERATOR_IDS:'UBROWSERFIXTURE',DASHBOARD_ORIGIN:origin,DASHBOARD_TOKEN:rand()};
 const cfg=pairingConfiguration(env);
 await db.query("INSERT INTO agent_tenant.workspaces(id,state) VALUES($1,'active')",[cfg.expected.workspaceId]);
 await db.query("INSERT INTO agent_tenant.memberships(workspace_id,principal_id,role,state) VALUES($1,$2,'owner','active')",[cfg.expected.workspaceId,cfg.expected.principalId]);
 const command={command:'/analyze',team_id:cfg.team,user_id:cfg.actor,api_app_id:cfg.app,channel_id:env.SLACK_PRIVATE_CHANNEL_ID};
 const context={teamId:cfg.team,userId:cfg.actor,botId:'BBROWSERFIXTURE',botUserId:'UBROWSERBOT',isEnterpriseInstall:false};
 const auth={ok:true,team_id:cfg.team,user_id:context.botUserId,bot_id:context.botId};
 const channel={ok:true,channel:{id:command.channel_id,is_private:true,is_member:true,is_ext_shared:false,is_shared:false,is_org_shared:false,is_im:false,is_mpim:false,is_archived:false}};
 const agent={ready:true,privateChannelVerified:true,slackConnected:true,tenantPairingRuntime:{verified:true,config:cfg,store:createTenantSessionStore(pools[0])},tenantDataRuntimes:{preferences:{verified:true,store:createTenantPreferenceStore(pools[1])},workflows:{verified:true,store:createTenantWorkflowStore(pools[2])},providers:{verified:true,store:createTenantProviderStore(pools[3],{readOnly:true})}},webClient:{auth:{test:async()=>auth},conversations:{info:async()=>channel}}};
 agent.tenantPairingController=createTenantPairingController(agent,env);
 const handlers=new Map();agent.slackApp={event(){},error(){},action(){},command(name,h){handlers.set(name,h);}};
 Object.assign(process.env,{SLACK_PRIVATE_CHANNEL_ID:env.SLACK_PRIVATE_CHANNEL_ID,SLACK_OPERATOR_IDS:env.SLACK_OPERATOR_IDS});
 SlackAIAgent.prototype.setupSlackEvents.call(agent);
 const legacy=createDashboardSessionStore(db),legacyAuth=sessionDashboardAuth(legacy,env);
 app.use(legacyTenantBoundary);registerDashboardAssets(app);
 registerDashboardSessionRoutes(app,legacy,express.urlencoded({extended:false,limit:'6kb',parameterLimit:2}),env);
 app.get('/dashboard',legacyAuth,(req,res)=>dashboardHeaders(res,true,true).send(renderDashboard({sessionAuthenticated:true,tenantPairingAvailable:agent.tenantPairingController.ready(),totalCount:0,lastUpdated:'Fixture',ready:true})));
 registerTenantPairingRoutes(app,agent.tenantPairingController,legacyAuth,env,{dataAvailable:()=>tenantDataAvailable(agent,env)});
 registerTenantDataRoutes(app,agent,env);
 external=http.createServer((_req,res)=>{res.end('<!doctype html><a id="external" href="'+origin+'/tenant/pair">External pairing link</a>');});
 await new Promise(r=>external.listen(0,'127.0.0.1',r));
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE||undefined,args:['--no-sandbox','--disable-dev-shm-usage','--no-zygote','--single-process','--disable-gpu','--disable-software-rasterizer','--disable-gpu-compositing','--use-gl=disabled','--disable-features=Vulkan']});
 const ctx=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:900}});
 const page=await ctx.newPage();
 page.on('request',r=>{if(r.method()==='POST'&&r.url().startsWith(origin)){const h=r.headers();console.log('Browser POST '+new URL(r.url()).pathname+' origin='+String(h.origin)+' site='+String(h['sec-fetch-site']));}});
 page.on('response',r=>{if(r.request().method()==='POST'&&r.url().startsWith(origin))console.log('Browser POST status '+new URL(r.url()).pathname+' '+r.status());});
 await page.goto('http://localhost:'+external.address().port);
 const responsePromise=page.waitForResponse(r=>r.url()===origin+'/tenant/pair');
 await page.locator('#external').click();
 const response=await responsePromise;assert.equal(response.status(),303);
 await page.waitForURL(origin+'/login');
 await page.locator('[name=username]').fill('admin');await page.locator('[name=password]').fill(env.DASHBOARD_TOKEN);
 await page.locator('form button[type=submit],form button').first().click();
 await page.waitForURL(origin+'/dashboard');
 assert.equal(await page.getByRole('link',{name:'Pair workspace',exact:true}).isVisible(),true);
 await page.getByRole('link',{name:'Pair workspace',exact:true}).click();await page.waitForURL(origin+'/tenant/pair');
 assert.equal(await page.getByRole('button',{name:'Start pairing',exact:true}).isVisible(),true);
 await page.screenshot({path:join(screenshots,'pairing-start.png')});
 await page.getByRole('button',{name:'Start pairing',exact:true}).click();
 await page.waitForURL(origin+'/tenant/pair/start');
 const text=await page.locator('pre').innerText();assert.match(text,/^\/analyze pair [A-Za-z0-9_-]{43}$/);
 let challenge;await handlers.get('/analyze')({command:{...command,text:text.slice('/analyze '.length)},context,ack:async()=>{},respond:async m=>{assert.equal(m.response_type,'ephemeral');challenge=/One-time browser challenge: ([A-Za-z0-9_-]{43})\./.exec(m.text)?.[1];}});
 assert.ok(challenge);
 await page.locator('[name=code]').fill(challenge);await page.locator('[name=confirm]').check();
 await page.getByRole('button',{name:'Confirm pairing',exact:true}).click();await page.waitForURL(origin+'/tenant/session');
 assert.equal(await page.getByText('Verified workspace session',{exact:true}).isVisible(),true);
 await page.getByRole('link',{name:'Open tenant operations console'}).click();await page.waitForURL(origin+'/tenant/data');
 assert.equal(await page.getByRole('heading',{name:'Workspace operations'}).isVisible(),true);
 assert.equal(await page.getByText('Preferences',{exact:true}).isVisible(),true);
 assert.equal(await page.getByText('Workflow registry',{exact:true}).isVisible(),true);
 assert.equal(await page.getByText('Provider quarantine',{exact:true}).isVisible(),true);
 await page.getByText('Workflow registry ready.',{exact:true}).waitFor();
 await page.getByText('Read-only evidence ready.',{exact:true}).waitFor();
 await page.getByText('Preferences ready.',{exact:true}).waitFor();
 await page.screenshot({path:join(screenshots,'tenant-console-empty.png')});
 const expectStatus=async(id,expected)=>{await page.locator('#'+id).getByText(expected,{exact:true}).waitFor();};
 await page.locator('#tenant-window').selectOption('15');await page.locator('#tenant-density').selectOption('compact');
 await page.getByRole('button',{name:'Save preferences',exact:true}).click();
 await expectStatus('tenant-pref-status','Preferences saved.');
 const identity=cfg.expected;
 assert.deepEqual((await agent.tenantDataRuntimes.preferences.store.read(identity)).preferences,{observationMinutes:15,density:'compact',version:0});
 assert.equal(await page.locator('body').getAttribute('data-density'),'compact');
 assert.equal(await page.getByRole('button',{name:'Save preferences',exact:true}).isDisabled(),true);
 // Real competing preference write forces the browser's optimistic version
 // conflict; the UI reloads the new value and does not retry the old mutation.
 assert.equal((await agent.tenantDataRuntimes.preferences.store.save(identity,{observationMinutes:60,density:'comfortable'},0)).status,'saved');
 await page.locator('#tenant-window').selectOption('60');
 await page.getByRole('button',{name:'Save preferences',exact:true}).click();
 await expectStatus('tenant-pref-status','The record changed. Refresh and review before retrying.');
 assert.equal(await page.locator('#tenant-window').inputValue(),'60');
 assert.equal(await page.locator('#tenant-density').inputValue(),'comfortable');
 await page.getByRole('button',{name:'+ Release evidence',exact:true}).click();
 await page.getByRole('button',{name:'+ Recorded diagnostics',exact:true}).click();
 await page.getByRole('button',{name:'Move Recorded diagnostics up',exact:true}).click();
 await page.getByRole('button',{name:'Create template',exact:true}).click();
 await expectStatus('tenant-work-status','Template created.');
 const initial=(await agent.tenantDataRuntimes.workflows.store.list(identity)).templates;
 assert.equal(initial.length,1);assert.deepEqual(initial[0].steps,['database','recorded_diagnostics','release_evidence']);
 await page.getByRole('button',{name:'Propose revision',exact:true}).click();
 await expectStatus('tenant-work-status','Proposal recorded. Execution remains disabled.');
 await page.getByRole('button',{name:'Remove Release evidence',exact:true}).click();
 assert.equal(await page.getByRole('button',{name:'Propose revision',exact:true}).isDisabled(),true);
 await page.getByRole('button',{name:'Save new revision',exact:true}).click();
 await expectStatus('tenant-work-status','New revision saved.');
 await page.getByRole('button',{name:'Propose revision',exact:true}).click();
 await expectStatus('tenant-work-status','Proposal recorded. Execution remains disabled.');
 const ledger=await agent.tenantDataRuntimes.workflows.store.list(identity);
 assert.equal(ledger.templates[0].revision,2);assert.deepEqual(ledger.templates[0].steps,['database','recorded_diagnostics']);
 assert.equal(ledger.proposals.length,2);
 assert.deepEqual(ledger.proposals.find(r=>r.revision===1).steps,['database','recorded_diagnostics','release_evidence']);
 assert.deepEqual(ledger.proposals.find(r=>r.revision===2).steps,['database','recorded_diagnostics']);
 assert.equal(ledger.proposals.every(r=>r.state==='proposed'),true);
 await page.evaluate(()=>window.scrollTo(0,0));
 await page.screenshot({path:join(screenshots,'tenant-console.png'),fullPage:true});
 for(const width of [390,768,1440]){
  await page.setViewportSize({width,height:900});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true,'No horizontal scrolling at '+width);
  assert.equal(await page.getByRole('heading',{name:'Workspace operations'}).isVisible(),true);
  assert.equal(await page.getByRole('button',{name:'Propose revision',exact:true}).isEnabled(),true);
  if(width===390){await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:join(screenshots,'tenant-console-mobile.png'),fullPage:true});}
 }
 for(const path of ['/tenant/data/preferences','/tenant/data/workflows','/tenant/data/providers']){
  const response=page.waitForResponse(r=>r.url()===origin+path);await page.locator('a[href="'+path+'"]').click();assert.equal((await response).status(),200);await page.goto(origin+'/tenant/data');
 }
 assert.equal((await page.goto(origin+'/tenant/session/status')).status(),200);
 await page.goto(origin+'/tenant/data');await page.getByRole('link',{name:'Session',exact:true}).click();
 await page.getByRole('button',{name:'Sign out',exact:true}).click();await page.waitForURL(origin+'/tenant/pair');
 assert.equal((await page.goto(origin+'/tenant/data/preferences')).status(),401);
 console.log('PASS actual Chromium cross-site link, owner login, dashboard link, start pairing, private SDK challenge, confirmation, real PG session, tenant console, actual preference save/conflict, template/reorder/revision/proposal, responsive widths, all data endpoints, logout; secret-free screenshots: '+screenshots);
}catch(e){console.error('Browser rehearsal failed:',e?.name??'Error',String(e?.message??'').replace(/[A-Za-z0-9_-]{43,}/g,'[redacted]').slice(0,300));process.exitCode=1;}
finally{if(browser)await browser.close();if(server)await new Promise(r=>server.close(r));if(external)await new Promise(r=>external.close(r));for(const p of pools)await p.end();await closeDatabase();}
