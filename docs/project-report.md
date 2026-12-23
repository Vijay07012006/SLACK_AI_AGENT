# Slack AI Agent — Project report

**Operations Studio** · Prepared for Vijay Kumar · 23 December 2026

## Executive summary

Slack AI Agent is a single-workspace engineering prototype for controlled operational assistance. It brings together a private Slack interface, an authenticated owner dashboard, PostgreSQL-backed workflow state, constrained AI evidence ordering, explicit diagnostic checks, and security-oriented verification. Its defining principle is that a useful assistant must distinguish **evidence, human authorization and actual execution**. The public demonstration contains only fictional data and is separate from the protected service.

This report describes implemented functionality, reproducible verification, practical examples, and remaining limits. It is not a production security certification, a customer adoption report, a promise of uptime, or proof of measured productivity savings.

## 1. Problem and purpose

Teams often ask common operational questions in chat, investigate failed integrations and need a reliable record of actions. An unrestricted chatbot or automation script can surface unsupported information, accidentally repeat work, make changes without approval, or expose member data. Free hosting and external provider quotas also make continuous background activity an unsuitable default.

This project demonstrates an alternative: scoped read-only workflows, source-linked knowledge, private operator access, durable evidence, clear recovery behavior, and human-controlled integration diagnostics. It is valuable as a learning project and portfolio example of backend architecture, AI boundaries, database concurrency, responsive UI, application security, and CI/CD.

## 2. Product capabilities

| Capability | What is delivered |
| --- | --- |
| Private Slack assistant | Exact operator and private-channel checks, bounded approved-note retrieval, reviewed public references, release/triage evidence and ephemeral responses. |
| AI knowledge | One reviewed topic selected from 17 public topics. The configured Groq model can order the approved evidence but cannot add facts or execute tools. Malformed, unavailable or unsupported responses yield fallback or abstention. |
| Human-approved workflows | Fixed plan, explicit approval/rejection, separate execution confirmation, durable claim, original expiry, fenced lease and bounded manual recovery. |
| Diagnostic integrations | Separate explicitly confirmed, capped synthetic provider check. Records status-only outcomes and optional authorized test notifications; acceptance is not a receipt. |
| Protected dashboard | Owner evidence, action center, count/status summaries, interactive history, responsive layout and bounded process-local 15/60-minute observations. Viewer is optional and aggregate-only. |
| Owner access | Revocable opaque sessions, same-origin mutation checks, optional user-verified passkeys through WebAuthn and existing token recovery. Optional passkey is not enforced MFA. |
| Engineering lab | Independent synthetic square-only worker for isolated PostgreSQL concurrency/failure exercises; not a deployed autonomous consumer. |
| Workspace preferences | The authenticated owner explicitly saves a 15/60-minute default observation window and comfortable/compact layout. Preferences persist in a scoped database row; reads of defaults and temporary viewing choices do not write. |

## 3. End-to-end workflow

```mermaid
flowchart TB
  S["Private Slack command"] --> G{"Operator and channel authorized?"}
  G -->|Yes| R["Retrieve approved evidence"]
  G -->|No| X["Deny"]
  R --> M{"Optional AI ordering"}
  M --> A["Validated ephemeral answer or fallback"]
  O["Owner signs in"] --> H["Session, role and origin checks"]
  H --> P["Propose plan"]
  P --> Q["Approve / reject"]
  Q -->|Approved| C["Separate execution confirmation"]
  C --> W["Claim durable read-only job"]
  W --> Z["Record outcome using live fence"]
  Z --> D[("PostgreSQL status/evidence")]
  H --> I["Separate confirmed integration check"]
  H --> WSP["Explicit workspace preference save"]
  WSP --> D
  I --> D
  D --> UI["Protected status and history"]
  F["Fictional fixtures"] --> DEMO["Separate static demo"]
```

