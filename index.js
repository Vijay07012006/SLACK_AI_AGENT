import {createOptionalTenantDataRuntimes,registerTenantDataRoutes,tenantDataAvailable} from './src/services/tenant-data.js';
import {createOptionalTenantPairing,createTenantPairingController,registerTenantPairingRoutes} from './src/services/tenant-pairing.js';
import {legacyTenantBoundary,assertSingleWorkspaceMode} from './src/services/legacy-tenant-boundary.js';
import {registerSlackOAuthRoutes} from './src/services/slack-oauth-readiness.js';
import {registerConnectorCatalog} from './src/services/connector-catalog.js';
import {registerObservationHistory} from './src/services/observation-history.js';
import {activeWorkspaceNamespace} from './src/services/workspace-preferences.js';
import {registerIncidentRoutes} from './src/services/incident-management.js';
import {registerEvaluationRoutes} from './src/services/evaluation-history.js';
import {slackProjectSearch,slackSearchResponse,registerKnowledgeSearch} from './src/services/grounded-search.js';
import {registerWorkflowTemplateRoutes} from './src/services/workflow-templates.js';
import {registerWorkflowRoutes} from './src/services/workflow-engine.js';
import {registerGithubReleaseWebhook,githubReleaseScope,readGithubReleaseEvidence,releaseEventConfig} from './src/services/github-release-events.js';
import {createOptionalTenantRuntime,tenantAccessStatus} from './src/services/slack-tenant-identity.js';
import { registerWorkspacePreferences,verifiedWorkspaceNamespace } from './src/services/workspace-preferences.js';
import { observabilityFor,observeOwnerMutation,observeCommandResult,scopedObservabilityFor } from './src/services/observability.js';
import { isVerifiedPrivateChannel } from './src/services/private-channel.js';
import { readIntegrationHistory } from './src/dashboard/integration-history.js';
import { buildSecurityCenterStatus } from './src/dashboard/security-center.js';
import { renderDashboard, renderViewerDashboard, demoDashboardView, dashboardHeaders, registerDashboardAssets } from './src/dashboard/render.js';
import { verifyCRMWrite, runOperationsQA } from './src/services/operations-qa.js';
import { answerOperationsQuestion, operationsQAResponse } from './src/services/operations-questions.js';
import { answerProjectDocs, projectDocsResponse } from './src/services/project-docs.js';
import { projectGuide, projectGuideResponse } from './src/services/project-guide.js';
import { createKnowledgeGroqRanker, projectKnowledge, projectKnowledgeResponse } from './src/services/project-knowledge.js';
import { incidentTriage, incidentTriageResponse } from './src/services/incident-triage.js';
import { releaseIntelligence, releaseIntelligenceResponse } from './src/services/release-intelligence.js';
import { checkProduction } from './src/services/production-check.js';
import { checkSlackHistoryScope } from './src/services/slack-scope-check.js';
import { pathToFileURL } from 'node:url';
import { isOperator, dashboardMutationGuard } from './src/services/safety.service.js';
import { registerOperationsActions } from './src/services/operations-actions.js';
import { registerDashboardPasskeyRoutes } from './src/services/dashboard-passkeys.js';
import { createDashboardSessionStore } from './src/services/dashboard-sessions.js';
import { registerDashboardSessionRoutes, sessionDashboardAuth, sessionMutationOrigin } from './src/services/dashboard-http-auth.js';
import 'express-async-errors';
import pkg from "@slack/bolt";
const { App } = pkg;
import { WebClient } from "@slack/web-api";
import express from "express";
import dotenv from "dotenv";
import PQueue from 'p-queue';
import { google } from "googleapis";
import pool, { initDatabase, closeDatabase } from "./db.js";
import logger from "./src/services/logger.js";
import { analyzeWithAI, createGroqRunnable } from "./src/services/ai.service.js";

dotenv.config();

