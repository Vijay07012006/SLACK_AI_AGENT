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
