# Engineering verification evidence

Last synthetic production QA verified on **23 December 2026 at 10:10 IST**. An owner-only provider check was confirmed at **10:49:20 IST**; subsequent alert and private Slack lookup evidence is recorded below.

## Initial release evidence matrix (historical baseline)

| Layer | Verification | Result |
| --- | --- | --- |
| Application regression | `npm test` | 34/34 passed |
| Real isolated PostgreSQL | `npm run test:postgres` in GitHub Actions | Passed |
| Dependency audit | Render build npm audit | 0 known vulnerabilities reported at release time |
| Production deploy | Render deployment of main commit `bc67de35493efed4409884709fe6873cdb1536a9` | Live |
| Database backup | Verified Neon snapshot, then six additive columns | Existing five rows unchanged; no deletions |
| Private Slack channel | Actual installed bot membership and channel history | QA message observed; no public notification |
| Production DB audit | Durable one-time QA claim and completed result stored in PostgreSQL | Passed |
| Groq | Actual synthetic inference using GPT-OSS 120B | Passed |
| Google Sheets | Dedicated fictional QA tab, atomic cell write and exact readback | Passed; no real CRM row modified |
| Production email | Owner-only integration-check message received at 05:19:20 UTC; SPF, DKIM and DMARC passed | Actual mailbox receipt confirmed |
| Slack owner DM | Matching integration-check message observed in Slack history at 05:19:20 UTC | Actual delivery confirmed |
| Owner-only provider check | PostgreSQL, Groq, Sheets metadata read, Slack DM and transactional email | All five passed; no member or CRM record written |
| Historical manual-member mode (superseded) | Earlier release exposed manual operator commands | No live member-targeted test or real CRM reconciliation was verified; current release denies real-member paths unconditionally |

[CI run](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51248839674) · [Release PR](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/4)

The dashboard displays aggregate/status operational evidence under authentication and no individual member fields. The portfolio demo is fictional. Do not confuse a successful synthetic contract check with authorization to contact real members or modify customer CRM data.

## Durable provider check and private lookup boundary

The later release adds durable claims for authenticated, explicitly triggered integration checks, using integration-check- prefixed IDs in the existing operations_qa_runs table, a rolling five-minute claim window, and status-only outcome recording. The dashboard's synthetic QA evidence excludes those reserved IDs, so it continues showing the original synthetic QA panel rather than email-check outcomes. The claim suppresses overlapping checks within the window; it is not an exactly-once delivery guarantee across time windows or external providers. An uncertain delivery must be reconciled against real provider history, not automatically retried.

This design and the default-off private operations note lookup are covered by regression tests. The source lookup is extractive, not generative AI. The initial five-provider receipt above predates the durable-check upgrade; the later alert delivery and controlled live lookup evidence below must be considered separately. None of these checks asserts a member-directed workflow or production CRM record write.

## Data model (simplified)

```mermaid
erDiagram
    MEMBER_ANALYSES {
        integer id PK
        varchar member_id UK
        integer fit_score
        jsonb insights
        jsonb recommendations
        varchar review_state
        varchar crm_sync_state
        timestamp analyzed_at
    }
    OPERATIONS_QA_RUNS {
        varchar run_id PK
        timestamptz started_at
        timestamptz finished_at
        jsonb results
    }
```

`OPERATIONS_QA_RUNS` is separate from member records; the integration-check- namespace is reserved and recorded separately from synthetic QA dashboard evidence. Legacy records without verified IDs are preserved, not automatically reassigned. The data model diagram omits personal fields from the portfolio view. Production snapshots and provider logs are never published.

## Alert redesign evidence

On 23 December 2026, 05:47:51 UTC (11:17:51 IST), the owner-triggered check after PR #7 (`8d1d847`) wrote one completed durable check, delivered the structured Slack notification and multipart HTML/plain-text email, and confirmed database, Groq and Sheets metadata access. SPF, DKIM and DMARC passed. The owner separately confirmed the new dashboard modal and live provider cards. No member or production CRM record was written.

## Controlled live Slack lookup evidence

On **23 December 2026**, the owner reinstalled the app after approval and confirmed the private history scope (`groups:history`). The deployment enabled `OPERATIONS_QA_ENABLED` only for the configured, verified private operations channel and authorized operators; the release default remains off. No public-channel, DM-history or workspace-wide access is asserted.

