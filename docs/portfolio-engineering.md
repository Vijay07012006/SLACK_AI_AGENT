# Engineering reference — Operations Studio

Architecture and runbook index for the configured single-workspace prototype and isolated owner pilot. The following first diagram describes the existing single-workspace path; the tenant path is shown separately below. Trust-boundary review against Phase 4 main `87a2c1e209a8f8ccc3670639164f80c47d4886c4`, integrated with Phase 5 UI main `a1c4ab9947e174bc25391d40a911d7fa66d7c6eb`. The visual refresh uses a locally served Manrope font with [license and provenance](fonts/README.md) and does not add a runtime font-provider call. This is not an independent security certification.

## Deployment and trust boundaries

```mermaid
flowchart TB
  subgraph Browser["Browser — authenticated owner"]
    B["Owner HTTPS session"]
    P["Optional device passkey"]
  end
  subgraph Service["Render Node.js service — one workspace"]
    H["Express routes / exact origin"]
    A["Role, intention, expiry and budget checks"]
    W["Fixed request-driven read-only execution"]
    T["Separately confirmed synthetic provider check"]
    M["Bounded process metrics"]
    S["Private Slack command router"]
    L["Reviewed evidence selection"]
  end
  subgraph Storage["Configured Neon PostgreSQL"]
    D[("Sessions and passkey public keys")]
    R[("Status-only QA ledger")]
    E[("Plans and execution records")]
  end
  subgraph Providers["Explicit allowlisted provider calls"]
    G["Groq — fixed public or synthetic input"]
    Q["Private Slack / Sheets / optional email"]
    GH["Public GitHub CI evidence"]
  end
  B --> H --> A
  P --> H
  A --> D
  A --> W --> E
  W --> R
  A --> T --> R
  T --> G
  T --> Q
  H --> M
  S --> L
  S --> M
  L --> G
  S --> GH
  L --> Q
  F["Separate static demo — fictional data"]:::safe
  classDef safe fill:#eef6f2,stroke:#486d60,color:#173e2f
```

The static demo has no runtime connection to the service or providers. Public tenant onboarding, general-purpose SSO and fine-grained member permissions are not shipped. The deployed owner pilot uses independently verified Slack identity, scoped membership and ordinary PostgreSQL roles. PostgreSQL's read operations are not equivalent to zero side effects for the separate explicitly confirmed diagnostic or session routes. No private or production endpoint appears in portfolio demos.

### Isolated workspace pilot and dormant foundations

```mermaid
flowchart TD
  A["Verified original Slack owner/private channel"] --> B["Short-lived pairing · revocable scoped session"]
  B --> C["Private Operations Studio"]
  C --> D[("Tenant preferences, templates, revisions, proposals")]
  D --> E["Ordinary roles · parameterized scope · forced RLS"]
  C --> Q["Fixed offline quality evidence"]
  D -. "No execution route" .-> F["Distinct approval + generation-bound intent"]
  F --> G["Atomic daily claim budget · fenced lease"]
  A -. "No new OAuth route" .-> H["Fresh explicit consent · one-time claim"]
  H --> J["Authenticated encrypted quarantine"]
  J --> R["Local revocation · no provider routing"]
  L[("Legacy scope and quarantine")] -. "Only reviewed import plan; no fallback" .-> D
  X["Public fictional fixtures"] --> Y["Offline demo and walkthrough"]
```

The tenant Studio is live for the verified single-owner pilot only. Execution,
new installation grant exchange, role/key provisioning and provider routing
remain disabled. The worker's 30 claims per UTC day and two attempts per step
are durable safety limits, not token/currency telemetry. The installation vault
binds exact app/team/workspace/owner generations and bot identity using
AES-256-GCM AAD and exposes no plaintext to callers. The legacy app and existing
quarantine stay independent. See [tenant access](tenant-access.md),
[execution](tenant-controlled-execution.md), [installation](tenant-installation-isolation.md),
[quality evidence](tenant-quality-evidence.md), and [the current project report](project-report.md).

