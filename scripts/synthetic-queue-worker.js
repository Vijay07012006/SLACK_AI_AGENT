import pg from 'pg';
import { pathToFileURL } from 'node:url';
import { createDurableQueue, initDurableQueue, JOB_TYPE } from '../src/services/durable-queue.js';
import { MAX_WORKER_JOBS, runSyntheticWorker, validWorkerUUID } from '../src/services/synthetic-worker.js';

const LAB_DATABASE = /^slack_agent_test_worker_[a-z0-9_]{1,32}$/;
const LOOPBACK = new Set(['127.0.0.1', '[::1]']);
const LAB_TABLES = new Set(['durable_jobs', 'synthetic_worker_lab']);
const LAB_VERSION = 1;

export function parseLabDatabase(raw) {
  let uri;
  try { uri = new URL(raw); } catch { throw new Error('Dedicated worker lab URI required'); }
  const database = uri.pathname.slice(1);
  if (!['postgresql:', 'postgres:'].includes(uri.protocol) || !LOOPBACK.has(uri.hostname) ||
      !LAB_DATABASE.test(database) || uri.search || uri.hash || !uri.port ||
      !/^[0-9]{1,5}$/.test(uri.port) || Number(uri.port) < 1 || Number(uri.port) > 65535)
    throw new Error('Refusing non-local or non-disposable worker database');
  let user, password;
  try { user = decodeURIComponent(uri.username); password = decodeURIComponent(uri.password); }
  catch { throw new Error('Invalid worker lab authentication'); }
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(user) || !password || password.length > 1024)
    throw new Error('Explicit worker lab credentials required');
  // Pass parsed fields, not a connection string. No PGHOST, PGDATABASE,
  // DATABASE_URI or URI query parameter may override the chosen target.
  return {
    host: uri.hostname === '[::1]' ? '::1' : uri.hostname,
    port: Number(uri.port), database, user, password, ssl: false,
    max: 1, connectionTimeoutMillis: 5000, idleTimeoutMillis: 5000,
    statement_timeout: 5000, query_timeout: 6500,
    options: '-c search_path=public,pg_catalog',
    application_name: 'slack-agent-synthetic-worker-lab',
  };
}

export function parseLabArgs(args) {
  const parsed = { maxJobs: 20 };
  const seen = new Set();
  for (const arg of args) {
    if (arg === '--confirm-disposable') {
      if (seen.has(arg)) throw new Error('Duplicate option');
      seen.add(arg); continue;
    }
    const match = /^--(max-jobs|seed|job-id)=(.+)$/.exec(arg);
    if (!match || seen.has(match[1])) throw new Error('Invalid or duplicate option');
    const [, name, value] = match; seen.add(name);
    if (name === 'job-id') {
      if (!validWorkerUUID(value)) throw new Error('Generated UUID v4 required');
      parsed.jobId = value;
    } else {
      if (!/^\d{1,4}$/.test(value)) throw new Error('Invalid numeric option');
      const integer = Number(value);
      if (name === 'max-jobs') {
        if (integer < 1 || integer > MAX_WORKER_JOBS) throw new Error('Invalid job limit');
        parsed.maxJobs = integer;
      } else {
        if (integer > 1000) throw new Error('Invalid seed');
        parsed.seed = integer;
      }
    }
  }
  if (!seen.has('--confirm-disposable')) throw new Error('Explicit disposable confirmation required');
  if (Object.hasOwn(parsed, 'seed') !== Object.hasOwn(parsed, 'jobId'))
    throw new Error('Seed and idempotency UUID must be supplied together');
  return parsed;
}

export async function openSyntheticWorkerLab(raw) {
  const config = parseLabDatabase(raw);
  const pool = new pg.Pool(config);
  // No raw connection errors, credentials or identifiers are printed.
  pool.on('error', () => {});
  let client;
  try {
    client = await pool.connect();
    const { rows: [identity] } = await client.query(
      'SELECT pg_catalog.current_database() AS db, pg_catalog.host(pg_catalog.inet_server_addr()) AS addr');
    if (identity?.db !== config.database || identity.addr !== config.host)
      throw new Error('Worker lab target could not be independently verified');
    await client.query('BEGIN');
    // Race-safe bootstrap only in the dedicated local lab.
    await client.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('slack-worker-lab-v1'))");
    const { rows: relations } = await client.query(`
      SELECT n.nspname AS schema, c.relname AS relation, c.relkind AS kind
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog','information_schema')
        AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'
        AND c.relkind IN ('r','p','v','m','S','f')
    `);
    if (relations.some(row => row.schema !== 'public' || !LAB_TABLES.has(row.relation) || row.kind !== 'r'))
      throw new Error('Unexpected existing schema; refusing worker lab writes');
    if (relations.length === 0) {
      await client.query(`CREATE TABLE public.synthetic_worker_lab(
        singleton BOOLEAN PRIMARY KEY CHECK (singleton),
        version INTEGER NOT NULL CHECK (version = 1)
      )`);
      await client.query('INSERT INTO public.synthetic_worker_lab(singleton,version) VALUES (true,$1)', [LAB_VERSION]);
      await initDurableQueue(client);
    } else {
      if (relations.length !== 2) throw new Error('Incomplete worker lab schema');
      const marker = await client.query('SELECT singleton,version FROM public.synthetic_worker_lab');
      if (marker.rows.length !== 1 || marker.rows[0]?.singleton !== true || marker.rows[0]?.version !== LAB_VERSION)
        throw new Error('Missing worker lab marker');
    }
    await client.query('COMMIT');
    client.release(); client = undefined;
    return pool;
  } catch (error) {
    if (client) { try { await client.query('ROLLBACK'); } catch {} client.release(); }
    await pool.end();
    throw error;
  }
}

async function main() {
  let pool;
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
  try {
    const options = parseLabArgs(process.argv.slice(2));
    pool = await openSyntheticWorkerLab(process.env.SLACK_AGENT_WORKER_TEST_DATABASE_URI);
    const queue = createDurableQueue(pool);
    if (Object.hasOwn(options, 'seed') && !controller.signal.aborted) {
      await queue.enqueue({ id: options.jobId, type: JOB_TYPE, payload: { seed: options.seed } });
    }
    const summary = await runSyntheticWorker(queue, { maxJobs: options.maxJobs, signal: controller.signal });
    console.log(JSON.stringify(summary)); // counts only; never IDs, credentials or payloads
  } catch {
    console.error('Synthetic worker lab refused or failed; check arguments, local test DB and durable state. No automatic retry.');
    process.exitCode = 1;
  } finally {
    if (pool) {
      try { await pool.end(); } catch { console.error('Synthetic worker lab close was not confirmed.'); process.exitCode = 1; }
    }
    process.off('SIGINT', stop); process.off('SIGTERM', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