// ---------- Environment validation ----------
function validateEnvironment() {
assertSingleWorkspaceMode();
const requiredEnvVars = [
  "SLACK_BOT_TOKEN",
  "SLACK_SIGNING_SECRET",
  "SLACK_APP_TOKEN",
  "GROQ_API_KEY",
  "DATABASE_URI",
  "SLACK_PRIVATE_CHANNEL_ID",
  "COMPANY_NAME",
  "COMPANY_PRODUCT"
];

for (const envVar of requiredEnvVars) {
  if (!process.env[envVar]) {
    if (envVar === "COMPANY_NAME" || envVar === "COMPANY_PRODUCT") {
      const defaultVal = envVar === "COMPANY_NAME" ? "Our Company" : "Our Product";
      process.env[envVar] = defaultVal;
      logger.warn(`Missing environment variable: ${envVar}. Falling back to default: "${defaultVal}"`);
    } else {
      logger.error(`Missing required environment variable: ${envVar}`);
      throw new Error("Missing required configuration: " + envVar);
    }
  }
}

}

function safeFailureCode(error){
 const code=String(error?.data?.error??error?.code??'unknown');
 return /^[a-zA-Z0-9_]{1,60}$/.test(code)?code:'unknown';
}

export class SlackAIAgent {
  constructor() {
    validateEnvironment();
    this.app = express();
    this.slackApp = new App({
      token: process.env.SLACK_BOT_TOKEN,
      signingSecret: process.env.SLACK_SIGNING_SECRET,
      socketMode: true,
      appToken: process.env.SLACK_APP_TOKEN,
    });
    this.webClient = new WebClient(process.env.SLACK_BOT_TOKEN,{timeout:10000,retryConfig:{retries:0},rejectRateLimitedCalls:true});
    
    // Configurable Groq Model
    const modelName = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
    logger.info(`Initializing Groq chat client with model: ${modelName}`);
    this.groq = createGroqRunnable(process.env.GROQ_API_KEY,modelName);
    this.knowledgeRank = createKnowledgeGroqRanker(process.env.GROQ_API_KEY,modelName);

    // P-Queue for Slack Events (Bug 11)
    this.queue = new PQueue({ concurrency: 1 });
    this.maxQueue = 100; this.metrics = {queued:0,completed:0,rejected:0,failed:0}; this.ready = false; this.stopping = false;
    logger.info("Initializing PQueue with concurrency 1");

    // Google Sheets Auth Setup
    if (process.env.GOOGLE_CREDENTIALS) {
      try {
        this.sheetsAuth = new google.auth.GoogleAuth({
          credentials: JSON.parse(process.env.GOOGLE_CREDENTIALS),
          scopes: ['https://www.googleapis.com/auth/spreadsheets'],
        });
        logger.info("Initialized Google Sheets Auth client");
      } catch (error) {
        logger.error("Failed to initialize Google Sheets Auth");
      }
    } else {
      logger.warn("GOOGLE_CREDENTIALS is not defined in environment variables");
    }

    this.readOnly = process.env.PRODUCTION_READ_ONLY === "true";
    // Legacy flags cannot confer member consent or activate outreach.
    this.autonomousEnabled = false;
    this.pool = pool;
    this.tenantRuntime = createOptionalTenantRuntime();
    this.tenantPairingRuntime=createOptionalTenantPairing();
    this.tenantPairingController=createTenantPairingController(this);
    this.tenantDataRuntimes=createOptionalTenantDataRuntimes();
    logger.info("Tenant access startup: "+(process.env.TENANT_ACCESS_ENABLED!=='true'?'disabled':this.tenantRuntime?'configured':'invalid_configuration'));
    this.dependencies = {analyzeWithAI};
    logger.info(`Autonomous Decision Engine enabled: ${this.autonomousEnabled}`);

    this.setupSlackEvents();
    this.setupExpress();
  }

  async enqueue(task) {
    const metrics=this.metrics??(this.metrics={queued:0,completed:0,rejected:0,failed:0});
    if(this.stopping || (Number(this.queue.size)||0)+(Number(this.queue.pending)||0)>=(this.maxQueue??100)){
      metrics.rejected++; throw new Error('Work queue unavailable or full');
    }
    metrics.queued++;
    try { const result=await this.queue.add(task); metrics.completed++; return result; }
    catch(error){metrics.failed++;throw error;}
  }

  async verifySheet(){
    const auth=await this.sheetsAuth.getClient();
    const sheets=google.sheets({version:'v4',auth});
    await sheets.spreadsheets.get({spreadsheetId:process.env.GOOGLE_SHEET_ID,fields:'spreadsheetId'},{timeout:10000});
  }

  async verifyCRMWrite(){
    const auth=await this.sheetsAuth.getClient();const sheets=google.sheets({version:'v4',auth});
    return verifyCRMWrite(sheets.spreadsheets,process.env.GOOGLE_SHEET_ID);
  }

