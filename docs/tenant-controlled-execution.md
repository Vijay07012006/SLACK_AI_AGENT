# Controlled tenant workflow execution

The tenant Studio currently permits design, immutable revision creation and
proposal only. The production single-owner pilot cannot self-approve a proposal.
Execution, approval routes, the dispatch worker and external provider routing
are intentionally disabled. The legacy operational workflow engine remains
separate.

## Step 3A — immutable execution authorization

A proposal references the exact workspace-composite template/revision and is
limited to its original 24-hour lifetime. A distinct active owner may approve
through the internal store; the original requester must separately confirm an
exact run/template/revision, with an explicit affirmative action and optional
canonical UTC due time within that lifetime. Approval is historical evidence,
not authority to run work.

Invoker triggers stamp proposal and approval creation with the actor and
workspace authorization generations from the actual scoped identity rows.
They overwrite any supplied generation. Existing historical rows remain
unstamped and **cannot** authorize execution. The exact current requester and
approver must still hold their required roles and match those generations at
confirmation. A suspension, revocation, reactivation or role change invalidates
the old generations even if access is later restored. The trusted internal
adapter accepts a verified identity, never a client-supplied tenant or role.

The separate ordinary execution-intent writer has SELECT on tenant identity,
proposal, approval and immutable revision relations, SELECT/INSERT on the new
`agent_tenant.workflow_execution_intents` table, and no other application table
privileges. The store checks exact grants, no elevated or inherited authority,
forced RLS, current actor and immutable source evidence; it shares the
per-workspace workflow advisory lock. It reads the approver's identity only from
the already scoped approval row and temporarily changes the transaction-local
subject context to verify their current role/generation, restoring requester
scope before writing. The role and ability to set context are trusted runtime
boundaries, not remote authentication.

The append-only intent binds requester, independent approver, both generations,
workspace generation, source proposal and exact immutable revision, confirmation
time, due time, expiry, step count and a maximum of two attempts per allowlisted
step. Composite foreign keys, one intent per workspace/run, restrictive RLS,
no update/delete, and the existing 50-proposal capacity bound its retained
state and prevent replay. Source/target identity values never appear in the
response. The per-intent attempt limit is a reservation, **not** a global or
per-tenant consumption quota. A future dispatch path must recheck both actors
and workspace generations immediately before each claim/step, even if a
revocation races with confirmation. No intent alone authorizes a side effect.

## Remaining execution gates

1. Dedicated durable dispatch state and transactionally fenced lease claims;
   exact due/expiry, retry/cancel/revocation behavior, terminal uncertainty
   handling, bounded per-workspace capacity/consumption and per-step budget.
2. Independent verified actor adapter and least-privilege worker scope; no
   cross-tenant queue scan or shared legacy/provider credentials. The isolated
   worker may evaluate only fixed readiness/evidence operations, never arbitrary
   model-selected tools, messages, CRM, external writes or real-member profiles.
3. Explicit approval and execution UI only after the distinct actor/role,
   revocation, identity and end-to-end tests pass. A real second actor must
   consent and be verified; do not bypass separation or self-approve for a
   single-owner account.
4. Rehearse production-like restart, concurrent claim, lease fencing, cancellation,
   rate/cost limits and actual browser actions with fictional data before
   any opt-in release, then independently verify live guards.

## Verification

The real isolated PostgreSQL lab creates two workspaces with the same run and
template IDs and separate ordinary roles. It exercises historical unstamped
denial, exact revision, distinct approver, unauthorized identity, concurrent
intent creation/replay, due bounds, role and workspace revocation/reactivation,
unscoped and cross-tenant denial, immutable rows and runtime privilege drift.
No work is executed and no production data is imported.

This is an additive dark schema: no new production role, credential, route,
worker, execution, external call or job is activated.

## Step 3B — durable dispatch and workspace attempt budget

The next dark foundation adds `workflow_dispatch_state` and
`workflow_dispatch_budget`, independent of legacy jobs. Only a verified
internal participant adapter can enqueue the exact confirmed intent. A separate
ordinary worker-state role reads only workspace/membership, intent and immutable
revision relations and has SELECT/INSERT/UPDATE on the two dispatch relations.
There are no existing-runtime grants or production role/worker/route
activation. No cross-tenant scanner accepts a caller-supplied workspace.

- One row per workspace/run references the exact confirmed intent. The original
  proposal registry bounds lifetime state to 50 per workspace; the row's step
  count and attempt limit are immutable. RLS restricts state to active
  intent participants. Database triggers enforce monotonically increasing
  versions, immutable identity, legal transitions and no terminal resurrection.