There are two important distinctions. First, the Slack assistant returns evidence; it does not initiate the owner's operations. Second, confirming the narrow execution path checks database reachability and bounded existing status evidence, while a standalone integration check may contact configured providers with synthetic inputs. They use distinct authorization and intent gates.

A durable workflow can be queued, running, completed, failed, or effectively expired/recoverable. The record is unique per approved plan. A short lease with a new fence prevents stale workers from settling; a resume requires the exact previous attempt, the original unexpired authorization, and another human confirmation. At most two attempts. This protects the record, but it does not imply exactly-once external delivery.

## 4. Architecture and technology

| Layer | Technology / responsibility |
| --- | --- |
| Presentation | HTML/CSS/JavaScript; authenticated owner console; self-hosted licensed Manrope font; separate static fictional demo. |
| HTTP service | Node.js 24 and Express, closed request contracts, session/authentication, fixed operational endpoints. |
| Chat interface | Slack Bolt in Socket Mode, exact authorized channel/operator and requester-only replies. |
| Knowledge | LangChain/Groq with reviewed local public evidence, constrained model ordering and deterministic fallback. |
| Database | PostgreSQL on Neon stores plans, executions, audit evidence, sessions, public WebAuthn credentials and workspace preferences; additive migrations and durable integrity rules. |
| Diagnostics | Existing configured PostgreSQL, Groq, Slack, Sheets and optional email integration under explicit scoped checks. |
| Delivery and QA | Render Node service, separately tested non-root Docker delivery, lockfile-based CI and checksum-pinned secret scan. |

Information boundaries are deliberate. Public demo visitors never see owner evidence; optional viewers only see aggregate retained counts; owners deliberately cannot access identity-level member fields through the dashboard. The Slack allowlist is an operator gate, not a subject's consent. No real-member profiling, CRM writes, outreach, automatic digest or follow-up flow is enabled.

## 5. Useful scenarios

**Knowledge and onboarding.** An authorized new operator asks about command behavior, queue recovery or a release check. Reviewed sources are linked so the operator can validate the answer. If a question cannot be matched or AI output fails validation, the assistant abstains or provides a clearly labeled deterministic answer instead of inventing a conclusion.

**Manual operational check.** The owner creates and approves a fixed plan, then separately confirms a read-only diagnostic. A durable record displays the outcome. An interrupted attempt can be explicitly resumed only if eligible; refresh does not repeat an executed operation.

**Incident review.** The dashboard shows bounded process observations and recent stored status/history. Missing, stale or uncertain evidence remains explicit. The owner can consult provider-side history instead of assuming receipt or retrying automatically. Recorded outcomes do not assert current health.

**Workspace UI personalization.** An authorized owner saves preferred display density and observation window. This helps maintain a consistent view across sessions without altering diagnostic data. It does not create a new tenant or authorize workspace installation.

**Regression and recovery practice.** A developer runs fictional demos, offline tests, and an isolated PostgreSQL worker lab to show an expired lease, replay protection and stale-fence rejection without accessing the live database.

**Portfolio demonstration.** A recruiter can inspect a safe fictional UI, architecture, reproducible synthetic benchmarks and CI evidence without being shown private owner records, production identities or credentials.

## 6. Potential productivity benefits

The project centralizes vetted operational references, safe execution status and structured evidence. Plausible benefits include less time looking up repeated runbook answers, fewer manual context switches, fewer accidental duplicate requests, and clearer investigation handoffs. These benefits have not been measured in a workplace deployment.

**Illustrative scenario, not an observed saving:** assume an operator performs four routine checks per week, each normally taking 15 minutes to gather evidence manually. If a bounded assistant workflow reduces preparation to five minutes per check, the modeled saving is (15 - 5) × 4 = 40 minutes per week. Over four weeks, this is 160 minutes (2 hours 40 minutes). This assumes the queries are supported, the operator is authorized, the service is responsive, and all review/reconciliation work remains unchanged. It excludes cold starts, failed integrations, onboarding and maintenance. Measure a real matched baseline before making any savings claim.

