import { randomUUID } from 'node:crypto';
import { JOB_TYPE } from './durable-queue.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const validWorkerUUID = value => typeof value === 'string' && UUID_V4.test(value);
export const MAX_WORKER_JOBS = 100;

/**
 * Bounded, deterministic computation-only worker. No timer, provider, prompt,
 * arbitrary payload or callback. A fenced settle computes seed² in PostgreSQL.
 * Expired leases and ambiguous DB responses are not retried by this process.
 */
export async function runSyntheticWorker(queue, { maxJobs = 20, signal, owner = randomUUID() } = {}) {
  if (!Number.isSafeInteger(maxJobs) || maxJobs < 1 || maxJobs > MAX_WORKER_JOBS)
    throw new RangeError('Invalid synthetic worker limit');
  if (!validWorkerUUID(owner)) throw new TypeError('Invalid synthetic worker owner');
  const summary = { claimed: 0, completed: 0, lostLease: 0, stop: 'limit' };
  while (summary.claimed < maxJobs) {
    if (signal?.aborted) { summary.stop = 'stopped'; break; }
    const job = await queue.claim(owner, 30);
    if (job === null) { summary.stop = signal?.aborted ? 'stopped' : 'empty'; break; }
    if (!job || job.job_type !== JOB_TYPE || job.state !== 'running' ||
        !validWorkerUUID(job.id) || !validWorkerUUID(job.claim_token) ||
        job.lease_owner !== owner || !Number.isInteger(job.seed) || job.seed < 0 || job.seed > 1000)
      throw new Error('Invalid synthetic queue claim; leave lease for reconciliation');
    summary.claimed++;
    // A stop signal arriving during claim must not start another job. Complete
    // the already-claimed pure calculation, unless the DB fence has expired.
    const result = await queue.settle({ id: job.id, owner, token: job.claim_token, outcome: 'completed' });
    if (result === null) {
      summary.lostLease++;
      summary.stop = 'lost_lease';
      break;
    } else {
      if (result.id !== job.id || result.state !== 'completed' || result.result !== job.seed * job.seed)
        throw new Error('Unexpected synthetic settlement; reconcile in the lab');
      summary.completed++;
    }
    if (signal?.aborted) { summary.stop = 'stopped'; break; }
  }
  return summary;
}
