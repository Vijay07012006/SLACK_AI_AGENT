# Resumable worker laboratory (synthetic only)

The durable queue supports an explicitly invoked, bounded local worker for the
single allowlisted job type `synthetic.square.v1`. PostgreSQL computes the
deterministic result `seed²` when the current lease owner and fencing token
are valid. This is a real database-backed execution path, not a mock provider.

## Safety boundary

- The CLI **never runs in the deployed server**, starts on a timer, exposes a
  network endpoint, reads Slack/member records or calls Groq, Sheets, Slack or
  Resend. There is no customer workflow or general-purpose tool execution.
- Use an empty disposable PostgreSQL database named
  `slack_agent_test_worker_<suffix>` on literal loopback (`127.0.0.1` or
  `[::1]`) with an explicit port and test credentials. Do not use a tunnel,
  forwarded production service or your production database.
- Only `SLACK_AGENT_WORKER_TEST_DATABASE_URI` is read; the CLI does not load
  `.env` or read `DATABASE_URI`. No URI query options or fragments are
  accepted. It verifies the server-reported database name and address, rejects
  unrelated tables/views in user schemas, and requires its versioned lab marker
  when resuming an existing lab. These checks prevent ordinary misconfiguration;
  they are not a security guarantee against a malicious local DB admin/proxy.
- The operator must supply `--confirm-disposable`. The optional insertion
  accepts only an integer seed 0–1000 and a generated UUID v4 together.
  Reusing the same UUID and seed is idempotent; conflicting input is rejected.
- Default invocation claims up to 20 jobs, configurable to at most 100. It
  stops when no due job is claimable, on the cap or on SIGINT/SIGTERM. The
  current pure computation may finish on stop; no further claim is attempted.
  It uses 30-second leases, short DB query timeouts and the existing queue's
  bounded expired-lease cleanup. Uncertain DB responses stop the worker; the
  next invocation uses the stored queue state rather than blind retries.
- Output is counts and a stop reason only. No secret, ID or payload is printed.
  A lost fence is counted separately from a completed job and stops the worker. The local test
  connection has no TLS; remote DB access is rejected by design.

## Reproduce locally

Create a separate blank database and local-only test role on a disposable
PostgreSQL instance. The role needs permission to create these two lab tables.
Use a local test password in the environment (the placeholder below is **not**
a production credential). Never paste a real credential into shell history.

```bash
export SLACK_AGENT_WORKER_TEST_DATABASE_URI='postgresql://lab:YOUR_TEST_PASSWORD@127.0.0.1:5432/slack_agent_test_worker_demo'
JOB_ID="$(node -p 'require("node:crypto").randomUUID()')"
node scripts/synthetic-queue-worker.js --confirm-disposable --seed=7 --job-id="$JOB_ID" --max-jobs=10
node scripts/synthetic-queue-worker.js --confirm-disposable --max-jobs=10
```

Example first invocation: `{"claimed":1,"completed":1,"lostLease":0,"stop":"empty"}`
if this was the only due job. The second run has no due work. A run that reaches
the configured limit reports `"stop":"limit"`. If a process is interrupted
after claiming but before settling, wait for the lease to expire, then rerun
against the same marked lab. It can reclaim the job with a fresh fencing token,
or move exhausted pure computations to terminal failure. Expired workers
cannot overwrite a newer result. This recovery behavior is restricted to the
pure computation type; delivery uncertainty for real external side effects
would require separate consent, outbox, and human reconciliation designs.

## Tests

```bash
node --test test/synthetic-worker.test.js
# Use a *different fresh empty* worker DB than the demo above:
SLACK_AGENT_WORKER_TEST_DATABASE_URI='postgresql://lab:YOUR_TEST_PASSWORD@127.0.0.1:5432/slack_agent_test_worker_ci' \
  node --test test/synthetic-worker.integration.js
```

Offline tests cover limits, cancellation, malformed claims, lost fences,
ambiguous DB errors, and refuse invalid CLI options or remote DB addresses.
The real PostgreSQL test bootstraps two simultaneous clients, processes
concurrent synthetic jobs, simulates a restart using an expired lease, verifies
stale-token denial, tests CLI idempotency and refuses an unrelated table.
It creates test-only schema/rows; it never uses live integrations. The CI
database must be dedicated and fresh because the integration test intentionally
leaves fixture records for evidence, including an unexpected-table sentinel.

## What's next

Real approved workflow execution is **not** enabled by this lab. Before a
production worker can process any real task: review purpose-scoped consent and
authorization, define a separate validated job contract, recheck permission at
execution, use idempotent/outbox-backed approved actions, handle ambiguous
provider receipts without automatic resend, cap usage, and verify recovery and
cross-tenant isolation through independent tests.
