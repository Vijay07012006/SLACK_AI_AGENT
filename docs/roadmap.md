# Slack AI Agent — engineering roadmap

**Historical planning baseline:** 23 December 2026 · **Budget:** ₹0 additional spend · **Approach:** secure, measurable, incremental releases

> Current status (24 December 2026): see the [current project report](project-report.md). The scoped owner Studio, tenant identity/migration foundations, dormant distinct-approval execution, encrypted installation isolation and tenant quality evidence were subsequently implemented and verified. The following baseline and proposals are retained as historical planning evidence, not current claims. Activation requires independent review and explicit owner/provider consent.

## 1. Historical baseline

This is a live, single-workspace portfolio deployment, not a production service with a contracted availability SLA.

| Capability | Verified baseline |
|---|---|
| Integration health | PostgreSQL (Neon), Groq inference, Google Sheets metadata, Slack delivery and Resend-to-Gmail receipt passed in a controlled production check. Delivery reconfirmed at 05:30:32 UTC, 23 Dec 2026. |
| Durable integration checks | Exactly one completed Postgres audit record for the post-release check; local PostgreSQL test with 12 competing workers produced one claim and simulated Slack notification. |
| Security and correctness | Authenticated dashboard, readiness/liveness endpoints, bounded input, TLS verification, operator allowlist, synthetic CRM QA, replay/uncertainty safeguards. |
| Release evidence | PR #6; main `ca5e29de121bb9128a6f50cffb9550edaf1e8f0f`; 41 automated tests plus isolated PostgreSQL integration passed; CI and Render deployment succeeded. |
| Remaining live proof | The restricted, source-quoted operational note lookup exists but defaults off; scope and a controlled real Slack command test are required. Consenting-member analysis and real member-to-CRM reconciliation are also unverified. |

