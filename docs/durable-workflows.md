# Durable release readiness workflows

The owner-only Workflow console runs a bounded, deterministic sequence of operational checks. It is separate from the existing controlled diagnostics and does not send Slack or email, call AI, modify business records, deploy code, or execute arbitrary SQL. It is available in the current verified private single-workspace configuration; a legacy dashboard token is not a tenant identity.

```mermaid
flowchart LR
 P[Propose immutable plan] --> A[Owner approves]
 A --> C[Owner confirms execution or due time]
 C --> Q[Confirmed / queued]
 Q --> R[Explicit execute or resume when due]
 R --> F[Atomic claim with lease + version]
 F --> S[Fixed read-only step]
 S --> V[Settle status with claim fence]
 V -->|More steps and time budget| F
 V -->|All evidence recorded| D[Completed]
 V -->|Unavailable / interrupted| Q
 Q -->|Expired or attempts exhausted| X[Stop / review]
```

## Supported steps

| Step | What is actually evaluated |
| --- | --- |
| PostgreSQL connectivity | A bounded, read-only `SELECT 1`. |
| Signed GitHub CI evidence | Latest recorded scoped result; reports missing, stale, disabled, success, failure or review. No GitHub request or deployment. |
| Recorded integration history | Bounded status-only aggregate of existing owner diagnostics; reports none, pending, review, recent or stale. This is not new provider health or proof of recipient delivery. |

The definition is versioned `readiness.v1`: database first, up to three different allowlisted steps, no arbitrary text, SQL, tools, credentials, prompts or URLs. Each proposal freezes its step order and due time. The [visual workflow designer](visual-workflow-designer.md) can choose safe subsets and reorder the two optional steps. Proposed runs freeze their exact step order.

## Use

1. In the authenticated owner dashboard, locate **Visual workflow designer**. Optionally choose a due time up to seven days in the future, or leave it blank for immediate eligibility. Propose the plan.
2. Approve it; separately click **Confirm execution / due time**. Neither step runs anything.
3. When due, click **Execute / resume**. The engine claims the current step and records the result, then may continue within the bounded request budget. If interrupted, refresh and explicitly resume. If a step is unavailable it stops; explicitly retry only after reviewing the result. A maximum of two attempts per step is enforced.
4. Review each recorded result; a completed workflow means the sequence recorded evidence, not that all checks passed or that deployment succeeded. Cancel a proposed, approved or queued run if no longer needed.

**Scheduling:** due time and authorization survive a service restart. They do not wake a sleeping free Render service. There is no unattended polling worker, automatic retry, recurrence, paid queue or external delivery. An approved future run waits for an explicit owner action at/after due time. Authorization expires 24 hours after due time.

## Security boundaries

- Cookie-authenticated owner only, same-origin and explicit headers, strict bounded JSON, exact request shapes, no client-controlled tenant ID. The trusted configured private Slack workspace namespace must remain active.
- PostgreSQL persists immutable definitions, step index, safe result enums, due/expiry, attempt totals, state and version. Force RLS with restrictive namespace policy plus explicit scope on every lookup/mutation; this is the existing single-workspace deployment, not a verified production identity boundary for multiple companies.
- Proposal UUID idempotency within retained history, expected-version compare-and-set for approval/confirmation/claims, 20-second claim lease and unique token, matching state/index/attempt/expiry on settle. Stale/double clicks cannot claim a next step or overwrite evidence. No raw payload or claim token reaches the UI. Read-only effects may be retried explicitly; uncertain provider sends cannot enter this engine.
- At most ten active runs per workspace, 200 fixed global storage slots, two attempts per step, six total. Expired/exhausted leases are shown deterministically and reconciled within the scoped next proposal. Dedicated records after expiry plus 30 days are eligible for pruning during proposal; no legacy data deletion. The process admits at most two explicit workflow executions concurrently. No auto-enrollment or new provider permission.
- Rollback to a previous app version retains additive workflow rows. The public fictional demo does not expose live controls or owner data. No environment change is required for existing verified single-workspace operation.

Offline tests cover exact definitions, versioned progression, fixed evaluator, actual HTTP gates and owner-only rendering. Isolated PostgreSQL tests cover idempotency, concurrency, confirmation, early execution refusal, lease loss, stale settlement, partial recovery, two-attempt limit, persisted terminal state, RLS and bounded capacity.