## Boundaries by role

- **Public:** fictional static demo, minimal liveness/readiness response and generic login; no owner records.
- **Viewer (optional):** a distinct configured credential and aggregate retained-record count only, no operations, private evidence, passkey management or mutation.
- **Owner:** protected evidence and approved plan/execution controls; no identity-level member records or arbitrary operations. Browser cookies are opaque, server-backed, secure, HttpOnly and SameSite Strict. Role credential version, idle and absolute expiry, throttling and revocation apply. Optional WebAuthn owner passkeys are device-verified; token recovery remains an alternative rather than mandatory MFA.
- **Slack operator:** exact allowlisted operator and verified private non-external-shared operations channel. Replies are requester-only ephemeral. An operator allowlist is not subject consent, and legacy real-member paths deny unconditionally.

## Controlled execution

```mermaid
stateDiagram-v2
  [*] --> Pending : propose for UTC day
  Pending --> Approved : owner approval
  Pending --> Rejected : reject
  Pending --> Expired : original deadline
  Approved --> Queued : separate explicit confirmation
  Approved --> Expired : original deadline
  Queued --> Running : transactional claim with fence
  Running --> Completed : valid fence + evidence
  Running --> Recoverable : lease expires or retryable read failure
  Recoverable --> Running : explicit resume, expected prior attempt
  Recoverable --> Failed : attempts exhausted
  Running --> Expired : authorization expires
  Queued --> Expired : authorization expires
```

This is a conceptual display state machine. See [the exact durable/effective-state contract](controlled-workflow-execution.md), [Action Center](operations-action-center.md) and [queue foundation](durable-queue.md). One execution per approved plan, at most two explicitly confirmed attempts. A lease is capped by the original approval deadline; an older worker cannot settle with an obsolete fence. A crash after a claim is not consent to retry. The read-only operation is `SELECT 1` and at most 20 status-only recorded integration claims; it does not call integration providers or retrieve member details. Status projection does not expose job keys or claim tokens.

The separate synthetic square worker uses its own durable queue and disposable loopback database. It is never started in the live server. The separately confirmed provider check has its own throttles and may contact the configured authorized owner; uncertain deliveries require manual reconciliation, not exactly-once claims.

## Interface reference

Endpoints are listed as paths, never production URLs. The actual route/auth code is `index.js`, `src/services/dashboard-http-auth.js`, `dashboard-passkeys.js` and `operations-actions.js`.

| Endpoint | Access / meaning |
|---|---|
| `GET /health` | Minimal process liveness; demo has its own liveness response. |
| `GET /ready` | Bounded configured database reachability and service readiness, not provider or inbox health. |
| `GET /login`, `POST /login`, `POST /logout` | Role credential or current session; POST validates canonical origin; revocation is server-side. |
| `GET /dashboard` | Owner or optional viewer; viewer receives only an aggregate. |
| `GET /status` | Owner aggregate/runtime status; not a live provider check. |
| `POST /ops/self-test` | Owner only; explicit `X-Agent-Check: run`, browser origin/session controls, bounded durable claim; **may send synthetic diagnostics** to authorized destinations. |
| `GET /ops/actions` | Owner browser session only, bounded plan/execution evidence; manual-ready mode. |
| `POST /ops/actions/:day/:operation` | Owner browser, separate `X-Agent-Action: review`; allowed operations `propose`, `approve`, `reject`. |
| `POST /ops/executions/:day/execute`, `POST /ops/executions/:day/resume/:attempt` | Owner browser, separate `X-Agent-Execution: confirm-read-only`; exact date and attempt, no arbitrary request body/query. |
| `GET /passkeys/status` | Owner browser only; active count, not identifiers. |
| `POST /passkeys/register/options`, `POST /passkeys/register/verify`, `POST /passkeys/revoke` | Owner browser session, fresh token proof to begin enrollment and revoke; exact one-time challenges and user verification. |
| `POST /passkeys/login/options`, `POST /passkeys/login/verify` | Browser WebAuthn discovery and signed challenge verification; exact origin/RP ID, separate rate budget; no credential list. |
| `GET /demo` | Fictional data only; in live service requires optional demo flag, or standalone local demo mode. |