  // No live subject-consent workflow is implemented. Keep legacy direct entry
  // points fail-closed even if called outside a Slack handler. Synthetic provider
  // checks use a separate fixed-fixture path above, never these methods.
  async appendCRM(){ return false; }
  async syncCRM(){ return 'consent_required'; }

  setupSlackEvents() {
    observabilityFor(this);
    // Acknowledge old subscribed event types without inspecting event payloads,
    // looking up profiles, queueing work, or persisting any member information.
    this.slackApp.event("team_join", async () => {});
    this.slackApp.event("member_joined_channel", async () => {});

    this.slackApp.error(async (error) => {
      logger.error('Slack error');
    });

    // Slash Command: /analyze
    this.slackApp.command("/analyze", async ({ command, ack, respond, client, context }) => {
      await ack();
      const say = message => respond({...typeof message === "string" ? {text:message} : message,response_type:"ephemeral",unfurl_links:false,unfurl_media:false});
      if (this.stopping || !isOperator(command.user_id, command.channel_id)) { await say("Not authorized for private operations."); return; }
      // Only fixed command labels and normalized outcome enums are captured.
      // Unauthorized initial gate and fresh channel denials never count.
      const observedScope=activeWorkspaceNamespace(this);
      if(observedScope)scopedObservabilityFor(this,observedScope);
      const reply=async(label,started,status,message)=>{
        try{await say(message);observeCommandResult(this,label,status,started,{scope:observedScope});}
        catch(error){observeCommandResult(this,label,status,started,{replyFailed:true,scope:observedScope});throw error;}
      };
      try {
        const text = (command.text || "").trim();
        if (/^pair(?:\s|$)/i.test(text)) {
          const match=/^pair ([A-Za-z0-9_-]{43})$/.exec(text);
          const code=match?await this.tenantPairingController?.slack(command,context,match[1]):null;
          await say(code?{text:"One-time browser challenge: "+code+". Enter it only in the browser pairing page you initiated.",mrkdwn:false}:"Tenant pairing unavailable or not authorized.");
          return;
        }
        if (/^search(?:\s|$)/i.test(text)) {
          const result=await slackProjectSearch(this,{userId:command.user_id,channelId:command.channel_id,query:text.slice(6).trim()});
          await say(slackSearchResponse(result));
          return;
        }
        if (/^access(?:\s|$)/i.test(text)) {
          if (text.toLowerCase()!=='access') { await say('Usage: /analyze access'); return; }
          const result=await tenantAccessStatus(this,{command,context},process.env,code=>logger.info('Tenant access check: '+code));
          await say(result.status==='authorized'?'Workspace access verified: '+result.role+'. Read-only identity check; no action executed.':result.status==='cooldown'?'Workspace access check cooling down. Try again shortly.':'Workspace access unavailable or not authorized.');
          return;
        }
        // Status-only bounded ledger review; no provider check or mutation.
        if (/^triage(?:\s|$)/i.test(text)) {
          const started=performance.now();
          const result=await incidentTriage(this,{userId:command.user_id,channelId:command.channel_id,text});
          await reply('slack_triage',started,result.status,incidentTriageResponse(result));
          return;
        }
        // Fixed public repository release evidence; never an arbitrary URL.
        if (/^release(?:\s|$)/i.test(text)) {
          const started=performance.now();
          const result=await releaseIntelligence(this.webClient,{userId:command.user_id,channelId:command.channel_id,text,ready:this.ready,stopping:this.stopping});
          await reply('slack_release',started,result.status,releaseIntelligenceResponse(result));
          return;
        }
        // Explicit model-assisted ordering of fixed public guide evidence.
        if (/^knowledge(?:\s|$)/i.test(text)) {
          const started=performance.now();
          const result=await projectKnowledge(this,{userId:command.user_id,channelId:command.channel_id,question:text.slice(9).trim()});
          await reply('slack_knowledge',started,result.status,projectKnowledgeResponse(result));
          return;
        }
        // Reviewed, pinned public project guide; never execute user text.
        if (/^guide(?:\s|$)/i.test(text)) {
          const started=performance.now();
          const result=await projectGuide(this,{userId:command.user_id,channelId:command.channel_id,question:text.slice(5).trim()});
          await reply('slack_guide',started,result.status,projectGuideResponse(result));
          return;
        }
        // Curated public project docs, distinct from private Slack-note retrieval.
        // Same existing authorization and scope; separate process-local cooldown.
        if (/^docs(?:\s|$)/i.test(text)) {
          const started=performance.now();
          if (process.env.OPERATIONS_QA_ENABLED !== 'true') { await reply('slack_docs',started,'denied',projectDocsResponse({status:'denied'})); return; }
          if (!this.ready || this.stopping) { await reply('slack_docs',started,'unavailable',projectDocsResponse({status:'unavailable'})); return; }
          if (this.projectDocsInFlight || Date.now()-(this.lastProjectDocsAt??0)<60000) {
            await reply('slack_docs',started,'cooldown',"Project documentation cooldown: try again in one minute."); return;
          }
          this.projectDocsInFlight=true; this.lastProjectDocsAt=Date.now();
          try {
            const result=await answerProjectDocs(this.webClient,{userId:command.user_id,channelId:command.channel_id,question:text.slice(4).trim()});
            await reply('slack_docs',started,result.status,projectDocsResponse(result));
          } finally { this.projectDocsInFlight=false; }
          return;
        }

        // Explicit operational evidence lookup; no member writes, model call or broadcast.
        if (/^ask(?:\s|$)/i.test(text)) {
          const started=performance.now();
          if (process.env.OPERATIONS_QA_ENABLED !== 'true') { await reply('slack_ask',started,'denied',operationsQAResponse({status:'denied'})); return; }
          if (!this.ready || this.stopping) { await reply('slack_ask',started,'unavailable',operationsQAResponse({status:'unavailable'})); return; }
          if (this.operationsQAInFlight || Date.now()-(this.lastOperationsQAAt??0)<60000) {
            await reply('slack_ask',started,'cooldown',"Operational Q&A cooldown: try again in one minute."); return;
          }
          this.operationsQAInFlight=true; this.lastOperationsQAAt=Date.now();
          try {
            const result=await answerOperationsQuestion(this.webClient,{userId:command.user_id,channelId:command.channel_id,question:text.slice(3).trim()});
            await reply('slack_ask',started,result.status,operationsQAResponse(result));
          } finally { this.operationsQAInFlight=false; }
          return;
        }

        // Operator access does not establish the data subject's consent.
        // No lookup (including historical records), inference, research or write.
        await say("Member analysis is disabled pending a verified purpose-specific consent workflow. Use /analyze ask for operational notes or /analyze docs help for project documentation, or /analyze guide help for reviewed project guidance, or /analyze knowledge help for model-assisted evidence ordering, or /analyze release for public CI evidence, or /analyze triage for recorded operational incident evidence.");

      } catch (error) {
        logger.error('Error in /analyze command');
        await say("Analysis unavailable; manual review required.");
      }
    });

    // Stale historical Slack buttons must not read or modify member records.
    for (const action of ['crm_add','ignore']) {
      this.slackApp.action(action, async ({ack,body,respond})=>{
        await ack();
        if (!respond) return;
        const authorized=!this.stopping&&isOperator(body.user?.id,body.channel?.id??body.container?.channel_id);
        await respond({text:authorized?'Member operations disabled pending verified purpose-specific consent.':'Not authorized.',response_type:'ephemeral'});
      });
    }
  }