See [verification evidence](verification.md), [operations runbook](operations-runbook.md), [private note lookup](operations-qa.md), [PR #6](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/6) and [CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51256029569). The figures above are historical test evidence, not a load-test benchmark.

### Product direction

Build a trustworthy **community operations copilot**: explain operational evidence, support authorized human review, and reliably coordinate approved workflows. Do not build unsupervised outreach, workspace-wide surveillance, or an agent that executes arbitrary instructions found in Slack. Keep public portfolio examples fictional. Preserve existing real records and credentials.

## 2. Proposed architecture

```mermaid
flowchart TD
    A[Slack operator or private dashboard] --> B[Authentication and explicit authorization]
    B --> C[Bounded request validation and policy gate]
    C --> D[PostgreSQL durable jobs and action ledger]
    D --> E[Bounded worker and provider budget]
    E --> F[Groq inference / evidence retrieval]
    E --> G[Slack / Sheets / Resend adapters]
    F --> H[Human review and source validation]
    H --> D
    G --> I[Status receipts and reconciliation]
    I --> J[Protected operations dashboard]
    E --> K[Redacted metrics and traces]
    K --> J
```

**Proposed**, not a diagram of all currently implemented features. Keep a modular Node.js/Express + Slack Bolt process with PostgreSQL as the durable store. No additional broker, hosted vector database, paid telemetry service, microservice, or Kubernetes cluster is justified at this scale. Separate provider adapters, policy, workflow logic, persistence, and presentation. External calls occur outside database transactions after a committed claim; every consequential action must pass a deterministic policy check independent of model output.

## 3. Delivery order and acceptance gates

### P0 · Trustworthy operation and interface (next release)

1. **Professional notifications:** accessible in-app confirmation and progress, provider-by-provider outcomes, plain-text fallback, responsive HTML email, structured Slack Block Kit alerts. An explicit confirmation precedes any test notification. Never claim inbox delivery solely from API acceptance. Never attach sensitive data.
2. **Persistent operator history:** read-only paginated integration-check ledger with timestamp, duration and safe status counts. Keep synthetic CRM QA distinct from operator checks. Add a reconciliation view for uncertain deliveries: examine provider receipts, record the human decision, never automatically resend an ambiguous action. Do not expose raw provider IDs or payloads publicly.
3. **Consent and data governance:** write a data inventory (purpose, access, retention, deletion, backup handling) and obtain owner approval of policy. Start with a proposed 30-day operational metadata retention review, not automatic deletion. For member analysis, capture an explicit opt-in; avoid sensitive attributes and unnecessary PII; provide a way to revoke consent and delete or correct data after identity and authorization verification. Keep an audit of authorized corrections/deletion without retaining deleted content. Never infer a person's consent from membership.
4. **Minimum permissions:** audit Slack bot OAuth scopes and restrict operation to the verified private channel and allowlisted operator; verify `groups:history` only if needed for the existing Q&A. Adding a scope or reinstalling an app requires owner approval. Run one synthetic tagged note lookup and an unrelated question; verify refusal for unauthorized channel and account. Use a sending-only Resend key. Review TLS, auth, redacted logs and least-privilege database roles. Rotate only credentials that need it using a controlled rollout, not as a blanket change.

**Acceptance goals:** keyboard-only modal usability; explicit cancel triggers zero external sends; no secrets/PII in logs, public demo or outbound content; 100% pass of positive and negative authorization cases in synthetic testing; exactly one durable record and one intended notification for concurrent duplicate tests; owner-confirmed actual receipts; no member/CRM writes during integration checks. The production member workflow remains opt-in and manually reviewed. Do not declare Q&A live until the controlled test passes.

### P1 · Durable execution and quota-aware performance

- **Postgres-backed job queue and transactional outbox:** add additive schema migrations for bounded job payloads, unique idempotency keys, state (`queued`, `leased`, `succeeded`, `failed`, `uncertain`), attempt count, lease deadline, provider action receipt and a due-time index. Claim with a short row-lock transaction using `FOR UPDATE SKIP LOCKED`; commit before calling a provider. Lease expiry may recover computation, but must not resend uncertain external effects. Cap concurrency, retries and queue depth. Defer work while providers return throttling or when budget is exhausted. Keep a dead-letter / manual-reconciliation state. [PostgreSQL queue-like row locking](https://www.postgresql.org/docs/current/sql-select.html).
- **Provider budgets:** use configurable model/account limits, token ceilings, maximum request sizes, timeouts, bounded retries with exponential backoff and jitter for safe transient reads; honor `Retry-After`. Use durable budget counters or idempotent reservations to avoid parallel overspend. For email, keep the owner-only verified test route, and do not create campaigns or domain purchases.
- **Redacted observability:** emit structured, correlated logs with action type, phase, duration, outcome and retry count; measure input/output token counts only, never raw prompt/message bodies. Start with free logs and compact aggregate counters. Use OpenTelemetry-compatible metrics and sample tracing only where justified; explicitly cap volume. Dashboard: queue depth, oldest queued age, error/uncertain rates, p50/p95 latency, budget utilization and last successful check. Avoid high-cardinality user IDs. [OpenTelemetry signals](https://opentelemetry.io/docs/concepts/signals/), [GenAI observability](https://opentelemetry.io/blog/2026/genai-observability/).
- **Optimize only from measurement:** benchmark with synthetic fixtures, inspect actual Postgres query plans, right-size indexes and connection pool, avoid repeated provider calls, and fetch only authorized fields. Add cache only with a bounded TTL, content authorization checks and invalidation. Do not cache private note content globally.

**Acceptance goals (not measured):** ACK under 1 s p95 on a warm service, within Slack's 3 s requirement; protected read-only dashboard p95 < 500 ms on a warm small synthetic workload, reported separately from cold-start time; 100 synthetic jobs complete or reach explicit terminal/reconciliation states; zero duplicate external effects in 12-worker and restart/lease tests; budget exhausted or provider 429 stops new outbound attempts; targeted crash/restart tests prove no lost committed claims. Report sample size and measured p50/p95, never substitute a goal for a result.

### P2 · Evidence-grounded AI and evaluation

- **Approved knowledge retrieval:** begin with explicitly tagged, non-sensitive operational notes. Verify private channel, workspace, operator, permissions and fresh consent on every retrieval; never collect DM or unrelated workspace content. If a knowledge store is justified, introduce PostgreSQL full-text search with scoped, indexed records and source references first. Compare lexical results on fictional data. Consider pgvector/hybrid retrieval only after measured search quality or latency justifies it, privacy review is complete and an approved embedding path fits free limits. [PostgreSQL text search](https://www.postgresql.org/docs/current/textsearch.html), [pgvector](https://github.com/pgvector/pgvector).
- **Grounded model reasoning:** constrain model output to validated schemas; return evidence or abstain when no reliable source is available. Render verbatim, attributable sources with verified links; do not treat fetched content as instructions. Pass only minimal permitted data to Groq and keep tools read-only unless a separate, explicit human action authorizes a write. Defend against malicious retrieved text, fake citations, schema violations and unauthorized source requests. Follow [OWASP guidance on excessive agency](https://genai.owasp.org/llm2026/llm032026-excessive-agency/) and [OWASP Agentic Applications 2026](https://genai.owasp.org/wp-content/uploads/2026/11/OWASP-Top-10-for-Agentic-Applications-2026-12.6-1-1.pdf).
- **Offline evaluation harness:** version at least 50 synthetic cases covering valid evidence, irrelevant queries, adversarial prompt injection, fabricated references, missing permissions, sensitive input, multilingual phrasing and provider errors. Freeze fixtures and expected decisions; test relevance, attribution, abstention, denied requests and reproducibility. Use deterministic assertions and a small, separately approved inference spot-check within the token budget. No genuine member profiling in evaluation.

**Acceptance goals:** 100% denied unauthorized cases; 100% valid citations among accepted answers; zero unsafe actions in injection tests; at least 90% correct answer/abstain decisions on the held-out synthetic set, with false positives and failure cases published alongside sample size. Treat these as pre-release targets, not claims of general model reliability.

### P3 · Reproducible delivery and future scale

- Add a minimal pinned, non-root Docker image, lockfile-based install, safe environment-variable contract and local Compose configuration for synthetic development; never package secrets. Run image/security checks, unit/integration tests and smoke tests in GitHub Actions. Keep the existing verified Render deployment until container behavior has been tested.
- Make release rollback and schema changes rehearsable: use additive migrations, check constraints and before/after row counts, one manual free Neon snapshot when available, and a restoration drill against an isolated branch or local synthetic database. Never restore over production as a test; preserve the existing snapshot and avoid destructive migrations.
- Introduce API contract documentation, a contributor guide, release notes and a synthetic demo test matrix. Maintain public-safe architecture, benchmark evidence and known limitations.
- **Future only:** If real customers need multiple workspaces, first complete a tenant threat model, then design tenant-keyed tables and composite foreign keys, RBAC, PostgreSQL RLS, separate credentials/configuration and tenant-aware logs. Test cross-tenant denial at each layer. Evaluate scaling or alternative hosting from actual usage and supported budgets; no paid infrastructure without explicit approval.

**Acceptance goals:** local setup from a clean checkout with no real secrets; non-root build and one reproducible green workflow; explicit release evidence linked to commit and rollback instructions; isolated restore drill verifies fixture integrity; no cross-tenant data leaks in future isolation test matrix. Do not advertise multi-tenant or 24/7 HA until implemented and independently verified.

## 4. ₹0 constraints and operational guardrails

These are provider-published plan details checked on 23 Dec 2026, subject to provider changes; the account dashboards, quotas and billing controls are authoritative. No upgrades, add-ons, paid domains, card enrollment, or external monitoring subscriptions are authorized by this roadmap.

| Provider | Published constraint and design response |
|---|---|
| [Render Free](https://render.com/docs/free) | 750 free instance hours shared per workspace per calendar month; free web service may sleep after 15 idle minutes and cold-start upon new traffic. No reliable always-on Slack processing or scheduled background work is promised; persist jobs and resume on natural wake. Do not use artificial keep-alive traffic to circumvent free-plan behavior. Build/pipeline and bandwidth limits also matter; review workspace usage before extra deploys. |
| [Neon Free](https://neon.com/docs/introduction/plans) | 100 CU-hours and 1 GB storage per project, 5 GB public transfer per project monthly, 6-hour instant restore history and one manual snapshot on the published current Free plan. Minimize polling and writes, choose small metadata payloads, cap log retention, keep backups separate from test data, review usage. Recheck exact project entitlement before creating snapshots or branches. |
| [Groq limits](https://console.groq.com/docs/rate-limits) | Request/token ceilings depend on the account and model. Read the account's Limits page, set lower configurable application budgets, bound tokens and defer when exhausted; no automatic upgrade or paid model fallback. |
| [Resend free API](https://resend.com/features/email-api) | Published free transaction limits 3,000/month and 100/day. [Test sender](https://resend.com/docs/guides/neon-integration) delivers only to the registered account; use it for owner QA, not external campaigns. [Sending-only credentials](https://resend.com/docs/dashboard/api-keys/permissions), no automatic pay-as-you-go and no new recipients or domains without approval. |
| [Slack limits](https://docs.slack.dev/apis/web-api/rate-limits) | Respect method-specific limits, burst handling, per-channel posting limit, and HTTP 429 retry guidance. [Private history access](https://docs.slack.dev/reference/scopes/groups.history/) must be justified; do not expand scopes or scrape all history. [ACK promptly](https://docs.slack.dev/tools/bolt-js/concepts/acknowledge/) before provider calls. |
| GitHub / design tooling | Use existing account entitlements, lightweight CI and code-native UI assets. Optional free design references contain synthetic data only; app runtime never depends on third-party premium assets. |

A free deployment is suitable for learning, demos and controlled low-traffic use. Robust engineering reduces failures but cannot abolish provider quotas, cold starts, outages or delivery ambiguity. Fail closed at limits; do not silently spend money.

## 5. Release checklist (each phase)

1. Describe scope, security risks, expected behavior and rollback before editing; create a separate branch.
2. Run unit tests, synthetic adversarial tests, dependency/secret scans and isolated PostgreSQL checks; visually test the actual entry point. Use only synthetic records and mock external sends in CI.
3. Review changed files/tree; wait for required CI; merge to main only after passing gates. Verify auto-deploy exact commit, readiness, protected access and data preservation.
4. For authorized delivery tests, verify actual Slack and email receipts against the durable audit, reconcile uncertain results manually, and do not send duplicate tests. Keep unverified workflows disabled.
5. Update README/verification/runbook with dates, scope, evidence and remaining limitations. Public showcase must use synthetic data and truthful claims.

**Next work after alert redesign:** finish the post-release visual and controlled notification test; add the durable status-only history/reconciliation panel; verify private lookup permission and positive/negative command behavior; agree data retention and consent policy **before** enabling any real-member workflow. Then advance to queue/budget/observability, evidence-grounded evaluation, and reproducible deployment in separate tested releases.