Passkey POSTs require `X-Agent-Passkey: ceremony`, strict bounded JSON, exact canonical origin and HTTPS cookie semantics. Use the dashboard rather than handcrafting mutation requests. A passkey or cookie cannot authorize Slack commands by itself.

### Slack commands

Private authorized operator workflow only, under existing readiness and scope gates. All commands are explicit, never scheduled.

| Command | Evidence / limit |
|---|---|
| `/analyze ask database backup` | Approved tagged private operational note, exact source quote or abstention; [notes boundary](operations-qa.md). |
| `/analyze docs help` | Fixed public reference, no model. |
| `/analyze guide queue lease recovery` | Reviewed topic and immutable source citation; no live status. |
| `/analyze knowledge queue lease recovery` | Fixed evidence ordered by optional existing Groq model, or explicitly labeled deterministic fallback; no private raw query or invented content. |
| `/analyze release` | Public matching-main CI evidence for fixed repo only; not a deployment trigger or proof of health. |
| `/analyze triage` | Bounded existing status ledger and manual recommendations, not a recovery action. |

The knowledge path's 17 reviewed topics and model input/output are deliberately narrow. It uses closed IDs and a model-produced ordering, has bounded deadlines, process-local quotas/no retries, and falls back model-free. It is not arbitrary retrieval-augmented generation, autonomous agent tool-calling or a comprehensive PII detector.

### Local CLI

```bash
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run build:demo
npm run demo
node scripts/benchmark-dashboard-http.js
```

Use `npm run test:postgres` only with a distinct, fresh disposable loopback test database as documented in [staging](staging-checklist.md). Demonstrate interrupted worker recovery with [synthetic worker instructions](synthetic-worker.md); do not run the CLI on the live service or use production credentials. [Docker smoke test](container-ci.md) uses the pinned non-root runtime with no external network.

## Threat model and residual risk

| Threat | Implemented control | Remaining risk / response |
|---|---|---|
| Leaked/reused owner token; session theft | Exact role/version check, opaque hashed session ID, cookie TTL, revoke current session; optional WebAuthn UV | Owner recovery token remains a powerful single factor; use trusted devices/password manager, rotate fresh on compromise. Passkeys are optional, not mandatory MFA. |
| Cross-site requests / forged host | Canonical exact HTTPS Origin, session role, explicit mutation header, bounded body | Do not loosen origin or TLS to fix login. Origin/rollback alone does not invalidate previous sessions; rotate token if compromised. |
| Passkey replay / forged attestation | Maintained exact-pinned WebAuthn verifier, one-time hashed browser-bound challenge, expiry, expected RP/origin, UV, transactional counter + session link | Device/passkey provider trust and synced zero counters have limits. Rate budget can be saturated; token recovery has independent budget. |
| Agent prompt injection / private query leak | Closed topic inputs, fixed public model evidence, bounded transport, strict ID permutation, no raw output/tools, deterministic fallback | Not general-purpose chatbot or comprehensive sensitive-text detector; never submit personal or credential text. |
| Duplicate or stale execution | Separate owner confirmation, durable keyed record, original expiry, lease/fence and expected attempt | Not exactly-once external delivery; expired/uncertain state is not permission to resend. |
| Member privacy / profiling | Unconditional denial before lookup/action, read-only fixed projections, public fictional fixture, ephemeral operator replies | No consent registry or multi-tenant implementation. No profiling/outreach expansion without separate policy and platform review. |
| Provider outage / free-tier cold start | Bounded requests, no blind retry, live/readiness check, recorded evidence, manual reconciliation | Free services can sleep; historical provider status/acceptance does not prove current health or receipt. |
| Supply chain / secret exposure | Lockfile, pinned Node/image/actions, checksum-verified redacted Gitleaks, production npm audit, isolated CI | Snapshot secret scan cannot cover all history formats/cloud credentials; npm audit excludes OS packages. No universal security claim. |
| Observability misuse | Fixed labels, bounded memory, no identity/body/URL/logger exporter; history separate | Process-local counters reset on restart and do not prove production availability. |

