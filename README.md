# Slack AI Agent — Operations Studio

**Secure community operations engineering prototype.** A Node.js project demonstrating controlled integration verification, source-quoted private Slack note lookup, durable PostgreSQL audit and queue contracts, and a protected operations dashboard. The public review/scoring experience is entirely fictional. Real-member analysis, CRM writes and member-directed automation are disabled in this release; the proposed per-subject consent registry is not shipped.

[Public interactive demo](https://slack-ai-operations-demo.onrender.com/) · [Engineering checks](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions) · [Operations runbook](docs/operations-runbook.md) · [Verification evidence](docs/verification.md) · [Staging checklist](docs/staging-checklist.md) · [Portfolio case study](docs/portfolio-case-study.md) · [Engineering execution plan](docs/engineering-execution-plan.md) · [Browser sign-in and security](docs/browser-session-security.md)

## Try it in 60 seconds

Open the public demo, filter and sort the fictional member records, then run the eight Workflow Scenario Lab checks. The lab is a deterministic browser simulation, not a live provider test. The real deployment is separate and its dashboard is authenticated. Provider checks use fixed synthetic inputs and preserve real member records; no personal data is shared with portfolio visitors.

## Core capabilities

- Slack Bolt Socket Mode and private `/analyze ask` note lookup restricted to verified operators and the verified operations channel. Real-member analysis is not an enabled use case.
- LangChain + Groq GPT-OSS 120B, bounded diagnostic inference using fictional inputs and structured-output validation. No real-member profile scoring.
- PostgreSQL persistence, advisory locks, duplicate prevention, transaction-based migration and durable action claims. A synthetic-only [durable queue foundation](docs/durable-queue.md) provides idempotency, bounded leases and fencing; a bounded [synthetic worker lab](docs/synthetic-worker.md) runs only against a dedicated disposable loopback PostgreSQL database; no live worker registered.
- Authenticated responsive operations dashboard with live 30-second refresh, aggregate/status reporting, production QA evidence, a separate latest provider-check panel and bounded read-only integration history. An owner-only [Security & Reliability Center](docs/security-reliability-center.md) separates enforced release controls, configuration-only readiness, last-known runtime observations and bounded diagnostic evidence; it performs no additional provider requests or database queries. Owner integration operations and an opt-in aggregate-only viewer role are separated by [dashboard authorization](docs/dashboard-access.md). Member review filters and scoring examples belong to the public synthetic demo.
- First-party browser sign-in using the existing configured owner/viewer secret; bounded revocable sessions, no raw session identifier in database or client script. See [sign-in/security contract](docs/browser-session-security.md). This remains role authorization, not SSO, MFA or passkeys.
- Accessible integration-check confirmation, state-specific result cards, structured Slack Block Kit reports, and responsive HTML/plain-text email notifications.
- Fictional Google Sheets QA writes/readback in a dedicated synthetic tab; production CRM writes and review mutations are disabled. Explicit delivery tracking preserves uncertain status rather than blind retry.
- [Real-member processing boundary](docs/member-data-boundary.md): profile-derived outreach, digests and reminders are disabled, including through legacy configuration paths. No real consent grant or registry activation is claimed.
- A separate synthetic production QA tab and durable QA audit claims that do not modify real member or CRM records.

## Architecture

```mermaid
flowchart LR
  S[Verified operator Slack question] --> G{Operator and channel gate}
  G -->|Authorized| R[Bounded tagged-note retrieval]
  G -->|Denied| X[No action]
  R --> E[Exact source quote or abstention]
  T[Explicit synthetic provider check] --> C{Durable claim and budget}
  C --> A[Bounded diagnostic providers]
  A --> P[(PostgreSQL status-only audit)]
  P --> D[Protected dashboard]
  P --> U[Manual reconciliation if uncertain]
  J[Synthetic queue contract] --> P
  F[Fictional fixtures] --> M[Public static demo]
  N[Real member workflow] --> X
```

## Verification and rollout status

| Capability | Evidence |
| --- | --- |
| Reviewed project guide ([PR #16](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/16)) | Merged at commit `b6d74960bc5fdf242ff223bd96e115c69ccc5c30`; 269 local offline tests and [four successful exact-head CI jobs](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51321823249); reviewed public documentation answers with immutable citations and deterministic abstention. Live command verification remains separate. |
| Owner operations console candidate | 272 combined local offline regression tests, both isolated PostgreSQL suites, and deterministic fictional demo build passed. Bounded status-only summary and interactive diagnostic timeline. Actual private synthetic Chromium desktop/mobile keyboard, refresh, confirmation cancellation and role downgrade verified locally; not evidence of a current live owner session. |
| Previous merged baseline ([PR #12](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/12)) | 188 offline regression tests and [four successful CI jobs](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51298094316) at commit `04bc4bcbf16f78c44382a3f39b5b5e4b6e02099c`; this does not prove a new live authenticated owner session or current provider availability. |
| Merged Security & Reliability Center ([PR #13](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/13)) | Owner-only read-only status presentation; 193 local regression tests and [four green CI jobs](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51316219569). This does not prove current authenticated live behavior. |
| Security-first candidate ([PR #10](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/10)) | 171 historical local regression tests, deterministic demo build, checksum-verified tracked secret scan and npm audit reporting zero vulnerabilities at that release. |
| Automated regression tests (PR #9 baseline) | 161 local regression tests passed (101 deterministic safety fixtures; not a model-accuracy benchmark); CI gates and isolated PostgreSQL integration are tracked in GitHub Actions |
| PostgreSQL integration | Real disposable PostgreSQL migrations, concurrency and durable claims |
| Production database | Verified backup snapshot, additive six-column migration, original rows preserved |
| Live Groq, PostgreSQL, Slack | Real model inference, secure database read, verified owner DM in Slack history |
| Google Sheets | Real metadata read plus dedicated synthetic tab write/readback passed |
| Operations channel | Verified private workspace channel and actual QA message delivery |
| Production boundary | Verified controlled integration and private note lookup; real-member workflows disabled in this release |
| Email | Live owner-only integration-check email received on 23 December 2026, 05:19 UTC and post-release 05:30 UTC; SPF, DKIM and DMARC passed |

Controlled provider checks verified PostgreSQL, Groq synthetic inference, Sheets metadata, Slack owner notification and transactional email delivery. On 23 December 2026 at 12:52 IST, the PR #9 diagnostic recorded 1.72 s total elapsed and a separately verified Gmail receipt. This is a single observation, not a production p95 or uptime benchmark. No real member or production CRM record was created or modified by the check. A passing simulated test does not prove provider delivery; API acceptance is not inbox receipt. Never publish private production data or claim an unverified result. See [portfolio evidence](docs/portfolio-case-study.md).

## Run locally

Node.js 24 is the tested runtime. Use the committed lockfile. A [pinned non-root container and CI security gates](docs/container-ci.md) are provided; the existing production Render service remains Node-based.

```bash
npm ci
npm test
npm run demo
```

Visit `http://127.0.0.1:3000/demo`. `npm run build:demo` generates the public static fixture. For real PostgreSQL integration tests use an empty disposable loopback database with a name starting `slack_agent_test_`, then run `npm run test:postgres` with `SLACK_AGENT_TEST_DATABASE_URI`. Full instructions: [staging checklist](docs/staging-checklist.md).

## Configure and operate

Start from [.env.example](.env.example). Put actual keys in the hosting secret configuration, never a committed file, screenshot or chat. Hosted PostgreSQL requires verified TLS. Existing owner access requires the current random 32+ character token; the optional viewer credential is distinct and disabled unless configured. Browser sign-in uses `admin` and the existing secret at the exact dedicated Render HTTPS origin's `/login`; no new credential is needed. Existing explicit non-browser Basic/Bearer clients remain supported. See [sign-in guide](docs/browser-session-security.md) and [role boundaries](docs/dashboard-access.md). Slack operations require a private non-external-shared channel, bot membership and a verified operator allowlist.

- `GET /health`: process liveness; `GET /ready`: bounded DB readiness.
- `GET /login` and same-origin `POST /login`: existing role credential creates a bounded, opaque server-backed session; `POST /logout`: revoke the current session.
- Owner-authenticated `GET /status`: aggregate metrics and mode; `GET /dashboard`: protected role-specific reporting.
- Authenticated `POST /ops/self-test` with `X-Agent-Check: run`: fixed provider check, five-minute cooldown and rolling 24-hour check cap, no member/CRM records created. Optional owner email needs a verified sender and Resend API key.
- `PRODUCTION_QA_RUN_ID`: explicit one-time operator-configured QA run, atomically claimed in PostgreSQL; creates a separate fictional sheet tab if absent, verifies exact readback, and posts one labeled private Slack QA message. Replays do not resend; never overwrite an existing test tab with unexpected contents.

See [operations runbook](docs/operations-runbook.md) for configuration, safe rollout, credential handling, backup and rollback. Real-member workflows and profile-based marketing remain disabled; consent does not override [Slack platform policy](https://docs.slack.dev/developer-policy/). Any future legitimate real-data workflow needs a separately approved policy, deterministic enforcement, provider authorization and independent testing.

## Roadmap

[Local synthetic performance baseline](docs/performance-baseline.md) measures renderer-only latency, not production response time.
See [proposed consent and data governance](docs/data-governance.md), the [Slack scope diagnostic](docs/slack-scope-check.md) and [engineering execution plan](docs/engineering-execution-plan.md). Governance and real consent enforcement remain pending; the diagnostic does not enable history access.

Read the [zero-cost engineering roadmap](docs/roadmap.md) for staged architecture, measurable release gates, safety constraints and provider limits.

- Consent policy approval and deterministic enforcement for a legitimate permitted operational purpose; no profile-based marketing.
- Future identity-based sign-in/SSO, MFA or passkeys only with owner approval and manual enrollment, per-user revocation and tenant isolation; browser sessions remain shared-secret owner/viewer roles.
- Approved knowledge retrieval and deterministic evaluations, durable budget/telemetry controls.
- Isolated backup restore drill, container OS security scanning and future production delivery migration; OAuth only after platform and privacy review.

Project by **Vijay Kumar** · [GitHub](https://github.com/Vijay07012006) · AI-assisted engineering improvements reviewed through code, tests and documented evidence. Repository license text is not verified; package metadata alone does not establish a complete license grant.

### Private operational note lookup (optional, default off in configuration)
Use `/analyze ask ...` to retrieve bounded, tagged operational notes from the verified private operations channel. Returns exact source-quoted evidence, not AI-generated claims; no profile analysis, external model calls or records are written. Controlled live positive and unsupported-query tests passed on 23 Dec 2026; production remains limited to the verified operator and private operations channel. [Setup, scopes, safety and verification](docs/operations-qa.md).

### Public documentation reference (bounded rollout)

`/analyze docs help` offers a reviewed public repository documentation reference in the same verified operations channel. This candidate uses fixed public summaries/commit-pinned citations, not Slack history, a model or arbitrary web browsing. See [source and verification boundaries](docs/browser-session-security.md#public-project-documentation-lookup). Production live command evidence must be verified separately.

### Public release intelligence (bounded rollout)

`/analyze release` privately reports matching public main-push CI evidence for this fixed repository. No GitHub credentials or deployment actions; CI is not proof of production deployment or health. [Boundaries and operator verification](docs/release-intelligence.md).

### Private operational incident triage (bounded rollout)

`/analyze triage` privately ranks status-only manual incident review from recent durable integration checks. No provider call, model, record mutation or retry. [Authorization, evidence boundaries and verification](docs/incident-triage.md).

### Reviewed project guide

`/analyze guide <question>` returns one of 17 reviewed public project documentation summaries with an immutable citation, only in the authorized private operations channel. Unrelated, mixed, sensitive or unsupported requests abstain. No model, live provider request, member/CRM access or action. [Topics, matching and authorization](docs/project-guide.md).

### Owner operations console

The authenticated owner dashboard shows the retained aggregate count, bounded diagnostic claim totals, pending/review status and latest recorded finish. Use the labeled count filters or dropdown and keyboard-selectable claim timeline to inspect known outcomes; selection safely resets on protected live refresh while the filter persists. The separate viewer remains aggregate-only and the public demo remains fictional. [Console interaction, evidence limits and verification](docs/operations-console-ui.md).

### Human-approved Operations Action Center (candidate)

An owner browser session can create a fixed future-integration-check plan and explicitly approve or reject it. Approved means **not executed**; no provider call, automatic retry, arbitrary destination, member data or outreach. One UTC-day proposal, 24-hour expiry, durable concurrency/replay bounds and 30-day retention of the new table only. [Workflow, safeguards, migration and rollback](docs/operations-action-center.md).

### Phase 1: controlled workflow execution (candidate)

A separate explicit owner execution confirmation creates one durable, lease-fenced read-only database diagnostic per eligible approved plan. It checks actual PostgreSQL reachability and existing bounded historical diagnostic evidence only. Manual resume uses exact attempt fencing; no automatic worker, retry, provider send, member-data access or new service. [Execution workflow, evidence limits, migration and recovery](docs/controlled-workflow-execution.md).

### Phase 2: constrained AI-grounded public knowledge (candidate)

`/analyze knowledge <question>` retrieves an approved public guide topic and optionally uses the existing Groq model to order every reviewed evidence sentence. No raw question or Slack/private/member data is sent to the model, no arbitrary model text is rendered, and no tools, actions or database writes occur. Invalid or unavailable model output receives a clearly labeled deterministic fallback; `/analyze guide` remains model-free. [Evidence, scope, provider budget and verification](docs/project-knowledge.md).

### Phase 3: Observability & Incident Center (candidate)

Owner-only bounded process-local 15/60-minute activity, latency and outcome summaries, plus actual historical diagnostic elapsed-time evidence and fixed manual incident review. No request content, member identifiers, exporter, new query/storage, provider probe or paid service. [Metric definitions and verification](docs/observability-incident-center.md).

### Phase 4: optional owner passkeys (candidate)

Native WebAuthn owner passkey enrollment requires a verified owner browser session and fresh token proof. Sign in with user-verified device passkey, or use the unchanged owner token recovery and separate viewer login. Explicit revoke-all ends passkey-backed sessions only; optional passkeys are not mandatory MFA. [Enrollment, threat model, recovery and migration](docs/owner-passkeys.md).
