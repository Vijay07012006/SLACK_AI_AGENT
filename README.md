# Slack AI Agent — Operations Studio

**Secure community intelligence and operator-reviewed CRM.** A self-developed Node.js application that turns authorized Slack events and operator requests into structured AI recommendations, tracks review and CRM outcomes in PostgreSQL, and provides a private operations dashboard. Scores are suggestions for human review, not verified facts about people.

[Public interactive demo](https://slack-ai-operations-demo.onrender.com/) · [Engineering checks](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions) · [Operations runbook](docs/operations-runbook.md) · [Verification evidence](docs/verification.md) · [Staging checklist](docs/staging-checklist.md)

## Try it in 60 seconds

Open the public demo, filter and sort the fictional member records, then run the eight Workflow Scenario Lab checks. The lab is a deterministic browser simulation, not a live provider test. The real deployment is separate: its dashboard is authenticated, uses real PostgreSQL data, and never shares personal data with portfolio visitors.

## Core capabilities

- Slack Bolt Socket Mode, gated events and private `/analyze` commands for allowlisted operators.
- LangChain + Groq GPT-OSS 120B, bounded inference, strict structured-output validation and no member name/email sent to the model.
- PostgreSQL persistence, advisory locks, duplicate prevention, transaction-based migration and durable action claims. A synthetic-only [durable queue foundation](docs/durable-queue.md) provides idempotency, bounded leases and fencing; no live worker registered.
- Authenticated responsive dashboard with live 30-second refresh, interactive filters, sorting, risk/CRM state, production QA evidence, and a separate latest provider-check panel and bounded read-only integration history.
- Accessible integration-check confirmation, state-specific result cards, structured Slack Block Kit reports, and responsive HTML/plain-text email notifications.
- Operator-reviewed Google Sheets CRM, RAW values, explicit delivery tracking and uncertain-result reconciliation rather than blind retry.
- Optional consent-gated DM, internal alerts, digests and reminders; automation defaults to off.
- A separate synthetic production QA tab and durable QA audit claims that do not modify real member or CRM records.

## Architecture

```mermaid
flowchart LR
  S[Slack Socket Mode] --> G{Operator / consent gate}
  G -->|Authorized| Q[Bounded queue]
  G -->|Denied| X[No action]
  Q --> A[Groq structured output]
  A --> V{Validate schema}
  V -->|Valid| P[(PostgreSQL)]
  V -->|Invalid| X
  P --> D[Private dashboard]
  P --> H[Private operator review]
  H --> C{Atomic CRM claim}
  C --> W[Google Sheets RAW write]
  C --> U[Manual reconciliation if uncertain]
  F[Fictional fixtures] --> M[Public static demo]
  T[One-time production QA] --> P
  T --> W
```

## Verification and rollout status

| Capability | Evidence |
| --- | --- |
| Automated regression tests | 161 local regression tests passed (101 deterministic safety fixtures; not a model-accuracy benchmark); CI gates and isolated PostgreSQL integration are tracked in GitHub Actions |
| PostgreSQL integration | Real disposable PostgreSQL migrations, concurrency and durable claims |
| Production database | Verified backup snapshot, additive six-column migration, original rows preserved |
| Live Groq, PostgreSQL, Slack | Real model inference, secure database read, verified owner DM in Slack history |
| Google Sheets | Real metadata read plus dedicated synthetic tab write/readback passed |
| Operations channel | Verified private workspace channel and actual QA message delivery |
| Manual production mode | Running after validated private channel and database migration; automation off |
| Email | Live owner-only integration-check email received on 23 December 2026, 05:19 UTC and post-release 05:30 UTC; SPF, DKIM and DMARC passed |

A 23 December 2026, 05:30 UTC controlled post-PR #6 production check verified PostgreSQL, Groq, Google Sheets read, Slack owner DM and transactional email delivery. No real member or CRM record was created or modified. The live QA evidence is privately visible in the operations dashboard. A passing simulated test does not prove provider delivery. Never publish private production data or claim an unverified result.

## Run locally

Node.js 24 is the tested runtime. Use the committed lockfile.

```bash
npm ci
npm test
npm run demo
```

Visit `http://127.0.0.1:3000/demo`. `npm run build:demo` generates the public static fixture. For real PostgreSQL integration tests use an empty disposable loopback database with a name starting `slack_agent_test_`, then run `npm run test:postgres` with `SLACK_AGENT_TEST_DATABASE_URI`. Full instructions: [staging checklist](docs/staging-checklist.md).

## Configure and operate

Start from [.env.example](.env.example). Put actual keys in the hosting secret configuration, never a committed file, screenshot or chat. Hosted PostgreSQL requires verified TLS. Dashboard access requires a random 32+ character token. Slack operations require a private non-external-shared channel, bot membership and a verified operator allowlist.

- `GET /health`: process liveness; `GET /ready`: bounded DB readiness.
- Authenticated `GET /status`: aggregate metrics and mode; `GET /dashboard`: private reporting.
- Authenticated `POST /ops/self-test` with `X-Agent-Check: run`: fixed provider check, five-minute cooldown, no member/CRM records created. Optional owner email needs a verified sender and Resend API key.
- `PRODUCTION_QA_RUN_ID`: explicit one-time operator-configured QA run, atomically claimed in PostgreSQL; creates a separate fictional sheet tab if absent, verifies exact readback, and posts one labeled private Slack QA message. Replays do not resend; never overwrite an existing test tab with unexpected contents.

See [operations runbook](docs/operations-runbook.md) for configuration, safe rollout, credential handling, backup and rollback. Do not enable autonomous member actions or bulk outreach without appropriate consent and per-feature verification.

## Roadmap

[Local synthetic performance baseline](docs/performance-baseline.md) measures renderer-only latency, not production response time.
See [proposed consent and data governance](docs/data-governance.md) and the [Slack scope diagnostic](docs/slack-scope-check.md). Governance is pending approval and implementation; the diagnostic does not enable history access.

Read the [zero-cost engineering roadmap](docs/roadmap.md) for staged architecture, measurable release gates, safety constraints and provider limits.

- Consent, retention and deletion governance plus operator reconciliation UI.
- Controlled live verification of optional, source-quoted private operational note retrieval.
- Durable observability, provider latencies and AI usage limits.
- Continuous provider monitoring and containerized deployment workflow.

Developed by **Vijay Kumar** · [GitHub](https://github.com/Vijay07012006)

### Private operational note lookup (optional, default off in configuration)
Use `/analyze ask ...` to retrieve bounded, tagged operational notes from the verified private operations channel. Returns exact source-quoted evidence, not AI-generated claims; no profile analysis, external model calls or records are written. Controlled live positive and unsupported-query tests passed on 23 Dec 2026; production remains limited to the verified operator and private operations channel. [Setup, scopes, safety and verification](docs/operations-qa.md).
