import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import { JOB_TYPE, createDurableQueue } from '../src/services/durable-queue.js';
import { runSyntheticWorker } from '../src/services/synthetic-worker.js';
import { openSyntheticWorkerLab, parseLabDatabase } from '../scripts/synthetic-queue-worker.js';

const raw = process.env.SLACK_AGENT_WORKER_TEST_DATABASE_URI;
const config = parseLabDatabase(raw);
const exec = promisify(execFile);

test('real PostgreSQL isolated lab bootstrap, CLI idempotency, restart recovery and schema refusal', async () => {
  // This suite requires a fresh disposable worker database; never run against an app DB.
  const initial = new pg.Pool(config);
  try {
    assert.equal((await initial.query("SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname='public'")).rows[0].count, '0');
  } finally { await initial.end(); }
  let poolA, poolB;
  try {
    [poolA, poolB] = await Promise.all([openSyntheticWorkerLab(raw), openSyntheticWorkerLab(raw)]);
    const a = createDurableQueue(poolA), b = createDurableQueue(poolB);
    const first = randomUUID(), second = randomUUID();
    await a.enqueue({ id: first, type: JOB_TYPE, payload: { seed: 5 } });
    await b.enqueue({ id: second, type: JOB_TYPE, payload: { seed: 10 } });
    const oldOwner = randomUUID(), old = await a.claim(oldOwner, 1);
    assert.ok(old);
    // Simulated process crash/lease expiration in this test DB only.
    await poolA.query("UPDATE durable_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=$1", [old.id]);
    const outcomes = await Promise.all([runSyntheticWorker(a, { maxJobs: 2 }), runSyntheticWorker(b, { maxJobs: 2 })]);
    assert.equal(outcomes.reduce((sum, item) => sum + item.completed, 0), 2);
    assert.equal(await a.settle({ id: old.id, owner: oldOwner, token: old.claim_token, outcome: 'completed' }), null);
    const { rows } = await poolA.query('SELECT id,state,attempts,result FROM durable_jobs ORDER BY id');
    assert.equal(rows.length, 2);
    assert.ok(rows.every(item => item.state === 'completed'));
    assert.equal(rows.find(item => item.id === first).result, 25);
    assert.equal(rows.find(item => item.id === second).result, 100);
    assert.equal(rows.find(item => item.id === old.id).attempts, 2);

    const replay = randomUUID();
    const args = ['scripts/synthetic-queue-worker.js','--confirm-disposable','--max-jobs=1','--seed=3','--job-id='+replay];
    const invoke = () => exec(process.execPath, args, { env: { ...process.env, SLACK_AGENT_WORKER_TEST_DATABASE_URI: raw }, timeout: 15000 });
    const firstRun = await invoke();
    assert.deepEqual(JSON.parse(firstRun.stdout), { claimed: 1, completed: 1, lostLease: 0, stop: 'limit' });
    assert.equal(firstRun.stderr, '');
    const replayRun = await invoke();
    assert.deepEqual(JSON.parse(replayRun.stdout), { claimed: 0, completed: 0, lostLease: 0, stop: 'empty' });
    assert.equal((await poolA.query('SELECT result FROM durable_jobs WHERE id=$1', [replay])).rows[0].result, 9);
    assert.equal((await poolA.query('SELECT count(*) FROM durable_jobs')).rows[0].count, '3');
    await assert.rejects(exec(process.execPath, ['scripts/synthetic-queue-worker.js','--confirm-disposable','--max-jobs=101'],
      { env: { ...process.env, SLACK_AGENT_WORKER_TEST_DATABASE_URI: raw }, timeout: 10000 }),
      error => error.code === 1 && error.stdout === '' && /Synthetic worker lab refused/.test(error.stderr));

    await poolA.query('CREATE TABLE public.synthetic_unexpected_marker(value integer)');
    await assert.rejects(openSyntheticWorkerLab(raw), /Unexpected existing schema/);
    assert.equal((await poolA.query('SELECT count(*) FROM durable_jobs')).rows[0].count, '3');
  } finally {
    await Promise.all([poolA?.end(), poolB?.end()]);
  }
});
