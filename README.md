# Slack AI Agent — Operations Studio

**A security-first, single-workspace operations console and Slack assistant.** Built with Node.js, Express, Slack Bolt, PostgreSQL and constrained Groq inference. It demonstrates explicit human authorization, evidence-grounded answers, durable execution records and fail-closed access — not autonomous member profiling or marketing.

[Public fictional demo](https://slack-ai-operations-demo.onrender.com/) · [Engineering checks](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions) · [Architecture & threat model](docs/portfolio-engineering.md) · [Case study & 90-second walkthrough](docs/portfolio-case-study.md) · [Operator runbook](docs/operations-runbook.md)

> The public static demo is a separately deployed fictional snapshot. The locally generated demo follows this checkout. Neither is a public preview of the authenticated production dashboard.

## See it in action

1. Open the fictional demo. Filter and sort the sample records and run the eight deterministic Workflow Scenario Lab checks. These are simulations; no Slack, AI, Sheets, email or database request occurs.
2. Read the [workflow state machine](docs/portfolio-engineering.md#controlled-execution) to see how an owner approves a plan and separately authorizes its narrowly scoped work, and how an interrupted attempt can be resumed safely.
3. Inspect [the CI pipeline](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions), [API and command reference](docs/portfolio-engineering.md#interface-reference), and [synthetic HTTP benchmark](docs/performance-http-baseline.md). All production access is authenticated and intentionally separate from the demo.

## What the application actually does

| Capability | Contract |
|---|---|
| Secure dashboard | Owner and optional aggregate-only viewer roles, opaque revocable sessions, exact HTTPS origin for browser mutations and explicit owner confirmation. Responsive visual system and locally served Manrope font ([license and provenance](docs/fonts/README.md)). Optional owner passkeys require device verification and fresh token proof for enrollment; token recovery remains, so this is **not enforced MFA**. [Sessions](docs/browser-session-security.md) · [Passkeys](docs/owner-passkeys.md) |
| Controlled execution | One fixed future-check plan per UTC day, explicit approve/reject and separate owner execution confirmation. Durable identity/attempt/lease/fence; read-only PostgreSQL reachability and a bounded safe audit lookup. Manual resume only; no background runner or external effect. [Workflow](docs/controlled-workflow-execution.md) |
| Private Slack assistance | `/analyze ask` returns bounded source-quoted approved private notes; `/analyze guide` and `/analyze docs` return curated public references; `/analyze release` and `/analyze triage` expose bounded evidence, not new actions. [Commands](docs/portfolio-engineering.md#slack-commands) |
| Constrained AI knowledge | `/analyze knowledge` may use Groq to order the fixed reviewed evidence for one of 17 public topics. Unknown inputs abstain; malformed/absent model output falls back deterministically. No private question or member data reaches this model path, and it cannot create facts or call tools. [Evidence and quota boundaries](docs/project-knowledge.md) |
| Integration verification | Distinct, explicitly confirmed and capped provider check using synthetic input, optional authorized test notification, status-only history and uncertainty labels. Provider acceptance is not receipt. [Runbook](docs/operations-runbook.md) |
| Observability | Owner-only bounded process-local 15/60-minute aggregates, mean/max latency and outcome counts; separate persisted recent diagnostic evidence. No chart claims current provider health; process metrics reset on restart. [Metric definitions](docs/observability-incident-center.md) |
| Engineering lab | Durable PostgreSQL queue and a bounded synthetic square-only CLI worker (not deployed). Non-root pinned container, offline regression, real disposable PostgreSQL and secret scanning. [Worker](docs/synthetic-worker.md) · [CI](docs/container-ci.md) |

## System architecture

```mermaid
flowchart LR
  O["Authenticated owner browser"] --> G["Express session + role + origin checks"]
  G --> P["Separate plan and execute confirmation"]
  P --> W["Request-driven fenced diagnostic"]
  W --> D[("PostgreSQL: execution and bounded status history")]
  G --> C["Explicit capped provider check"]
  C --> I["Fixed synthetic inputs / authorized test notifications"]
  C --> D
  S["Verified operator in private Slack channel"] --> Q["Closed command routing"]
  Q --> R["Reviewed sources or approved note lookup"]
  R --> E["Ephemeral evidence / abstain"]
  R --> K["Optional Groq ranks fixed public evidence"]
  K --> E
  D --> V["Protected aggregate / owner evidence views"]
  F["Fictional fixtures"] --> B["Separate static demo"]
  M["Legacy real-member automation"] --> X["Denied"]
```

The browser dashboard and Slack assistant share authorization contracts and deliberately separate the provider-check path from the read-only execution path. See [detailed trust boundaries and failure recovery](docs/portfolio-engineering.md).

## Run without credentials

Node.js **24.24.0** is the pinned CI runtime. From a clean checkout:

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run demo
```

Open `http://127.0.0.1:3000/demo`. The demo binds to loopback and never starts the real service or providers. To generate the separate static artifact: `npm run build:demo`. To measure the current synthetic authenticated HTTP fixture: `node scripts/benchmark-dashboard-http.js` (clean environment; no `.env` file).

Further checks: [disposable PostgreSQL tests and staging](docs/staging-checklist.md), [network-disabled Docker smoke check](docs/container-ci.md), [synthetic worker recovery exercise](docs/synthetic-worker.md). Never point test commands at a live database.

## Evidence, limitations and roadmap

| Evidence layer | Verifiable baseline |
|---|---|
| Phase 1: manual durable execution | [PR 19](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/19) · [CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51331338603) |
| Phase 2: constrained knowledge | [PR 20](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/20) · [CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51335836751) |
| Phase 3: observability | [PR 21](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/21) · [CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51339428854) |
| Phase 4: browser passkeys | [PR 22](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/22) · [CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51342939702) · 360 offline tests and four exact-head jobs passed at that historical baseline |
| Phase 5: UI and portfolio readiness | [PR 24](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/24) · [UI verification CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51385126171) · [Synthetic HTTP benchmark](docs/performance-http-baseline.md) · [Reproduction, threat model, rollout and rollback](docs/portfolio-engineering.md) · current CI status is on the [Actions page](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions) |

Passing tests support specific contracts, not model accuracy, universal security, actual provider delivery, uptime or a production load guarantee. The prototype is on free hosting; services can sleep, provider limits change and there is no SLA. Real member reading/scoring, outreach, production CRM writes, automated digests and follow-ups are denied, even under legacy enabled flags. No verified per-subject consent registry, multi-tenant isolation, public Slack installation/OAuth, managed identity/SSO, permanent worker or monetization is shipped. See [member boundary](docs/member-data-boundary.md), [roadmap](docs/roadmap.md) and [engineering plan](docs/engineering-execution-plan.md), whose earlier milestones remain historical.

## Configure responsibly

Use [.env.example](.env.example) and the [configuration/deployment runbook](docs/operations-runbook.md). Actual secrets belong only in private host configuration; never in source, screenshots, URLs, chat or public logs. Verify the exact branch, test gates, database backup, TLS and channel privacy before releasing. A release does not authorize live provider tests, credential rotation or passkey enrollment. Public demo visitors should never get the private dashboard URL or production identifiers.

Project by **Vijay Kumar** · [GitHub](https://github.com/Vijay07012006). AI-assisted development with engineering decisions, verification and evidence documented. Repository license text has not been verified; package metadata alone is not a complete license grant.