  setupExpress() {
    observabilityFor(this);
    this.app.disable("x-powered-by");
    this.app.use(legacyTenantBoundary);
    registerDashboardAssets(this.app);
    const sessionStore=this.dashboardSessionStore??createDashboardSessionStore(this.pool);
    const auth=(allowViewer=false)=>sessionDashboardAuth(sessionStore,process.env,{allowViewer});
    registerTenantPairingRoutes(this.app,this.tenantPairingController,auth(),process.env,{dataAvailable:()=>tenantDataAvailable(this)});
    registerTenantDataRoutes(this.app,this);
    const passkeysAvailable=registerDashboardPasskeyRoutes(this.app,this,auth(),express.json({limit:"32kb",strict:true}));
    registerDashboardSessionRoutes(this.app,sessionStore,express.urlencoded({extended:false,limit:"6kb",parameterLimit:2}),process.env,{passkeysAvailable});
    registerOperationsActions(this.app,this,auth(),sessionMutationOrigin());
    const workspacePreferencesAvailable=registerWorkspacePreferences(this.app,this,auth(),express.json({limit:'512b',strict:true}));
    registerGithubReleaseWebhook(this.app,this,express.raw({type:'application/json',limit:'256kb',inflate:false}));
    const workflowsAvailable=registerWorkflowRoutes(this.app,this,auth(),express.json({limit:'1kb',strict:true}));
    registerWorkflowTemplateRoutes(this.app,this,auth(),express.json({limit:'1kb',strict:true}));
    registerSlackOAuthRoutes(this.app,this,auth(),express.json({limit:'512b',strict:true}));
    registerConnectorCatalog(this.app,this,auth());
    registerObservationHistory(this.app,this,auth(),express.json({limit:'512b',strict:true}));
    registerIncidentRoutes(this.app,this,auth(),express.json({limit:'512b',strict:true}));
    registerEvaluationRoutes(this.app,this,auth(),express.json({limit:'512b',strict:true}));
    const knowledgeSearchAvailable=registerKnowledgeSearch(this.app,this,auth(),express.json({limit:'1kb',strict:true}));
    this.app.get("/demo",(_req,res)=>process.env.DEMO_ENABLED==="true"?dashboardHeaders(res).send(renderDashboard(demoDashboardView())):res.sendStatus(404));

    // Health check
    this.app.get("/health", (req, res) => {
      res.json({ status: "alive", timestamp: new Date().toISOString() });
    });

    // Readiness is deliberately different from liveness and does not expose provider details.
    this.app.get('/ready', async (_req,res)=>{
      if(!this.ready||this.stopping)return res.status(503).json({status:'not_ready'});
      let timeout;
      try{
        await Promise.race([this.pool.query({text:'SELECT 1',query_timeout:2000}),new Promise((_,reject)=>{timeout=setTimeout(()=>reject(new Error('readiness timeout')),2500);})]);
        return res.json({status:'ready'});
      }catch{return res.status(503).json({status:'not_ready'});}
      finally{clearTimeout(timeout);}
    });
    this.app.get('/status',auth(),(_req,res)=>res.json({ready:!!this.ready&&!this.stopping,mode:this.readOnly?'production_read_only':this.autonomousEnabled?'automatic_configured':'manual',slackSocket:this.slackConnected===true,privateChannelVerified:this.privateChannelVerified===true,queue:{waiting:Number(this.queue?.size)||0,running:Number(this.queue?.pending)||0,limit:this.maxQueue??100},metrics:this.metrics??{queued:0,completed:0,rejected:0,failed:0}}));

    // Operator-triggered provider check. No arbitrary message, recipients or records.
    this.app.post('/ops/self-test',sessionMutationOrigin(),auth(),dashboardMutationGuard,observeOwnerMutation(this,'integration_check'),async(req,res)=>{
      if(!this.ready||this.stopping)return res.status(503).json({status:'not_ready'});
      if(this.checkRunning||Date.now()-(this.lastCheckAt??0)<300000)return res.status(429).json({status:'cooldown'});
      this.checkRunning=true;this.lastCheckAt=Date.now();
      try{const checks=await checkProduction(this);return res.json({checkedAt:new Date().toISOString(),checks});}
      finally{this.checkRunning=false;}
    });

    // Web Dashboard
    this.app.get("/dashboard", auth(true), async (req, res) => {
      let client = null;
      try {
        client = await this.pool.connect();
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout = '5s'");
        if(req.dashboardRole==='viewer'){
          // Deliberately narrow aggregate: no names, roles, individual scores,
          // timestamps, CRM states, provider status, queue metrics or audit rows.
          const aggregate=await client.query('SELECT COUNT(*) AS count FROM member_analyses');
          await client.query('COMMIT');
          return dashboardHeaders(res,false,req.dashboardSession===true).send(renderViewerDashboard(Number(aggregate.rows[0]?.count),{sessionAuthenticated:req.dashboardSession===true}));
        }
        const total = await client.query('SELECT COUNT(*) FROM member_analyses');
        const totalCount = Number(total.rows[0]?.count)||0;
        const lastUpdated = new Date().toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',dateStyle:'medium',timeStyle:'short'
        });
        const qa=!this.readOnly&&this.ready?(await client.query("SELECT started_at,finished_at,results FROM operations_qa_runs WHERE run_id NOT LIKE 'integration-check-%' ORDER BY started_at DESC LIMIT 1")).rows[0]:null;
        const providerHistory=!this.readOnly&&this.ready?await readIntegrationHistory(client):null;
        let githubRelease=null;
        if(req.dashboardSession===true){
          const scope=githubReleaseScope(this);
          githubRelease={status:scope?'available':releaseEventConfig(process.env)?'unavailable':'disabled',events:[]};
          if(scope){
            await client.query('SAVEPOINT github_release_read');
            try{githubRelease.events=await readGithubReleaseEvidence(client,scope);}
            catch{await client.query('ROLLBACK TO SAVEPOINT github_release_read');githubRelease.status='unavailable';}
            await client.query('RELEASE SAVEPOINT github_release_read');
          }
        }
        await client.query('COMMIT');
        const securityStatus=buildSecurityCenterStatus(this,process.env,{dashboardReadSucceeded:true});
        dashboardHeaders(res,true,req.dashboardSession===true).send(renderDashboard({sessionAuthenticated:req.dashboardSession===true,totalCount,lastUpdated,autoEnabled:this.autonomousEnabled,readOnly:this.readOnly,ready:this.ready,metrics:this.metrics,qa,providerHistory,privateChannelVerified:this.privateChannelVerified,slackConnected:this.slackConnected,securityStatus,githubRelease,workflowsEnabled:req.dashboardSession===true&&workflowsAvailable(),knowledgeSearchEnabled:req.dashboardSession===true&&knowledgeSearchAvailable(),observability:req.dashboardSession===true?observabilityFor(this).snapshot():null,passkeyEnabled:req.dashboardSession===true&&passkeysAvailable(),tenantPairingAvailable:req.dashboardSession===true&&this.tenantPairingController?.ready()===true,workspacePreferencesEnabled:req.dashboardSession===true&&workspacePreferencesAvailable()}));
      } catch (error) {
        if(client)try{await client.query('ROLLBACK');}catch{}
        res.status(500).send('Dashboard unavailable');
      } finally {
        if (client) {
          client.release();
        }
      }
    });

    // Global error handler
    this.app.use((err, req, res, next) => {
      logger.error('Express error');
      res.status(500).json({ error: "Internal Server Error" });
    });
  }

  // Legacy callable entry points deliberately fail closed. No runtime flag,
  // supplied member ID, operator authorization, or historical analysis grants
  // consent; there is no real-member processing pathway in this release.
  async analyzeAndPostMember(){ return null; }
  async sendAutoDM(){ return false; }
  async tagSalesTeam(){ return false; }
  async makeAutonomousDecision(){ return 'consent_required'; }
  async sendDailyDigest(){ return false; }

  // ---------- Start bot (Slack first, then Express) ----------
  async start() {
    try {
      logger.info("Initializing database...");
      // Read-only release must serve the real dashboard even if Slack fails.
      if (this.readOnly) {
        try { await this.pool.query({text:'SELECT 1',query_timeout:5000}); }
        catch(error){logger.error('Production database read failed: '+safeFailureCode(error));throw error;}
      }
      try {
        const channel = await this.webClient.conversations.info({ channel: process.env.SLACK_PRIVATE_CHANNEL_ID });
        this.privateChannelVerified=isVerifiedPrivateChannel(channel,process.env.SLACK_PRIVATE_CHANNEL_ID);
        this.workspacePreferenceNamespace=verifiedWorkspaceNamespace(channel,process.env.SLACK_PRIVATE_CHANNEL_ID);
      } catch(error) {this.privateChannelVerified=false;this.workspacePreferenceNamespace=null;logger.warn('Slack channel lookup: '+safeFailureCode(error));}
      if(!this.privateChannelVerified&&!this.readOnly)throw new Error('Configured Slack operations channel must be private and bot must belong to it');
      if(!this.privateChannelVerified)logger.warn('Slack operations channel not verified private; member writes remain disabled');
      if (!this.readOnly) await initDatabase();
      try{await this.slackApp.start();this.slackConnected=true;logger.info('Slack bot successfully started');}
      catch(error){this.slackConnected=false;logger.warn('Slack socket not connected: '+safeFailureCode(error));if(!this.readOnly)throw error;}
      this.ready=true;
      // A single bounded HTTPS reader probe checks the dedicated login and
      // unscoped RLS independently of Slack commands. No identities or rows
      // are requested or logged; failure never blocks the existing agent.
      if(this.tenantRuntime?.probe&&!this.tenantProbePromise){
        this.tenantProbePromise=this.tenantRuntime.probe().then(()=>logger.info('Tenant reader startup probe: passed'))
          .catch(()=>logger.warn('Tenant reader startup probe: failed'));
      }

      if(this.tenantPairingRuntime&&!this.tenantPairingProbePromise){
        this.tenantPairingProbePromise=this.tenantPairingRuntime.probe().then(()=>logger.info('Tenant pairing startup probe: passed')).catch(()=>logger.warn('Tenant pairing startup probe: failed'));
      }
      for(const [name,runtime] of Object.entries(this.tenantDataRuntimes??{})){
        runtime.probe().then(()=>logger.info('Tenant '+name+' startup probe: passed')).catch(()=>logger.warn('Tenant '+name+' startup probe: failed'));
      }
      // Legacy member digests and outreach follow-ups are not scheduled,
      // regardless of previously configured environment flags.
      this.cronTasks = [];

      // Then start Express server
      const port = process.env.PORT || 3000;
      this.server = this.app.listen(port, () => {
        logger.info(`Express server listening on port ${port}`);
      });

      logger.info("Slack AI Agent is running and ready to process events.");
      // One bounded authorization-metadata probe after Slack is ready. No
      // history reads, permission changes or notification sends.
      if(this.slackConnected&&!this.slackScopeCheckPromise){
        this.slackScopeCheckPromise=checkSlackHistoryScope(process.env.SLACK_BOT_TOKEN).then(status=>{
          logger.info('Slack bot groups:history scope: '+status);
          return status;
        }).catch(()=>{logger.warn('Slack bot groups:history scope: unknown');return 'unknown';});
      }
      if(process.env.PRODUCTION_QA_RUN_ID&&!this.readOnly){
        this.qaPromise=runOperationsQA(this,process.env.PRODUCTION_QA_RUN_ID).then(result=>logger.info('Operations QA: '+JSON.stringify(result))).catch(()=>logger.warn('Operations QA result uncertain; inspect durable claim before retrying'));
      }

    } catch (error) {
      this.ready=false;
      logger.error('Failed to start');
      throw error;
    }
  }

  // ---------- Graceful shutdown ----------
  async stop() {
    if(this.stopPromise)return this.stopPromise;
    this.stopping=true;this.ready=false;
    this.stopPromise=(async()=>{
      for(const task of this.cronTasks??[])task.stop();
      await this.slackApp.stop().catch(()=>logger.warn('Slack receiver stop not confirmed'));
      let timer;
      try{await Promise.race([this.queue.onIdle(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('queue drain timeout')),10000)})]);}
      finally{clearTimeout(timer);}
      if(this.server)await new Promise((resolve,reject)=>{const kill=setTimeout(()=>this.server.closeAllConnections?.(),3000);this.server.close(err=>{clearTimeout(kill);err?reject(err):resolve()});});
      if(this.tenantRuntime)await this.tenantRuntime.close();
      if(this.tenantPairingRuntime)await this.tenantPairingRuntime.close();
      for(const runtime of Object.values(this.tenantDataRuntimes??{}))await runtime.close();
      await closeDatabase();
    })();
    return this.stopPromise;
  }
}

// Standalone public portfolio preview: deliberately never constructs SlackAIAgent.
export function createDemoApp() {
  const app=express();app.disable('x-powered-by');registerDashboardAssets(app);
  const demo=(_req,res)=>dashboardHeaders(res).send(renderDashboard(demoDashboardView()));
  app.get('/',demo);app.get('/demo',demo);
  app.get('/health',(_req,res)=>res.json({status:'alive',mode:'demo'}));
  return app;
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  if(process.argv.includes('--demo')){
    createDemoApp().listen(Number(process.env.PORT)||3000,'127.0.0.1',()=>logger.info('Synthetic demo listening on loopback'));
  } else {
    const agent=new SlackAIAgent();
    const shutdown=()=>agent.stop().then(()=>{process.exitCode=0;}).catch(()=>{logger.error('Shutdown incomplete');process.exitCode=1;process.exit(1);});
    process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
    agent.start().catch(()=>{logger.error('Startup failed; inspect configuration');process.exitCode=1;agent.stop().finally(()=>process.exit(1));});
  }
}
export default SlackAIAgent;
