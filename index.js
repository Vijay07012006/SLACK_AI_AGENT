import { readIntegrationHistory } from './src/dashboard/integration-history.js';
import { renderDashboard, demoDashboardView, dashboardHeaders, registerDashboardAssets } from './src/dashboard/render.js';
import { verifyCRMWrite, runOperationsQA } from './src/services/operations-qa.js';
import { answerOperationsQuestion, operationsQAResponse } from './src/services/operations-questions.js';
import { checkProduction } from './src/services/production-check.js';
import { checkSlackHistoryScope } from './src/services/slack-scope-check.js';
import { pathToFileURL } from 'node:url';
import { escapeHTML, escapeSlack, validMemberId, isOperator, isAllowedDM, getThresholds, dashboardAuth, parseTrialUrl } from './src/services/safety.service.js';
import 'express-async-errors';
import pkg from "@slack/bolt";
const { App } = pkg;
import { WebClient } from "@slack/web-api";
import express from "express";
import dotenv from "dotenv";
import PQueue from 'p-queue';
import { google } from "googleapis";
import cron from "node-cron";
import pool, {
  initDatabase,
  saveMemberAnalysis,
  markAsSentToSlack,
  closeDatabase,
  getLastAnalysisTime,
  getMemberById,
  markAutomaticAction,
  withMemberAnalysisLock, claimAutomaticAction, getAnalysisById, claimCRMSync, markCRMSync, markReviewed,
  markAutoDMSent,
} from "./db.js";

import logger from "./src/services/logger.js";
import { doBasicResearch } from "./src/services/research.service.js";
import { analyzeWithAI, createGroqRunnable } from "./src/services/ai.service.js";
import {
  getUserInfo,
  getChannelInfo,
  analyzeChannelJoin,
  postAnalysisToChannel,
  buildAnalysisBlocks,
} from "./src/services/slack.service.js";

dotenv.config();