## 7. Security, reliability and privacy

| Risk | Implemented control | Limit / action |
| --- | --- | --- |
| Unauthorized browser mutations | Owner-only session role, exact HTTPS Origin, explicit purpose-specific header, bounded route input | Do not weaken TLS/origin; viewer is aggregates only. |
| Credential compromise | Opaque server-backed sessions, version binding, expiry, revocation, optional passkeys | Recovery token remains sensitive; fresh rotation after compromise invalidates prior versions. |
| Passkey forgery/replay | Maintained WebAuthn verification, bound one-time challenge, RP/origin and user verification checks | Device trust and synchronized counter semantics have limits; recovery stays available. |
| AI fabrication/private leakage | Closed topic labels, reviewed evidence only, validated output permutation, no arbitrary tool output | Not broad RAG or a comprehensive PII detector; no sensitive questions. |
| Duplicate execution | Durable uniqueness, lease, fence, original deadline and explicit expected attempt | Exactly-once external effects are not promised; never blindly retry delivery. |
| Workspace preference isolation | Verified configured namespace, explicit parameterized scoped SQL, transaction-local database row-level policy | Disposable test demonstrates cross-namespace denial under ordinary non-BYPASSRLS role; the inspected administrative connection had BYPASSRLS and the actual application role was not established. This is not end-to-end tenant isolation. |
| Provider outage/uncertain receipt | Bounded requests, cooldowns, outcome/uncertainty labels and explicit reconciliation | Public/old status does not prove current provider health or receipt. |
| Dependency or secret risk | Lockfile, pinned runtime/container/actions, production npm audit and redacted pinned scanner | Snapshot/dependency checks do not cover all history, host secrets or system packages. |

Security controls are scoped to the current single-workspace prototype. Tests verify contracts; they do not prove universal security. Optional role credentials and passkeys are not a fully managed per-user identity or tenant system.

## 8. Verification and measured evidence

The public CI pipeline includes offline regression, real isolated PostgreSQL integration, network-disabled non-root container smoke testing, and checksum-pinned Gitleaks scanning. The production npm dependency audit is a separate vulnerability check.