- Claim uses a workspace transaction lock, checks due time and expiry and
  re-resolves the original requester and distinct approver's current active role
  and stored authorization generations. A private 256-bit lease is issued for
  at most 30 seconds and stored only as a domain-separated SHA-256 digest.
  Settlement requires the exact run, version and matching unexpired lease;
  validity is rechecked. One attempt is debited before releasing a claim.
- A known retryable read-only outcome may retry after five seconds, at most
  two attempts per step and within the original intent budget. An abandoned
  lease or uncertain result ends the run as uncertain; it is never silently
  reclaimed. A successful step advances exactly one immutable step, with its
  attempt count reset. Failed/cancelled/expired/revoked/uncertain/succeeded are
  terminal. Active participants may safely cancel; no previous claim can
  settle after cancellation. A revoked actor is not granted a read or an
  update; a still-active participant may inspect or cancel the existing state.
- A dedicated workspace budget row is visible to active authorized participants
  in that workspace, independent of the requester-filtered intent rows. It
  counts at most 30 actual claimed attempts per UTC calendar day, resets only
  on a later UTC day, and keeps one row per workspace. Trigger checks prevent
  decreasing the counter or changing the day backwards. The claim transition trigger charges the budget atomically, including direct
  ordinary-role SQL transitions; the debit and claim commit or roll back together; failures and cancellation never refund
  consumed attempts. This is an attempt count, not monetary cost or external
  provider quota. There is no global queue scan.
- The store records state transitions only. It does not evaluate or execute a
  step, transmit any external request, schedule a process, use provider tokens,
  or grant execution authority. A future adapter must recheck the scope,
  current generations and current lease immediately before evaluation as well
  as settlement, and use exclusively the verified allowlist. Even after
  confirmation or claim, concurrent revocations fail closed at the next
  authorization boundary. No real provider writes are permissible.

The real disposable PostgreSQL integration suite verifies two workspaces with
the same run IDs, concurrent claims, hashed leases, stale version/token denial,
retry interval and exhaustion, exact step advancement, cancellation,
revocation between claim and settlement, actual expired lease becoming
uncertain, actor-independent workspace budget exhaustion and independent quota
in another workspace, direct scope/privilege restrictions and immutable
terminal state. It uses no external evaluator or real credentials.

## Step 3C — fixed, guarded internal readiness adapter

A dormant `createTenantReadinessWorker(pool).runOnce(identity, runId)` adapter
processes at most one existing scoped queued step. The identity/run must come
from a trusted verified internal adapter; there is no global scan, automatic
enqueue, timer, runtime role, HTTP route, scheduler or production worker.
It claims through the existing atomic budget/lease mechanics and never returns
the raw lease, a digest, identity, provider account or raw error.

The fixed `evaluateAndSettle` path derives the step from the actual immutable
tenant revision and stored dispatch index, not the claimed step string or a
caller-provided result. It checks the exact lease digest/version, live
requester/approver/workspace generations and active roles, then uses a bounded
scope-bound SQL read which verifies the lease/intent is unexpired. For the
**database** step that read is the entire deterministic readiness test: it proves
the isolated scoped database path was reachable and authorized, nothing about
external providers. The final authorization check and fenced settlement occur
inside the same transaction. Every settled outcome, including a failed or
uncertain terminal result, requires the exact unexpired lease at persistence.
A changed or expired claim cannot advance an immutable step.

**Release evidence** and **recorded diagnostics** intentionally fail unavailable
until an independently verified tenant evidence reader/capability exists.
Quarantined provider receipts are not active installation consent, a fresh
provider health check, or a scoped worker credential. No legacy diagnostics,
provider API, external message, arbitrary model-selected tool, or member data
is read here. Exceptions or uncertain results are not automatically retried;
the adapter may best-effort mark the exact lease uncertain, or let an abandoned
lease expire fail-closed. This protects the attempt budget even on restart.

The synthetic two-tenant ordinary-role PostgreSQL suite now exercises actual
one-step worker invocation and database readiness, unsupported-evidence
abstention, cross-tenant/stale/cancelled/revoked/expired lease denial, immutable
step derivation and bounded sanitized result. No provider or evaluator callback
is injected in the runtime path. To activate this engineering foundation in
production, separately verify an actual consenting distinct requester/owner,
trusted identity routing, worker role and scoped evidence capabilities as
needed, and obtain explicit activation authorization. Single-owner
self-approval remains impossible.
