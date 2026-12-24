import {initTenantInstallationVault} from './src/services/tenant-installation-vault.js';
import {initTenantOAuthConsent} from './src/services/tenant-oauth-consent.js';
import {initTenantDispatch} from './src/services/tenant-dispatch.js';
import {initTenantExecutionIntents} from './src/services/tenant-execution-intents.js';
import {initTenantMigrationReceipts} from './src/services/tenant-migration-receipts.js';
import {initTenantProviderEvidence} from './src/services/tenant-provider-evidence.js';
import {initTenantWorkflows} from './src/services/tenant-workflows.js';
import {initTenantSessions} from './src/services/tenant-sessions.js';
import {initTenantPreferences} from './src/services/tenant-preferences.js';
import {initSlackOAuth} from './src/services/slack-oauth-readiness.js';
import {initObservationHistory} from './src/services/observation-history.js';
import {initIncidentManagement} from './src/services/incident-management.js';
import {initEvaluationHistory} from './src/services/evaluation-history.js';
import pg from 'pg';
const { Pool } = pg;
import dotenv from 'dotenv';
import logger from './src/services/logger.js';
import { databaseConfig } from './src/services/db-config.js';
import { initDurableQueue } from './src/services/durable-queue.js';
import { initOperationsActions } from './src/services/operations-actions.js';
import { initDashboardPasskeys } from './src/services/dashboard-passkeys.js';
import { initWorkspacePreferences } from './src/services/workspace-preferences.js';
import { initTenantAccess } from './src/services/tenant-access.js';
import { initGithubReleaseEvents } from './src/services/github-release-events.js';
import { initWorkflowRuns } from './src/services/workflow-engine.js';
import { initWorkflowTemplates } from './src/services/workflow-templates.js';
import { initDashboardSessions } from './src/services/dashboard-sessions.js';

dotenv.config();

const config = databaseConfig();
const lockPool = new Pool({...config,max:4,idleTimeoutMillis:30000,connectionTimeoutMillis:10000});
lockPool.on('error',()=>logger.error('Advisory lock connection error'));
const pool = new Pool({
  ...config,
  max: 20,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
});

pool.on('connect', () => {
  logger.info('Database connected');
});

pool.on('error', (err) => {
  logger.error('Unexpected database error');
});