| Time (IST) | Controlled test | Observed result |
| --- | --- | --- |
| 12:11 | Authorized operator asked for evidence from one deliberately tagged synthetic operational note | Exact note quoted, source link displayed, Slack indicated “Only visible to you”. |
| 12:12:32 | Render idle shutdown | Service stopped; an attempted question at 12:14 timed out. |
| 12:23 | After the dashboard woke the service, operator asked an unrelated question | Ephemeral unsupported-answer response: “No relevant approved operational note with a verified source was found. I cannot answer from this channel.” |

These two successful command results and the private history scope are owner-confirmed controlled live evidence. No live unauthorized-account/channel, untagged-note, arbitrary private-history or cross-workspace test is claimed; those restrictions have offline fixture coverage. Real member data was not used in the lookup test.

**Availability boundary:** [Render Free](https://render.com/docs/free) may suspend an idle web service. Wake the protected dashboard on demand, wait for the service to become ready, then invoke a question once. If a Slack command timed out, check the live service before manually retrying; do not claim it succeeded or automatically duplicate it. Slack requires prompt acknowledgment ([Bolt docs](https://docs.slack.dev/tools/bolt-js/concepts/acknowledge/)); the free deployment cannot guarantee background processing, always-on uptime or that deadline during a cold start. No artificial keepalive traffic is part of this design.

See [private lookup controls](operations-qa.md) and [local synthetic renderer timing](performance-baseline.md).

## PR #9 historical provider and queue baseline

[PR #9](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/9) and [Engineering verification CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51271890268) are historical evidence for the durable synthetic queue foundation, app-level per-day provider-check cap and provider elapsed-time recording. The 12:52 IST owner check recorded 1.72 s elapsed, including PostgreSQL 16 ms, Groq 413 ms, Sheets metadata 959 ms, private channel verification 51 ms, Slack message API 88 ms, email API acceptance 78 ms; matching Gmail receipt was separately verified. This is one diagnostic sample, not a performance percentile or end-to-end mailbox latency. No real member or CRM data was changed by the diagnostic. See [case study](portfolio-case-study.md).

## Current release security boundary (separate verification target)

The current code denies real-member profile collection, member analysis, CRM/ignore review mutations, profile-based outreach, digests and follow-ups unconditionally. Historical manual commands or old environment flags cannot activate them. The owner dashboard reads retained-record aggregates and operations evidence only; an absent or invalid separate viewer credential disables viewer access, and configured viewer access is aggregate-only. See [dashboard role boundary](dashboard-access.md) and [member-data boundary](member-data-boundary.md). Neither role is a subject consent mechanism. The proposed [consent registry and governance](data-governance.md) remain future work; no real consent enrollment or activation is shipped.

The [synthetic worker laboratory](synthetic-worker.md) is an explicit local disposable-database CLI for the one fictional computation type, not a live worker, production scheduler or external action executor. Candidate fixture tests check default denial, aggregate-only authorization, bounded local execution and isolation. Report final integrated regression counts, disposable PostgreSQL/CI results and separately approved live deployment/receipt evidence only after those gates finish; PR #9 evidence does not prove a new release.

## Security & Reliability Center merged baseline

The preceding merged [PR #12](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/12) baseline (commit `04bc4bcbf16f78c44382a3f39b5b5e4b6e02099c`) recorded 188 offline tests and [four successful CI jobs](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51298094316). The new [owner-only center](security-reliability-center.md) separates configuration and last-known state from completed diagnostic evidence. Its 193 local offline regression tests passed, and [PR #13 exact-head CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51316219569) completed all four jobs successfully before merge to main. Deployment and live authenticated behavior remain separate evidence; neither a fixture nor an earlier production receipt proves current provider health or owner browser login.

## Public release intelligence merged baseline

See [release intelligence](release-intelligence.md) for the fixed repository, authorization boundary, bounded GETs, abstention behavior and mock-only verification. [PR #14](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/14) recorded 199 local offline tests, both isolated PostgreSQL suites, and [four successful exact-head CI jobs](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51317521534). Deployment and any live command result remain separate gates.

## Private incident triage candidate

See [incident triage](incident-triage.md) for read-only ledger access, deterministic manual advice, timeout/cooldown behavior and test boundaries. Exact integrated CI and production behavior remain separate verification gates.
