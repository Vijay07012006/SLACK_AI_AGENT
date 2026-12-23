import { randomUUID } from 'node:crypto';

// Internal, standalone queue; no worker, Slack handler or external I/O is registered.
export const JOB_TYPE = 'synthetic.square.v1';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function requireUUID(value) {
  if (typeof value !== 'string' || !uuid.test(value)) throw new TypeError('A generated UUID v4 is required');
}
function integer(value, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw new RangeError('Number out of allowed range');
}
function validatePayload(payload) {
  if (!payload || Object.getPrototypeOf(payload) !== Object.prototype ||
      Reflect.ownKeys(payload).length !== 1 || !Object.hasOwn(payload, 'seed')) throw new TypeError('Unsupported payload');
  const descriptor = Object.getOwnPropertyDescriptor(payload, 'seed');
  if (!Object.hasOwn(descriptor, 'value')) throw new TypeError('Unsupported payload');
  integer(descriptor.value, 0, 1000);
  return descriptor.value;
}

export async function initDurableQueue(client) {
  // Caller holds the existing migration advisory lock.
  await client.query(`
    CREATE TABLE IF NOT EXISTS durable_jobs (
      id UUID PRIMARY KEY,
      job_type TEXT NOT NULL CHECK (job_type = 'synthetic.square.v1'),
      seed INTEGER NOT NULL CHECK (seed BETWEEN 0 AND 1000),
      state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','completed','failed','uncertain')),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL CHECK (max_attempts BETWEEN 1 AND 5),
      available_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
      finished_at TIMESTAMPTZ,
      lease_owner UUID,
      claim_token UUID,
      lease_until TIMESTAMPTZ,
      result INTEGER,
      CHECK (attempts BETWEEN 0 AND max_attempts),
      CHECK ((state = 'running' AND lease_owner IS NOT NULL AND claim_token IS NOT NULL AND lease_until IS NOT NULL)
        OR (state <> 'running' AND lease_owner IS NULL AND claim_token IS NULL AND lease_until IS NULL)),
      CHECK ((state IN ('completed','failed','uncertain') AND finished_at IS NOT NULL)
        OR (state IN ('queued','running') AND finished_at IS NULL)),
      CHECK ((state = 'completed' AND result IS NOT NULL AND result = seed * seed)
        OR (state <> 'completed' AND result IS NULL))
    )`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_durable_jobs_ready ON durable_jobs(available_at, created_at, id) WHERE state = 'queued'`);
  await client.query(`CREATE INDEX IF NOT EXISTS idx_durable_jobs_leased ON durable_jobs(lease_until, id) WHERE state = 'running'`);
}

export function createDurableQueue(pool) {
  return {
    async enqueue({ id, type, payload, maxAttempts = 3 }) {
      requireUUID(id); if (type !== JOB_TYPE) throw new TypeError('Unsupported job type');
      integer(maxAttempts, 1, 5); const seed = validatePayload(payload);
      const inserted = await pool.query(`
        INSERT INTO durable_jobs(id, job_type, seed, max_attempts)
        VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING RETURNING *`,
        [id, type, seed, maxAttempts]);
      if (inserted.rowCount) return inserted.rows[0];
      const existing = (await pool.query('SELECT * FROM durable_jobs WHERE id=$1', [id])).rows[0];
      if (!existing || existing.job_type !== type || existing.seed !== seed || existing.max_attempts !== maxAttempts) {
        throw new Error('Idempotency key conflict');
      }
      return existing;
    },

    async claim(owner, leaseSeconds = 30) {
      requireUUID(owner); integer(leaseSeconds, 1, 300);
      // Bounded cleanup. Expired final attempts have no external side effect: terminal failed.
      // This type allowlist must never be extended to side-effecting jobs without a separate
      // uncertainty policy. This query deliberately cannot claim uncertain jobs.
      await pool.query(`
        WITH expired AS (
          SELECT id FROM durable_jobs WHERE job_type='synthetic.square.v1' AND state='running'
            AND lease_until <= clock_timestamp() AND attempts >= max_attempts
          ORDER BY lease_until,id LIMIT 20 FOR UPDATE SKIP LOCKED
        )
        UPDATE durable_jobs j SET state='failed', finished_at=clock_timestamp(),
          lease_owner=NULL, claim_token=NULL, lease_until=NULL FROM expired
        WHERE j.id=expired.id`);
      const {rows} = await pool.query(`
        WITH candidate AS (
          SELECT id FROM durable_jobs WHERE job_type='synthetic.square.v1' AND attempts < max_attempts
            AND ((state='queued' AND available_at <= clock_timestamp())
              OR (state='running' AND lease_until <= clock_timestamp()))
          ORDER BY available_at,created_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE durable_jobs j SET state='running', attempts=j.attempts+1,
          lease_owner=$1, claim_token=$2, lease_until=clock_timestamp()+($3::int * interval '1 second')
        FROM candidate WHERE j.id=candidate.id RETURNING j.*`,
        [owner, randomUUID(), leaseSeconds]);
      return rows[0] || null;
    },

    async settle({ id, owner, token, outcome, retrySeconds = 0 }) {
      requireUUID(id); requireUUID(owner); requireUUID(token);
      if (!['completed','retry','failed','uncertain'].includes(outcome)) throw new TypeError('Unsupported outcome');
      integer(retrySeconds, 0, 300);
      // Fencing requires ownership + token + still-live lease. The DB computes the
      // only allowed output; callers cannot inject arbitrary results or error text.
      const {rows} = await pool.query(`
        UPDATE durable_jobs SET
          state=CASE WHEN $4='retry' AND attempts < max_attempts THEN 'queued'
                     WHEN $4='retry' THEN 'failed' ELSE $4 END,
          available_at=CASE WHEN $4='retry' AND attempts < max_attempts
            THEN clock_timestamp()+($5::int * interval '1 second') ELSE available_at END,
          finished_at=CASE WHEN $4='retry' AND attempts < max_attempts THEN NULL ELSE clock_timestamp() END,
          result=CASE WHEN $4='completed' THEN seed * seed ELSE NULL END,
          lease_owner=NULL, claim_token=NULL, lease_until=NULL
        WHERE id=$1 AND lease_owner=$2 AND claim_token=$3 AND state='running'
          AND job_type='synthetic.square.v1' AND lease_until > clock_timestamp()
        RETURNING *`, [id,owner,token,outcome,retrySeconds]);
      return rows[0] || null;
    }
  };
}