export async function initDatabase() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('slack-agent-schema-v2'))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS member_analyses (
        id SERIAL PRIMARY KEY,
        member_id VARCHAR(255) UNIQUE,
        member_name VARCHAR(255) NOT NULL,
        member_email VARCHAR(255),
        member_title VARCHAR(255),
        member_timezone VARCHAR(100),
        fit_score INTEGER NOT NULL,
        insights JSONB,
        recommendations JSONB,
        research_data JSONB,
        analyzed_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        sent_to_slack BOOLEAN DEFAULT FALSE,
        sent_to_slack_at TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_member_id ON member_analyses(member_id);
    `);
    await client.query(`
      CREATE INDEX IF NOT EXISTS idx_analyzed_at ON member_analyses(analyzed_at);
    `);

    // Migration for autonomous decision columns
    await client.query(`
      ALTER TABLE member_analyses ADD COLUMN IF NOT EXISTS auto_action VARCHAR(50);
    `);
    await client.query(`
      ALTER TABLE member_analyses ADD COLUMN IF NOT EXISTS auto_action_note TEXT;
    `);
    await client.query(`
      ALTER TABLE member_analyses ADD COLUMN IF NOT EXISTS auto_action_at TIMESTAMP;
    `);

    // Migration for follow up date and auto dm sent status
    await client.query(`
      ALTER TABLE member_analyses 
      ADD COLUMN IF NOT EXISTS follow_up_date TIMESTAMP,
      ADD COLUMN IF NOT EXISTS auto_dm_sent BOOLEAN DEFAULT FALSE
    `);

    await client.query(`ALTER TABLE member_analyses ADD COLUMN IF NOT EXISTS crm_sync_state VARCHAR(32), ADD COLUMN IF NOT EXISTS crm_synced_at TIMESTAMP, ADD COLUMN IF NOT EXISTS review_state VARCHAR(32), ADD COLUMN IF NOT EXISTS review_by VARCHAR(255), ADD COLUMN IF NOT EXISTS follow_up_notified_at TIMESTAMP, ADD COLUMN IF NOT EXISTS follow_up_claimed_at TIMESTAMP`);
    await client.query(`CREATE TABLE IF NOT EXISTS operations_qa_runs (run_id VARCHAR(80) PRIMARY KEY, started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ, results JSONB)`);
    await initDurableQueue(client);
    await initDashboardSessions(client);
    await initDashboardPasskeys(client);
    await initOperationsActions(client);
    await initWorkspacePreferences(client);
    await initTenantAccess(client);
    await initTenantPreferences(client);
    await initTenantSessions(client);
    await initTenantWorkflows(client);
    await initTenantExecutionIntents(client);
    await initTenantDispatch(client);
    await initTenantMigrationReceipts(client);
    await initTenantProviderEvidence(client);
    await initTenantOAuthConsent(client);
    await initTenantInstallationVault(client);
    await initGithubReleaseEvents(client);
    await initWorkflowRuns(client);
    await initWorkflowTemplates(client);
    await initEvaluationHistory(client);
    await initIncidentManagement(client);
    await initObservationHistory(client);
    await initSlackOAuth(client);
    await client.query('COMMIT');
    logger.info('Database schema initialized and migrated');
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    logger.error('Failed to initialize database');
    throw error;
  } finally {
    client.release();
  }
}

export async function getLastAnalysisTime(memberId) {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `SELECT analyzed_at FROM member_analyses WHERE member_id = $1`,
      [memberId]
    );
    if (result.rows.length > 0) {
      return result.rows[0].analyzed_at;
    }
    return null;
  } catch (error) {
    logger.error('Failed to get last analysis time');
    throw error;
  } finally {
    client.release();
  }
}

export async function saveMemberAnalysis(memberInfo, analysis, researchData) {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `INSERT INTO member_analyses (
        member_id, member_name, member_email, member_title, member_timezone,
        fit_score, insights, recommendations, research_data
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (member_id) DO UPDATE SET
        member_name = EXCLUDED.member_name,
        member_email = EXCLUDED.member_email,
        member_title = EXCLUDED.member_title,
        member_timezone = EXCLUDED.member_timezone,
        fit_score = EXCLUDED.fit_score,
        insights = EXCLUDED.insights,
        recommendations = EXCLUDED.recommendations,
        research_data = EXCLUDED.research_data,
        analyzed_at = CURRENT_TIMESTAMP,
        sent_to_slack = FALSE,
        sent_to_slack_at = NULL,
        updated_at = CURRENT_TIMESTAMP
      RETURNING id`,
      [
        memberInfo.id || null,
        memberInfo.name,
        memberInfo.email || null,
        memberInfo.title || null,
        memberInfo.timezone || null,
        analysis.fitScore,
        JSON.stringify(analysis.insights),
        JSON.stringify(analysis.recommendations),
        JSON.stringify(researchData),
      ]
    );
    logger.info(`Saved analysis to database with ID: ${result.rows[0].id}`);
    return result.rows[0].id;
  } catch (error) {
    logger.error('Failed to save analysis to database');
    throw error;
  } finally {
    client.release();
  }
}

export async function markAsSentToSlack(analysisId) {
  const client = await pool.connect();
  try {
    await client.query(
      `UPDATE member_analyses
       SET sent_to_slack = TRUE,
           sent_to_slack_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = $1`,
      [analysisId]
    );
  } catch (error) {
    logger.error('Failed to mark as sent to Slack');
    throw error;
  } finally {
    client.release();
  }
}

export async function getMemberById(memberId) {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `SELECT * FROM member_analyses WHERE member_id = $1`,
      [memberId]
    );
    if (result.rows.length > 0) {
      return result.rows[0];
    }
    return null;
  } catch (error) {
    logger.error('Failed to get member analysis by ID');
    throw error;
  } finally {
    client.release();
  }
}

export async function markAutomaticAction(analysisId, actionType, actionNote) {
  const client = await pool.connect();
  try {
    await client.query(
      `UPDATE member_analyses 
       SET auto_action = $1, auto_action_note = $2, auto_action_at = CURRENT_TIMESTAMP 
       WHERE id = $3`,
      [actionType, actionNote, analysisId]
    );
  } catch (error) {
    logger.error('Failed to mark automatic action');
    throw error;
  } finally {
    client.release();
  }
}

export async function getAnalysisByMemberId(memberId) {
  const client = await pool.connect();
  try {
    const result = await client.query(
      'SELECT id, fit_score FROM member_analyses WHERE member_id = $1 ORDER BY analyzed_at DESC LIMIT 1',
      [memberId]
    );
    return result.rows[0] || null;
  } catch (error) {
    logger.error('Failed to get analysis by member ID');
    throw error;
  } finally {
    client.release();
  }
}

export async function markAutoDMSent(analysisId) {
  const client = await pool.connect();
  try {
    await client.query(
      `UPDATE member_analyses SET auto_dm_sent = TRUE, follow_up_date = NOW() + INTERVAL '3 days' WHERE id = $1`,
      [analysisId]
    );
  } catch (error) {
    logger.error('Failed to mark auto DM sent');
    throw error;
  } finally {
    client.release();
  }
}

export async function closeDatabase() {
  await Promise.all([pool.end(),lockPool.end()]);
  logger.info('Database connection pool closed');
}

export default pool;
export async function withMemberAnalysisLock(memberId, task) {
  const client = await lockPool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked',[memberId]);
    const result = lock.rows[0]?.locked === true ? await task() : null;
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally { client.release(discard); }
}
export async function claimAutomaticAction(id,kind){const result=await pool.query("UPDATE member_analyses SET auto_action=$2,auto_action_note='Claimed; delivery pending reconciliation',auto_action_at=NOW() WHERE id=$1 AND auto_action IS NULL AND review_state IS DISTINCT FROM 'ignored'",[id,kind+'_pending']);return result.rowCount===1;}
export async function getAnalysisById(id){const result=await pool.query('SELECT * FROM member_analyses WHERE id=$1',[id]);return result.rows[0]??null;}
export async function claimCRMSync(id){const result=await pool.query("UPDATE member_analyses SET crm_sync_state='pending' WHERE id=$1 AND crm_sync_state IS NULL AND review_state IS DISTINCT FROM 'ignored'",[id]);return result.rowCount===1;}
export async function markCRMSync(id,state){await pool.query("UPDATE member_analyses SET crm_sync_state=$2,crm_synced_at=CASE WHEN $2='sent' THEN NOW() ELSE crm_synced_at END WHERE id=$1 AND crm_sync_state='pending' AND $2 IN ('sent','uncertain')",[id,state]);}
export async function markReviewed(id,userId){await pool.query("UPDATE member_analyses SET review_state='ignored',review_by=$2 WHERE id=$1",[id,userId]);}