// ---------- Environment validation ----------
function validateEnvironment() {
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
    this.autonomousEnabled = !this.readOnly && process.env.AUTO_ENABLED === 'true';
    this.thresholds = getThresholds();
    this.pool = pool;
    this.dependencies = {withMemberAnalysisLock,getLastAnalysisTime,doBasicResearch,analyzeWithAI,saveMemberAnalysis,postAnalysisToChannel,markAsSentToSlack,claimAutomaticAction,markAutomaticAction,markAutoDMSent,getMemberById,getAnalysisById,claimCRMSync,markCRMSync,markReviewed};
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

  async appendCRM(row,operatorId){
    if(!this.sheetsAuth||!process.env.GOOGLE_SHEET_ID)throw new Error('Google Sheets not configured');
    const auth=await this.sheetsAuth.getClient();const sheets=google.sheets({version:'v4',auth});
    const result=await sheets.spreadsheets.values.append({spreadsheetId:process.env.GOOGLE_SHEET_ID,range:'Sheet1!A:F',valueInputOption:'RAW',requestBody:{values:[[new Date().toISOString(),row.member_name,row.member_email??'',row.member_title??'',row.fit_score,operatorId]]}});
    return result.data?.updates?.updatedRows===1;
  }

  async syncCRM(id,operatorId){
    const d=this.dependencies;
    const row=await d.getAnalysisById(id);
    if(!row||row.review_state==='ignored')return 'unavailable';
    if(!await d.claimCRMSync(id))return 'claimed';
    try { if(!await this.appendCRM(row,operatorId))throw new Error('Delivery not confirmed'); }
    catch{await d.markCRMSync(id,'uncertain');return 'uncertain';}
    // A provider-confirmed append followed by DB error remains pending; don't retry blindly.
    try{await d.markCRMSync(id,'sent');return 'sent';}catch{return 'uncertain';}
  }

  setupSlackEvents() {
    // Event: new member joins workspace (team_join)
    this.slackApp.event("team_join", async ({ event }) => {
      if (this.readOnly || process.env.MEMBER_ANALYSIS_ENABLED !== "true") return;
      this.enqueue(async () => {
        try {
          logger.info("New member join event received");
          const userInfo = await getUserInfo(this.webClient, event.user.id);
          await this.analyzeAndPostMember(userInfo);
        } catch (error) {
          logger.error('Error processing team_join');
        }
      }).catch(()=>logger.warn('Team join queue unavailable'));
    });

    // Event: member joins a channel (member_joined_channel)
    this.slackApp.event("member_joined_channel", async ({ event }) => {
      if (this.readOnly || process.env.CHANNEL_NOTIFICATIONS_ENABLED !== "true") return;
      this.enqueue(async () => {
        try {
          // BUG 4: Fix Channel Type Filter (remove the event.channel_type === "C" condition)
          logger.info("Member channel-join event received");
          const userInfo = await getUserInfo(this.webClient, event.user);
          const channelInfo = await getChannelInfo(this.webClient, event.channel);
          await analyzeChannelJoin(this.webClient, userInfo, channelInfo);
        } catch (error) {
          logger.error('Error processing member_joined_channel');
        }
      }).catch(()=>logger.warn('Channel event queue unavailable'));
    });

    this.slackApp.error(async (error) => {
      logger.error('Slack error');
    });

    // Slash Command: /analyze
    this.slackApp.command("/analyze", async ({ command, ack, respond, client }) => {
      await ack();
      const say = message => respond(typeof message === "string" ? { text: message, response_type: "ephemeral" } : {...message,response_type:"ephemeral"});
      if (this.stopping || !isOperator(command.user_id, command.channel_id)) { await say("Not authorized to analyze members."); return; }
      try {
        const text = (command.text || "").trim();
        // Explicit operational evidence lookup; no member writes, model call or broadcast.
        if (/^ask(?:\s|$)/i.test(text)) {
          if (process.env.OPERATIONS_QA_ENABLED !== 'true') { await say(operationsQAResponse({status:'denied'})); return; }
          if (!this.ready || this.stopping) { await say(operationsQAResponse({status:'unavailable'})); return; }
          if (this.operationsQAInFlight || Date.now()-(this.lastOperationsQAAt??0)<60000) {
            await say("Operational Q&A cooldown: try again in one minute."); return;
          }
          this.operationsQAInFlight=true; this.lastOperationsQAAt=Date.now();
          try {
            const result=await answerOperationsQuestion(this.webClient,{userId:command.user_id,channelId:command.channel_id,question:text.slice(3).trim()});
            await say(operationsQAResponse(result));
          } finally { this.operationsQAInFlight=false; }
          return;
        }

        if (this.readOnly) { await say("Read-only production rollout: member writes are disabled. Use the private dashboard integration check."); return; }
        const match = text.match(/^<@([UW][A-Z0-9]+)(?:\|[^>]+)?>$/) || text.match(/^@?([UW][A-Z0-9]+)$/);
        const userId = match?.[1];
        if (!validMemberId(userId)) { await say("Please mention one member using their Slack user ID."); return; }

        logger.info("Authorized manual analysis requested");

        // Fetch existing analysis from db
        const existing = await this.dependencies.getMemberById(userId);
        if (existing) {
          logger.info("Existing member analysis found");
          
          const analysis = {
            id: existing.id,
            fitScore: existing.fit_score,
            insights: existing.insights,
            recommendations: existing.recommendations,
          };
          
          const memberInfo = {
            id: existing.member_id,
            name: existing.member_name,
            email: existing.member_email,
            title: existing.member_title,
          };
          
          const blocks = buildAnalysisBlocks(memberInfo, analysis);
          
          blocks.unshift({
            type: "section",
            text: {
              type: "mrkdwn",
              text: "*Existing analysis from database*"
            }
          });

          await say({
            text: `Existing analysis for ${escapeSlack(memberInfo.name,100)}`,
            blocks: blocks,
          });
          return;
        }

        // Fetch user info from Slack since not in DB
        const userInfo = await getUserInfo(client, userId);
        
        // Run full analysis
        const analysis = await this.enqueue(() => this.analyzeAndPostMember(userInfo));
        if (!analysis) {
          await say(`Analysis for ${escapeSlack(userInfo.name,100)} skipped (duplicate/recent).`);
          return;
        }

        const blocks = buildAnalysisBlocks(userInfo, analysis);
        await say({
          text: `New Member Analysis for ${escapeSlack(userInfo.name,100)}`,
          blocks: blocks,
        });

      } catch (error) {
        logger.error('Error in /analyze command');
        await say("Analysis unavailable; manual review required.");
      }
    });

    this.slackApp.action('crm_add', async ({ack,body,respond})=>{
      await ack();const reply=async text=>{if(respond)await respond({text,response_type:'ephemeral'});};
      if(this.readOnly||this.stopping||!isOperator(body.user?.id,body.channel?.id??body.container?.channel_id)){await reply('Not authorized.');return;}
      const value=body.actions?.[0]?.value;if(!/^\d+$/.test(value??'')){await reply('This analysis is missing its saved ID; run /analyze again.');return;}
      if(!this.sheetsAuth||!process.env.GOOGLE_SHEET_ID){await reply('Google Sheets CRM is not configured.');return;}
      const id=Number(value);if(!Number.isSafeInteger(id)||id<1){await reply('Invalid analysis ID.');return;}
      try{
        const outcome=await this.syncCRM(id,body.user.id);
        const messages={sent:'CRM row added.',claimed:'CRM delivery already recorded or pending reconciliation.',unavailable:'Analysis not available for CRM.',uncertain:'CRM delivery not confirmed; check existing Sheet before retrying.'};
        await reply(messages[outcome]??'CRM operation unavailable.');
      }catch{logger.error('CRM operation failed');await reply('CRM operation unavailable.');}
    });
    this.slackApp.action('ignore',async({ack,body,respond})=>{
      await ack(); const reply=async text=>{if(respond)await respond({text,response_type:'ephemeral'});};
      if(this.readOnly||this.stopping||!isOperator(body.user?.id,body.channel?.id??body.container?.channel_id)){await reply('Not authorized.');return;}
      const raw=body.actions?.[0]?.value;if(!/^\d+$/.test(raw??'')||!Number.isSafeInteger(Number(raw))||Number(raw)<1){await reply('Missing analysis ID.');return;}
      try{const row=await this.dependencies.getAnalysisById(Number(raw));if(!row){await reply('Analysis not found.');return;}await this.dependencies.markReviewed(Number(raw),body.user.id);await reply('Review marked ignored.');}catch{await reply('Could not record review.');}
    });
  }

  setupExpress() {
    this.app.disable("x-powered-by");
    registerDashboardAssets(this.app);
    this.app.get("/demo",(_req,res)=>process.env.DEMO_ENABLED==="true"?dashboardHeaders(res).send(renderDashboard(demoDashboardView())):res.sendStatus(404));
    this.app.use(express.json({limit:"32kb"}));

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
    this.app.get('/status',dashboardAuth(),(_req,res)=>res.json({ready:!!this.ready&&!this.stopping,mode:this.readOnly?'production_read_only':this.autonomousEnabled?'automatic_configured':'manual',slackSocket:this.slackConnected===true,privateChannelVerified:this.privateChannelVerified===true,queue:{waiting:Number(this.queue?.size)||0,running:Number(this.queue?.pending)||0,limit:this.maxQueue??100},metrics:this.metrics??{queued:0,completed:0,rejected:0,failed:0}}));

    // Operator-triggered provider check. No arbitrary message, recipients or records.
    this.app.post('/ops/self-test',dashboardAuth(),async(req,res)=>{
      if(req.get('x-agent-check')!=='run')return res.sendStatus(403);
      if(!this.ready||this.stopping)return res.status(503).json({status:'not_ready'});
      if(this.checkRunning||Date.now()-(this.lastCheckAt??0)<300000)return res.status(429).json({status:'cooldown'});
      this.checkRunning=true;this.lastCheckAt=Date.now();
      try{const checks=await checkProduction(this);return res.json({checkedAt:new Date().toISOString(),checks});}
      finally{this.checkRunning=false;}
    });

    // Web Dashboard
    this.app.get("/dashboard", dashboardAuth(), async (req, res) => {
      let client = null;
      try {
        client = await this.pool.connect();
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout = '5s'");
        const total = await client.query('SELECT COUNT(*) FROM member_analyses');
        const avg = await client.query('SELECT AVG(fit_score) FROM member_analyses');
        const high = await client.query('SELECT COUNT(*) FROM member_analyses WHERE fit_score >= $1',[this.thresholds.dm]);
        const today = await client.query("SELECT COUNT(*) FROM member_analyses WHERE DATE(analyzed_at) = CURRENT_DATE");
        const trend = await client.query(`
          SELECT DATE(analyzed_at) as date, COUNT(*) as count 
          FROM member_analyses 
          WHERE analyzed_at >= NOW() - INTERVAL '7 days' 
          GROUP BY DATE(analyzed_at) 
          ORDER BY date
        `);
        const recent = await client.query("SELECT member_name, fit_score, analyzed_at, member_title, to_jsonb(m)->>'review_state' AS review_state, to_jsonb(m)->>'crm_sync_state' AS crm_sync_state FROM member_analyses m ORDER BY analyzed_at DESC LIMIT 10");
        const distribution = await client.query(`
          SELECT 
            CASE 
              WHEN fit_score <= 20 THEN '0-20'
              WHEN fit_score <= 40 THEN '21-40'
              WHEN fit_score <= 60 THEN '41-60'
              WHEN fit_score <= 80 THEN '61-80'
              ELSE '81-100'
            END as range,
            COUNT(*) as count
          FROM member_analyses 
          GROUP BY range
          ORDER BY range
        `);

        const totalCount = parseInt(total.rows[0].count) || 0;
        const avgScore = Math.round(parseFloat(avg.rows[0].avg)) || 0;
        const highFitCount = parseInt(high.rows[0].count) || 0;
        const todayCount = parseInt(today.rows[0].count) || 0;

        // Last Updated timestamp converted to Asia/Kolkata (IST)
        const lastUpdated = new Date().toLocaleString('en-IN', {
          timeZone: 'Asia/Kolkata',
          dateStyle: 'medium',
          timeStyle: 'short'
        });

        // Format trend labels and values
        const trendLabels = trend.rows.map(r => {
          const d = new Date(r.date);
          return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'short', day: 'numeric' });
        });
        const trendValues = trend.rows.map(r => parseInt(r.count));

        // Format distribution labels and values
        const distBuckets = { '0-20': 0, '21-40': 0, '41-60': 0, '61-80': 0, '81-100': 0 };
        distribution.rows.forEach(r => {
          if (distBuckets[r.range] !== undefined) {
            distBuckets[r.range] = parseInt(r.count);
          }
        });
        const distLabels = Object.keys(distBuckets);
        const distValues = Object.values(distBuckets);

        const legacy=await client.query('SELECT COUNT(*) AS count FROM member_analyses WHERE member_id IS NULL');
        const qa=!this.readOnly&&this.ready?(await client.query("SELECT started_at,finished_at,results FROM operations_qa_runs WHERE run_id NOT LIKE 'integration-check-%' ORDER BY started_at DESC LIMIT 1")).rows[0]:null;
        const providerHistory=!this.readOnly&&this.ready?await readIntegrationHistory(client):null;
        await client.query('COMMIT');
        dashboardHeaders(res,true).send(renderDashboard({totalCount,avgScore,highFitCount,todayCount,threshold:this.thresholds.dm,lastUpdated,trendLabels,trendValues,distLabels,distValues,recent:recent.rows,autoEnabled:this.autonomousEnabled,readOnly:this.readOnly,ready:this.ready,metrics:this.metrics,legacyCount:Number(legacy.rows[0]?.count)||0,qa,providerHistory,privateChannelVerified:this.privateChannelVerified,slackConnected:this.slackConnected}));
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

  // ---------- Full member analysis (for team_join) ----------
  async analyzeAndPostMember(memberInfo){
    if(this.readOnly||this.stopping||!memberInfo||!validMemberId(memberInfo.id)||memberInfo.isBot||memberInfo.deleted)return null;
    const d=this.dependencies;
    return d.withMemberAnalysisLock(memberInfo.id,async()=>{
      const last=await d.getLastAnalysisTime(memberInfo.id);
      if(last&&Date.now()-new Date(last).getTime()<86400000){logger.info('Skipped recent duplicate analysis');return null;}
      const research=await d.doBasicResearch(memberInfo);
      const analysis=await d.analyzeWithAI(this.groq,memberInfo,research);
      const id=await d.saveMemberAnalysis(memberInfo,analysis,research);
      analysis.id=id;
      try{if(await d.postAnalysisToChannel(this.webClient,memberInfo,analysis,research))await d.markAsSentToSlack(id);}catch{logger.error('Slack analysis delivery failed or uncertain');}
      if(this.autonomousEnabled)await this.makeAutonomousDecision(memberInfo,analysis.fitScore,id);
      return analysis;
    });
  }

  async sendAutoDM(userId,memberName,_score,_id){
    const trial=parseTrialUrl(process.env.AUTO_DM_TRIAL_URL);
    if(!trial||!isAllowedDM(userId))return false;
    try{const dm=await this.webClient.conversations.open({users:userId}); if(dm?.ok!==true || !dm.channel?.id)return false; const r=await this.webClient.chat.postMessage({channel:dm.channel.id,text:`Hi ${escapeSlack(memberName,100)}! Thanks for opting in to hear about ${escapeSlack(process.env.COMPANY_PRODUCT||'our product',100)}. Here is the trial: ${trial}`,unfurl_links:false,unfurl_media:false});return r?.ok===true;}catch{return false;}
  }
  async tagSalesTeam(memberName,fitScore,_email){
    try{const result=await this.webClient.chat.postMessage({channel:process.env.SLACK_PRIVATE_CHANNEL_ID,text:`Lead review requested: ${escapeSlack(memberName,100)} | Suggested fit ${fitScore}/100. Review evidence before contacting.`,unfurl_links:false,unfurl_media:false});return result?.ok===true;}catch{return false;}
  }
  async makeAutonomousDecision(memberInfo,fitScore,id){
    if(!id||!Number.isInteger(fitScore)||fitScore<0||fitScore>100)return 'invalid';
    const {dm,sales}=this.thresholds??getThresholds();const d=this.dependencies;
    const kind=fitScore>=dm&&isAllowedDM(memberInfo.id)&&parseTrialUrl(process.env.AUTO_DM_TRIAL_URL)?'auto_dm':fitScore>=sales?'tag_sales':'ignored';
    if(!await d.claimAutomaticAction(id,kind))return 'already_claimed';
    if(kind==='ignored'){await d.markAutomaticAction(id,'ignored','Below threshold');return kind;}
    try{const ok=kind==='auto_dm'?await this.sendAutoDM(memberInfo.id,memberInfo.name,fitScore,id):await this.tagSalesTeam(memberInfo.name,fitScore,memberInfo.email);
      if(!ok){await d.markAutomaticAction(id,kind+'_uncertain','Provider did not confirm delivery; reconcile manually');return 'uncertain';}
      if(kind==='auto_dm')await d.markAutoDMSent(id);
      await d.markAutomaticAction(id,kind,'Provider accepted delivery');return kind;
    }catch{logger.error('Action status uncertain; no automated retry');return 'uncertain';}
  }

  // ---------- Daily Digest Feature ----------
  async sendDailyDigest() {
    let client = null;
    try {
      client = await pool.connect();
      const yesterday = new Date(Date.now() - 24*60*60*1000).toISOString();
      
      // Past 24 hours ke members fetch karo
      const result = await client.query(
        `SELECT member_name, fit_score, analyzed_at FROM member_analyses 
         WHERE analyzed_at > $1 ORDER BY fit_score DESC`,
        [yesterday]
      );
      
      if (result.rows.length === 0) {
        await this.webClient.chat.postMessage({
          channel: process.env.SLACK_PRIVATE_CHANNEL_ID,
          text: '📊 *Daily Digest*: No new members joined in the last 24 hours.'
        });
        return;
      }
      
      const total = result.rows.length;
      const avgScore = Math.round(result.rows.reduce((a,b) => a + b.fit_score, 0) / total);
      const highFit = result.rows.filter(r => r.fit_score >= this.thresholds.dm);
      
      let text = `📊 *Daily Member Analysis Report*\n`;
      text += `---------------------------------------------------\n`;
      text += `🔹 Total New Members: ${total}\n`;
      text += `🔹 Average Fit Score: ${avgScore}\n`;
      text += `🔹 High Fit (≥${this.thresholds.dm}): ${highFit.length} members\n`;
      
      if (highFit.length > 0) {
        text += `  • ${highFit.slice(0,50).map(r => `${escapeSlack(r.member_name,100)} (${r.fit_score}) ⭐`).join('\n  • ')}\n`;
      }
      
      const totalCount = await client.query(`SELECT COUNT(*) FROM member_analyses`);
      text += `---------------------------------------------------\n`;
      text += `Total members in system: ${totalCount.rows[0].count}`;
      
      const posted=await this.webClient.chat.postMessage({channel:process.env.SLACK_PRIVATE_CHANNEL_ID,text,unfurl_links:false});
      if(posted?.ok===true)logger.info("Daily digest accepted");else logger.warn("Daily digest delivery uncertain");
    } catch (error) {
      logger.error('Daily digest failed');
    } finally {
      if (client) {
        client.release();
      }
    }
  }

  // ---------- Start bot (Slack first, then Express) ----------
  async start() {
    try {
      logger.info("Initializing database...");
      // Read-only release must serve the real dashboard even if Slack fails.
      if (this.readOnly) {
        try { await this.pool.query({text:'SELECT 1 FROM member_analyses LIMIT 1',query_timeout:5000}); }
        catch(error){logger.error('Production database read failed: '+safeFailureCode(error));throw error;}
      }
      try {
        const channel = await this.webClient.conversations.info({ channel: process.env.SLACK_PRIVATE_CHANNEL_ID });
        this.privateChannelVerified=channel?.ok===true&&channel.channel?.is_private===true&&channel.channel?.is_member===true&&channel.channel?.is_ext_shared!==true;
      } catch(error) {this.privateChannelVerified=false;logger.warn('Slack channel lookup: '+safeFailureCode(error));}
      if(!this.privateChannelVerified&&!this.readOnly)throw new Error('Configured Slack operations channel must be private and bot must belong to it');
      if(!this.privateChannelVerified)logger.warn('Slack operations channel not verified private; member writes remain disabled');
      if (!this.readOnly) await initDatabase();
      try{await this.slackApp.start();this.slackConnected=true;logger.info('Slack bot successfully started');}
      catch(error){this.slackConnected=false;logger.warn('Slack socket not connected: '+safeFailureCode(error));if(!this.readOnly)throw error;}
      this.ready=true;

      this.cronTasks = [];
      if (!this.readOnly && process.env.DIGEST_ENABLED === 'true') this.cronTasks.push(cron.schedule('0 9 * * *', async () => {
        await this.sendDailyDigest();
      }, {timezone:'Asia/Kolkata'}));
      if (!this.readOnly && process.env.FOLLOW_UP_ENABLED === 'true') this.cronTasks.push(cron.schedule('0 9 * * *', async () => {
        try {
          const result = await this.pool.query(`UPDATE member_analyses SET follow_up_claimed_at=NOW()
            WHERE id IN (SELECT id FROM member_analyses WHERE follow_up_date <= NOW()
              AND auto_dm_sent=TRUE AND follow_up_claimed_at IS NULL AND follow_up_notified_at IS NULL
              AND review_state IS DISTINCT FROM 'ignored' ORDER BY follow_up_date,id LIMIT 100 FOR UPDATE SKIP LOCKED)
            RETURNING id,member_name,follow_up_date`);
          if (!result.rows.length) return;
          const text = 'Follow-up Reminders:\n' + result.rows.map(row =>
            `• ${escapeSlack(row.member_name,100)} (follow-up due ${new Date(row.follow_up_date).toLocaleDateString('en-IN',{timeZone:'Asia/Kolkata'})})`).join('\n');
          const posted=await this.webClient.chat.postMessage({channel:process.env.SLACK_PRIVATE_CHANNEL_ID,text,unfurl_links:false});
          if(posted?.ok===true) await this.pool.query('UPDATE member_analyses SET follow_up_notified_at=NOW() WHERE id=ANY($1::int[])',[result.rows.map(row=>row.id)]);
          else logger.warn('Follow-up delivery not confirmed; review claimed reminders manually.');
        } catch { logger.error('Follow-up reminder failed or uncertain; no automatic resend'); }
      }, {timezone:'Asia/Kolkata'}));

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