## Deployment, low-cost boundaries and rollback

1. Start from the existing single service and database, not a new paid plan. Existing Render Node deployment is separate from the tested Docker foundation. Confirm actual host/provider plan limits before any change; no 24/7 guarantee.
2. Review configuration **names only** in [.env.example](../.env.example) and [runbook](operations-runbook.md): `DATABASE_URI`, `DB_SSL_ENABLED`, `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_SIGNING_SECRET`, `SLACK_PRIVATE_CHANNEL_ID`, `SLACK_OPERATOR_IDS`, `GROQ_API_KEY`, `GROQ_MODEL`, `DASHBOARD_TOKEN`, distinct optional `DASHBOARD_VIEWER_TOKEN`, exact `DASHBOARD_ORIGIN` or existing `RENDER_EXTERNAL_URL`. Optional Sheets, QA and email settings remain separately authorized. Keep legacy member automation flags false. Avoid copying production env into local tests.
3. Verify exact candidate and green offline, PostgreSQL, secrets and container jobs. Save and verify database backup metadata; migrations on disposable DB first. Review additive DDL and preserve aggregate invariants. `PRODUCTION_READ_ONLY=true` skips migration/startup QA but is not a zero-write/zero-send guarantee for separately confirmed checks on initialized schema.
4. Deploy reviewed revision via existing host integration. Confirm exact deployed commit, HTTPS /health and /ready, login/unauthenticated gate, asset version and unchanged aggregate counts. User must perform any true owner passkey enrollment, command/model call or explicit provider diagnostic separately. Avoid secrets/public production artifacts.
5. If deployment fails, stop new actions, inspect safe logs and redeploy last verified safe application revision; retain additive tables and data. Never drop production schema or restore over live state as a rollback. In auth incidents, rotate to a fresh owner token after authorized containment; passkey-backed sessions already issued may remain valid across code rollback until token version changes. Treat uncertain sends as unresolved and compare actual provider history/receipts.
6. The static public demo has its own deploy. Generate `docs/demo.html` from exact accepted UI source, inspect for synthetic fixtures/no owner controls, secret-scan it, publish only the static artifact through the existing demo service and verify its public source revision/HTML digest. Do not replace or expose the private service. Until that separate release is verified, call the hosted demo an older fictional snapshot and use the current local demo for exact-code reproduction.

## Failure recovery demonstration

Use fresh disposable fixtures, not production. Run the isolated test suite and watch the controlled workflow's expired lease/replay/stale-fence assertions; see `test/postgres.integration.js`, `test/operations-executions.test.js` and the [synthetic worker recovery exercise](synthetic-worker.md). Simulate an interrupted UI request, refresh first to read stored state, then demonstrate the explicit eligible resume (at most two attempts). A completed plan cannot start a duplicate. This demonstrates recovery contracts rather than inducing a live outage. For delivery ambiguity use the demo scenario and explain why receipt reconciliation is manual.

## Evidence map

- [Pinned CI container/test/security contract](container-ci.md)
- [Verification history](verification.md) — dated historical observations, not current production measurements.
- [Controlled execution](controlled-workflow-execution.md), [knowledge](project-knowledge.md), [observability](observability-incident-center.md), [passkeys](owner-passkeys.md)
- [Synthetic HTTP benchmark](performance-http-baseline.md), [portfolio narrative](portfolio-case-study.md)

The next product-expansion phase (OAuth, account/tenant isolation, consent enforcement and distribution governance) is intentionally not implemented in this reference.
