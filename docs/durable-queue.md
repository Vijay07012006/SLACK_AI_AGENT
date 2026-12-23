# Durable execution foundation

The PostgreSQL-backed internal queue is initialized additively by the normal
schema migration under the existing advisory transaction lock. No existing
member or integration-check record is changed. The application does not
register a worker, schedule a timer, expose a route or enqueue on startup.
There is no new dependency, provider, or paid infrastructure.

## Contract

- `createDurableQueue(pool)` takes a PostgreSQL Pool. Enqueue
  `{ id, type: 'synthetic.square.v1', payload: { seed }, maxAttempts }`.
  Generate UUID v4 keys locally; reuse only for the identical synthetic request.
  Only integer seeds 0–1000 and 1–5 attempts are accepted. The table stores
  typed metadata, not arbitrary JSON, Slack text, emails, secrets or error logs.
- `claim(owner, leaseSeconds)`: an independent generated UUID v4 worker owner,
  lease 1–300 seconds. One atomic PostgreSQL row-locking claim with
  `FOR UPDATE SKIP LOCKED`, increments attempt, and returns a fresh claim token.
  No eligible row returns null. PostgreSQL time controls lease expiry.
- `settle({id, owner, token, outcome, retrySeconds})`: valid outcomes are
  completed, retry, failed, uncertain; retry delay 0–300 seconds. Expired or
  stale claims return null. Completed computes seed squared inside the DB.
  A retry at the attempt ceiling fails terminally. No terminal row is reclaimed.
- Expired synthetic leases are reclaimable until exhaustion; the next claim
  operation finalizes up to 20 exhausted expired leases. No continuously
  running cleanup is implied. Uncertain is terminal: no automatic retry,
  resend, or inferred delivery. The lease cannot make external API actions
  exactly-once; this proof deliberately performs no external action.

## Verification and operation

Use only the project's dedicated empty, loopback PostgreSQL test database with
`npm run test:postgres`. The tests exercise real concurrent independent
connections, durable idempotency, expired lease recovery, stale-token rejection
and terminal states. The normal test suite covers invalid inputs and SQL
boundary behavior offline. Do not run test fixtures against production.

This is not an active autonomous agent worker. Before admitting any external
side-effect job type, design a separate delivery-claim and uncertainty policy,
provider idempotency/reconciliation, operator controls, retention and quotas;
review its permissions and resource budget. Do not replay uncertain external
actions or reuse this local-only recovery policy for Slack, email or CRM.
