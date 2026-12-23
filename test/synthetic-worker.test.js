import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { JOB_TYPE } from '../src/services/durable-queue.js';
import { runSyntheticWorker } from '../src/services/synthetic-worker.js';
import { parseLabArgs, parseLabDatabase } from '../scripts/synthetic-queue-worker.js';

const OWNER = randomUUID();
function claim(seed = 4) {
  return { id: randomUUID(), job_type: JOB_TYPE, state: 'running', seed,
    lease_owner: OWNER, claim_token: randomUUID() };
}
function fixture(jobs) {
  const records = [...jobs]; const seen = []; let queries = 0;
  return {
    seen, get queries() { return queries; },
    async claim(owner, seconds) { assert.equal(owner, OWNER); assert.equal(seconds, 30); queries++; return records.shift() ?? null; },
    async settle(input) {
      seen.push(input);
      const job = jobs.find(row => row.id === input.id);
      assert.equal(input.owner, OWNER); assert.equal(input.token, job.claim_token); assert.equal(input.outcome, 'completed');
      return { id: job.id, state: 'completed', result: job.seed * job.seed };
    },
  };
}

test('worker is bounded, uses only fenced completion and stops when empty', async () => {
  const queue = fixture([claim(2), claim(1000)]);
  assert.deepEqual(await runSyntheticWorker(queue, { owner: OWNER, maxJobs: 1 }),
    { claimed: 1, completed: 1, lostLease: 0, stop: 'limit' });
  assert.equal(queue.queries, 1);
  assert.deepEqual(await runSyntheticWorker(queue, { owner: OWNER }),
    { claimed: 1, completed: 1, lostLease: 0, stop: 'empty' });
  assert.equal(queue.queries, 3);
  assert.equal(queue.seen.length, 2);
});

test('worker graceful stop refuses new work and completes at most already-claimed calculation', async () => {
  const controller = new AbortController();
  const queue = fixture([claim(8), claim(7)]);
  controller.abort();
  assert.deepEqual(await runSyntheticWorker(queue, { owner: OWNER, signal: controller.signal }),
    { claimed: 0, completed: 0, lostLease: 0, stop: 'stopped' });
  assert.equal(queue.queries, 0);
  const during = new AbortController(); const originalClaim = queue.claim;
  queue.claim = async (...args) => { const result = await originalClaim(...args); during.abort(); return result; };
  assert.deepEqual(await runSyntheticWorker(queue, { owner: OWNER, signal: during.signal }),
    { claimed: 1, completed: 1, lostLease: 0, stop: 'stopped' });
  assert.equal(queue.queries, 1);
  assert.equal(queue.seen.length, 1);
});

test('expired fence is counted but not resent or settled again', async () => {
  const queue = fixture([claim()]);
  let attempts = 0;
  queue.settle = async () => { attempts++; return null; };
  assert.deepEqual(await runSyntheticWorker(queue, { owner: OWNER }),
    { claimed: 1, completed: 0, lostLease: 1, stop: 'lost_lease' });
  assert.equal(attempts, 1);
  assert.equal(queue.queries, 1);
});

test('worker refuses invalid job shape and uncertain db response without retrying mutation', async () => {
  for (const change of [{ job_type: 'slack.send' }, { state: 'queued' }, { seed: 1001 }, { lease_owner: randomUUID() }, { claim_token: 'bad' }]) {
    const queue = fixture([{ ...claim(), ...change }]);
    await assert.rejects(runSyntheticWorker(queue, { owner: OWNER }), /Invalid synthetic queue claim/);
    assert.equal(queue.seen.length, 0);
  }
  const queue = fixture([claim()]); let attempts = 0;
  queue.settle = async () => { attempts++; throw Error('simulated database timeout'); };
  await assert.rejects(runSyntheticWorker(queue, { owner: OWNER }), /simulated database timeout/);
  assert.equal(attempts, 1); assert.equal(queue.queries, 1);
  const wrongResult = fixture([claim()]);
  wrongResult.settle = async () => ({ id: randomUUID(), state: 'completed', result: 17 });
  await assert.rejects(runSyntheticWorker(wrongResult, { owner: OWNER }), /Unexpected synthetic settlement/);
  assert.equal(wrongResult.queries, 1);
});

test('worker validates job limit and owner before claims', async () => {
  const queue = fixture([]);
  for (const maxJobs of [0, 101, 1.5, NaN, '1']) {
    await assert.rejects(runSyntheticWorker(queue, { owner: OWNER, maxJobs }), RangeError);
  }
  await assert.rejects(runSyntheticWorker(queue, { owner: 'not-a-generated-uuid' }), TypeError);
  assert.equal(queue.queries, 0);
});

test('CLI requires unique explicit confirmation, paired seed/idempotency UUID and bounded limits', () => {
  const uuid = randomUUID();
  assert.deepEqual(parseLabArgs(['--confirm-disposable']), { maxJobs: 20 });
  assert.deepEqual(parseLabArgs(['--confirm-disposable', '--max-jobs=100', '--seed=0', '--job-id=' + uuid]),
    { maxJobs: 100, seed: 0, jobId: uuid });
  for (const args of [
    [], ['--seed=2'], ['--confirm-disposable', '--seed=2'],
    ['--confirm-disposable', '--job-id=' + uuid],
    ['--confirm-disposable', '--job-id=bad', '--seed=2'],
    ['--confirm-disposable', '--max-jobs=101'], ['--confirm-disposable', '--max-jobs=0'],
    ['--confirm-disposable', '--seed=1001', '--job-id=' + uuid],
    ['--confirm-disposable', '--confirm-disposable'],
    ['--confirm-disposable', '--max-jobs=1', '--max-jobs=2'],
    ['--confirm-disposable', '--command=slack.send'],
  ]) assert.throws(() => parseLabArgs(args));
});

test('database guard accepts only explicit local dedicated worker labs and never arbitrary URI options', () => {
  const path = 'slack_agent_test_worker_ci';
  const base = 'postgresql://lab:dummy-local-only@127.0.0.1:55447/' + path;
  const config = parseLabDatabase(base);
  assert.equal(config.host, '127.0.0.1'); assert.equal(config.database, path);
  assert.equal(config.ssl, false); assert.equal(config.port, 55447);
  assert.equal(parseLabDatabase(base.replace('127.0.0.1', '[::1]')).host, '::1');
  for (const address of [
    undefined, '', base.replace('127.0.0.1', 'localhost'), base.replace('127.0.0.1', 'example.invalid'),
    base.replace('127.0.0.1', '127.0.0.2'), base.replace('127.0.0.1', '127.1'),
    base.replace(path, 'neondb'), base.replace(path, 'slack_agent_test_ci'),
    base.replace(path, '%73lack_agent_test_worker_ci'), base.replace(':55447', ''),
    base.replace(':dummy-local-only', ''), base + '?host=remote.invalid', base + '#anything',
    base.replace('postgresql:', 'https:'),
  ]) assert.throws(() => parseLabDatabase(address));
});
