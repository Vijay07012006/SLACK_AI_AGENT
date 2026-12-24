# Slack AI Agent

**Operations Studio** is a security-first Slack assistant and web console for controlled operational workflows, diagnostic evidence, and reviewed knowledge. It combines a private Slack command interface with human-reviewed execution, durable PostgreSQL state, and an authenticated dashboard.

[**Live fictional demo**](https://slack-ai-operations-demo.onrender.com/) · [Project report](docs/project-report.md) · [Architecture & API](docs/portfolio-engineering.md) · [CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions)

> The public demo uses fictional data; it is separate from the protected operations dashboard. If the hosted snapshot is unavailable, run the demo locally below.

## Features

| | |
| --- | --- |
| **Slack knowledge assistant** — private, source-linked answers, curated public guide, local document retrieval, evidence-based triage and release lookups. | **Controlled AI** — Groq orders fixed reviewed evidence; strict output validation and deterministic fallback prevent invented facts or actions. |
| **Human-approved workflow** — visual allowlisted design, reusable templates, separate plan approval and execution, durable claims and lease fencing. | **Operations dashboard** — responsive owner console, status history and process-local metrics; the optional viewer sees aggregates only. |
| **Secure sign-in** — revocable sessions, exact browser origin, optional owner passkeys and token recovery. | **Provider diagnostics** — capped, separately confirmed checks with synthetic inputs, status-only records and explicit uncertainty. |
| **Workspace preferences** — explicitly saved observability window and comfortable/compact display defaults; database-scoped to the configured verified workspace namespace. | **Verification lab** — credential-free fictional demo, isolated PostgreSQL worker tests, CI and reproducible synthetic benchmark. |

## Architecture

```mermaid
flowchart LR
    A["Slack operator"] --> B{"Private channel + role"}
    B --> C["Approved evidence"]
    C --> D{"Optional AI ordering"}
    D --> E["Ephemeral answer / fallback"]
    F["Owner dashboard"] --> G{"Session + exact origin"}
    G --> H["Propose and approve"]
    H --> I["Confirm execution"]
    I --> J["Fenced read-only job"]
    J --> K[("PostgreSQL + audit")]
    G --> L["Separate provider check"]
    L --> M["Fixed synthetic diagnostics"]
    M --> K
    K --> N["Protected status & metrics"]
    G --> WP["Explicit workspace preferences"]
    WP --> K
    P["Fictional fixtures"] --> Q["Public static demo"]
```

Slack evidence retrieval and owner execution are separate paths. Approval is not execution; provider checks have their own confirmation and budget. [Detailed trust boundaries and workflow reference](docs/portfolio-engineering.md).

**Stack:** Node.js 24 · Express · Slack Bolt (Socket Mode) · PostgreSQL / Neon · LangChain + Groq · SimpleWebAuthn · HTML/CSS/JavaScript · Render · Docker · GitHub Actions.

## Quick start

The fictional demo and offline tests need no provider credentials.

```bash
git clone https://github.com/Vijay07012006/SLACK_AI_AGENT.git
cd SLACK_AI_AGENT
npm ci --ignore-scripts --no-audit --no-fund
npm run demo
```

Open [localhost:3000/demo](http://127.0.0.1:3000/demo). Local demo mode binds to loopback, uses only fictional fixtures, and does not start the connected service.

| Command | Purpose |
| --- | --- |
| `npm test` | Offline regression suite |
| `npm run build:demo` | Generate standalone fictional demo |
| `npm run test:postgres` | Isolated disposable PostgreSQL tests |
| `node scripts/benchmark-dashboard-http.js` | Reproduce synthetic authenticated HTTP measurements |
| `npm start` | Configured service; follow the deployment runbook first |

Never point synthetic tests at a live database. [Staging checklist](docs/staging-checklist.md) · [Pinned Docker smoke test](docs/container-ci.md).

## Operator workflow

1. Sign in with the owner token or enrolled optional passkey and review the protected status.
2. Propose and approve the bounded check; separately confirm execution.
3. Read the durable result and handle any eligible interruption explicitly. Do not automatically retry uncertain delivery.
4. In the authorized private Slack channel, use `/analyze guide` for public references, `/analyze knowledge` for constrained AI ordering, or `/analyze triage` for recorded evidence. [Command reference](docs/portfolio-engineering.md#slack-commands).

## Deployment and security

Start from [.env.example](.env.example) and the [operations runbook](docs/operations-runbook.md). Keep actual secrets in private host settings, verify HTTPS origin, approved Slack channel and staging database, and review exact CI and backup evidence before release. Never place credentials in source, links, screenshots or public logs.

[Engineering verification](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions) exercises offline regression, real isolated PostgreSQL, a network-disabled non-root container and pinned secret scanning. [Synthetic benchmark methodology](docs/performance-http-baseline.md) records local fixture measurements, not a production SLA.

## Documentation

| Guide | Purpose |
| --- | --- |
| [Project report](docs/project-report.md) | Problem, design, workflow, use cases and evidence |
| [Engineering reference](docs/portfolio-engineering.md) | Architecture, interfaces, threats and recovery |
| [Controlled execution](docs/controlled-workflow-execution.md) | Durable claims, expiry and fencing |
| [Knowledge and AI](docs/project-knowledge.md) | Reviewed source, model/fallback and provider limits |
| [AI contract evaluation](docs/agent-evaluation.md) | Reproducible offline suite and scoped summary history |
| [Current knowledge catalog](docs/knowledge-catalog-release.md) | 114 exact reviewed passages and 47 offline contracts |
| [Incident review ledger](docs/durable-incident-management.md) | Grouped recorded failures and manual lifecycle |
| [Persistent observations](docs/persistent-observability.md) | Owner-controlled aggregate captures and historical trends |
| [Connector capability catalog](docs/connector-catalog.md) | Read-only configuration and scoped historical evidence |
| [Slack OAuth readiness](docs/slack-oauth-readiness.md) | Opt-in authorization, encrypted quarantine and rollout boundary |
| [Grounded project search](docs/grounded-project-search.md) | Pinned documentation retrieval and owner-only recorded evidence |
| [Observability](docs/observability-incident-center.md) | Metrics and historical evidence semantics |
| [Passkeys and sessions](docs/owner-passkeys.md) | Enrollment, revocation and recovery |
| [Workspace preferences](docs/workspace-preferences.md) | Scoped settings, explicit save and database policy |
| [Tenant migration](docs/tenant-migration.md) | Legacy routing boundary and staged tenant-data migration |
| [Tenant lifecycle](docs/tenant-lifecycle.md) | Review-only candidate planning and isolated logical restore rehearsal |
| [Tenant Operations Studio](docs/tenant-operations-studio.md) | Scoped preference editing, visual workflow design and immutable proposals |
| [Tenant controlled execution](docs/tenant-controlled-execution.md) | Dormant generation-bound authorization and execution safety gates |
| [Tenant installation isolation](docs/tenant-installation-isolation.md) | Explicit installation consent and scoped credential isolation plan |
| [Workspace authorization](docs/tenant-access.md) | Role matrix, isolated tenant access and opt-in verified owner check |
| [GitHub release evidence](docs/github-release-events.md) | Optional signed CI event history, durable replay protection and safe activation |
| [Durable workflow engine](docs/durable-workflows.md) | Versioned read-only steps, approval, due times and fenced recovery |
| [Visual workflow designer](docs/visual-workflow-designer.md) | Reusable scoped designs and exact immutable execution order |
| [Operator runbook](docs/operations-runbook.md) | Configuration, rollout, verification and rollback |
| [Portfolio case study](docs/portfolio-case-study.md) | Fictional demonstration and interview discussion |

## Current scope

Single-workspace prototype with bounded, manually executed durable multi-step workflows, workspace-scoped UI preferences and optional passkeys (not enforced MFA). Preference separation uses explicit SQL; the RLS policy is tested with an isolated ordinary database role, not a verified production tenant boundary. No real-member profiling, outreach, production CRM writes, automated follow-ups or general-purpose model tool execution. An optional signed GitHub event ledger can record reviewed CI evidence once configured. Stored diagnostic outcomes are not current provider health; no always-on availability is promised. An isolated workspace authorization layer includes a separately provisioned, opt-in Slack identity check; the default deployment remains single-workspace, and multi-tenant onboarding and distribution are not enabled.

**Author:** [Vijay Kumar](https://github.com/Vijay07012006). AI-assisted engineering with documented decisions, tests and limitations. A repository-level license grant is not established by package metadata alone.