**Verified feature baseline:** main `e7f1780a0fa98bd389862ad8bb0a3c7f2b2ba7ff`, [workspace preferences PR #25](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/25), [exact candidate CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51390413733). The tested feature candidate passed 365 offline tests, both real disposable PostgreSQL suites, all four CI jobs, deterministic fictional demo generation and pinned redacted secret scanning. The disposable WebAuthn/HTTPS browser and namespace tests demonstrate controlled fixture behavior, not security certification of the live service.

A reproducible [synthetic HTTP benchmark](performance-http-baseline.md) used the actual authenticated loopback HTTP handler with mocked session and database adapters, 20 warm-ups and 100 sequential samples. In the Phase 5 UI fixture, p50 was 2.659 ms, p95 6.164 ms, p99 16.532 ms, mean 3.813 ms, maximum 65.126 ms, and response HTML size 52,827 bytes. This is a specific shared-host observation; it excludes real PostgreSQL, browser/CSS rendering, network/provider latency, cold start and production traffic. It establishes no causal speedup, SLA or production capacity. Existing independent PostgreSQL tests validate behavior, not hosted latency.

Live checks are separate from local tests and static simulations. A deployed code revision and HTTP readiness do not prove that a specific Slack, model or provider transaction occurred. A provider's acceptance does not establish recipient delivery.

## 9. Reproduction, deployment and recovery

Provision only authorized existing infrastructure within its budget. Start from [.env.example](../.env.example), the [operations runbook](operations-runbook.md) and [staging checklist](staging-checklist.md). Keep actual credentials in private host settings. Set exact HTTPS origin, distinct optional viewer token, intended private operator/channel, TLS and reviewed provider configuration. No production secret belongs in a demo, repository or local synthetic test.

From a clean checkout: run `npm ci --ignore-scripts --no-audit --no-fund`, `npm test`, and `npm run demo` for credential-free demonstration at localhost:3000/demo. Run integration tests only against a separate fresh disposable loopback PostgreSQL database. The synthetic worker lab never runs as part of the deployed service.

Before deployment, review exact passing CI, backup metadata, additive schema changes and safe count invariants. After deployment, verify expected revision, HTTPS health/readiness and unauthenticated access controls. Owner enrollment and provider checks are separate explicit actions. On failure, redeploy a verified prior application revision while retaining additive tables; do not drop/restore over live data. For authentication compromise, plan authorized fresh token rotation and containment. For uncertain delivery, review existing evidence and actual authorized receipts instead of resending blindly.

Render free hosting can sleep; provider budgets and availability vary. The existing service is a Node deployment, not a guaranteed always-on worker or a production Docker migration. The public static demo is separately built from safe fictional fixtures.

## 10. Current scope and future expansion

The workspace preference addition demonstrates persistent scoped settings and an extensible namespace foundation, not tenant onboarding. Reads of defaults perform no insert; a new row is created only by an authenticated explicit owner save. The settings table has a transaction-local FORCE RLS policy, and a disposable two-namespace PostgreSQL test under an ordinary non-superuser, non-BYPASSRLS role verified separation. Parameterized application scope remains primary; the inspected administrative database connection had BYPASSRLS; the actual application role was not verified, and no production isolation guarantee is made. The configured deployment remains a single workspace with no new provider scopes, credentials, installation or onboarding.

The product is not an unrestricted AI agent, enterprise-wide Slack connector, production lead scoring tool or autonomous marketing platform. It has no verified per-subject consent registry, public OAuth installation, complete tenant identity/isolation, enforceable always-on SLA or verified monetization. These features are separate design and policy work, not implied by an operator role or a public repository.

For a future authorized product, priorities are enforceable tenant identity and isolation with scoped OAuth, purpose-specific consent/data retention, independently measured workloads, stronger recovery/observability, account-wide quota measurement, a reviewed distribution/license decision, and customer validation. Each should enter through a bounded design and test gate, not turn on legacy automation flags. No paid service is required for the current prototype's intended demonstration.

## 11. Portfolio and interview narrative

Position the project truthfully as a **security-first operations prototype integrating Slack, backend orchestration, database durability, bounded AI and authenticated UI**. Emphasize your own decisions, understanding, and validation; acknowledge AI-assisted implementation and review.

A strong demonstration: (1) open the public fictional workflow lab, (2) explain the secure evidence/authorization/execution distinction, (3) show synthetic concurrency/replay evidence, (4) explain optional WebAuthn and recovery, (5) inspect the actual CI and benchmark methodology, and (6) describe scope limits and future tenant isolation rather than overstating autonomy.

- What happens if an approval is replayed? A separate execution gate and unique durable row prevent new execution; a stale fence cannot settle.
- Why restrict the LLM? Fixed public evidence and output validation avoid arbitrary invented facts and model-driven tool execution.
- Why keep observability separate from recorded provider outcomes? Process counters reset, while recorded audit evidence is historical; neither alone proves current provider health.
- Why PostgreSQL rather than another queue service? The small bounded manual flow can leverage transactions, uniqueness and lease/fencing without a new paid dependency.
- What is the real value? Credible, reviewable engineering decisions under constrained infrastructure, not a claim of workplace ROI or autonomous CRM.

[Source repository](https://github.com/Vijay07012006/SLACK_AI_AGENT) · [Fictional demo](https://slack-ai-operations-demo.onrender.com/) · [Architecture and API](portfolio-engineering.md) · [CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions) · [Case study](portfolio-case-study.md)

The repository has no repository-level license text on the reviewed baseline; package metadata reports ISC and does not establish a new MIT grant. Do not relicense without the owner's explicit decision.
