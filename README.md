# Slack AI Agent · Operations Studio

A security-first Slack operations copilot with reviewed knowledge, an authenticated control center, durable PostgreSQL workflows, and an isolated workspace pilot. It makes a deliberate distinction between **evidence, authorization and execution**.

[Public fictional demo (earlier hosted snapshot)](https://slack-ai-operations-demo.onrender.com/) · [Portfolio walkthrough](docs/portfolio-tour.html) · [Project report](docs/project-report.md) · [Engineering reference](docs/portfolio-engineering.md) · [CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions)

> The public demo is fictional. The protected live service is a single-workspace pilot, not a distributed Slack app or an autonomous multi-tenant SaaS.

## What it does

| Capability | Status |
| --- | --- |
| Private Slack knowledge assistant | Reviewed source-linked answers, constrained optional Groq evidence ordering, deterministic fallback and abstention |
| Protected operations console | Owner sessions, optional WebAuthn passkeys, reviewed read-only operations, recorded diagnostics and process-local observation |
| Workspace Operations Studio | Verified Slack owner pairing, isolated scoped preferences, immutable workflow revisions, proposals and read-only provider evidence |
| Quality evidence | 60 deterministic tenant safety contracts; scope-limited proposal inventory; distinguishes unavailable live model quality/spend |
| Multi-actor execution foundation | Distinct approval, immutable execution intent, generation fencing, transactional leases and bounded claims; **not activated** |
| Installation security foundation | Exact consent, one-time state/binder, authenticated encryption and local revocation; **no new OAuth installation or provider routing** |

## Architecture

```mermaid
flowchart LR
  subgraph Active["Configured single-workspace service"]
    S["Private Slack"] --> K["Reviewed knowledge"]
    K --> M["Optional AI ordering"]
    M --> R["Validated response / fallback"]
    O["Protected owner console"] --> L["Explicit review and bounded operations"]
    L --> DB[("Legacy scoped state")]
  end
  subgraph Pilot["Isolated workspace pilot"]
    P["Verified owner pairing"] --> T["Scoped Studio"]
    T --> D[("Tenant PostgreSQL · forced RLS")]
    T --> Q["Offline safety evidence"]
  end
  subgraph Dormant["Tested foundations · disabled in production"]
    I["Distinct approval + intent"] --> W["Fenced worker and claim budget"]
    C["Fresh installation consent"] --> V["Encrypted quarantine + revoke"]
  end
  D -. "Separate activation review" .-> I
  D -. "Separate activation review" .-> C
  F["Fictional fixtures"] --> DEMO["Public static demo"]
```

**Stack:** Node.js 24 · Express · Slack Bolt (Socket Mode) · PostgreSQL/Neon · LangChain/Groq · SimpleWebAuthn · HTML/CSS/JavaScript · Render · Docker · GitHub Actions.

## Run and verify

No provider credentials are required for the fictional demo or fixed evaluations.

```bash
git clone https://github.com/Vijay07012006/SLACK_AI_AGENT.git
cd SLACK_AI_AGENT
npm ci --ignore-scripts --no-audit --no-fund
npm run demo
```

Open [127.0.0.1:3000/demo](http://127.0.0.1:3000/demo). This loopback demo does not connect to live providers.

| Command | Purpose |
| --- | --- |
| `npm test` | Offline regression tests |
| `npm run evaluate` | Reviewed knowledge contract evaluation |
| `npm run evaluate:tenant` | Versioned tenant safety contract report |
| `npm run build:demo` | Generate fictional static demo and standalone portfolio walkthrough |
| `npm run test:postgres` | Disposable loopback PostgreSQL integration |
| `npm start` | Configured service; follow the [runbook](docs/operations-runbook.md) |

Never point synthetic tests at a live database. As of [PR #57](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/57), 443 offline regression tests, 60 tenant contract cases, real isolated PostgreSQL tests, four CI jobs and deployment readiness passed. This is engineering verification, not a security certification or model-accuracy benchmark.

## Documentation

- [Project report](docs/project-report.md) and [interview case study](docs/portfolio-case-study.md): purpose, use cases, evidence, limitations and commercialization path.
- [Engineering reference](docs/portfolio-engineering.md), [workspace authorization](docs/tenant-access.md) and [tenant lifecycle](docs/tenant-lifecycle.md): trust boundaries, least-privilege identities and migration review.
- [Workspace Studio](docs/tenant-operations-studio.md), [controlled execution](docs/tenant-controlled-execution.md), [installation isolation](docs/tenant-installation-isolation.md) and [quality evidence](docs/tenant-quality-evidence.md).
- [Knowledge and AI](docs/project-knowledge.md), [knowledge evaluation](docs/agent-evaluation.md), [observability](docs/persistent-observability.md) and [incident review](docs/durable-incident-management.md).
- [Operations runbook](docs/operations-runbook.md), [.env.example](.env.example), [staging checklist](docs/staging-checklist.md) and [container verification](docs/container-ci.md).

## Security and limitations

Private data and credentials must never appear in the demo, Git history, screenshots or public logs. Tenant roles use explicit scope and forced row-level policies; separately tested future execution/OAuth capabilities are not reachable in the single-owner pilot. No automated outreach, real-member profiling, production CRM writes, arbitrary model tool execution or guaranteed uptime. Existing recorded provider outcomes do not certify current provider health.

**Author:** [Vijay Kumar](https://github.com/Vijay07012006). AI-assisted development and review with reproducible evidence. Package metadata reports ISC; no separate repository-wide license text or Slack endorsement is claimed.

## Copyright and collaboration

Copyright © 2026 Vijay Kumar. Rights in original project material are reserved except where applicable law, GitHub's terms, prior grants or separate licenses permit use. Commercial reuse and redistribution require separate permission where not already authorized. Third-party components retain their licenses. Constructive review and collaboration are welcome.
