# Engineering verification evidence

Last synthetic production QA verified on **23 December 2026 at 10:10 IST**. A subsequent owner-only provider check was confirmed on **23 December 2026 at 05:19:20 UTC (10:49:20 IST)**.

## Evidence matrix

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
| Member workflows | Manual operator mode enabled; automated actions disabled | Actual member-targeted test and CRM live record reconciliation not verified |

[CI run](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51248839674) · [Release PR](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/4)

The dashboard displays real operational evidence under authentication. The portfolio demo is fictional. Do not confuse a successful synthetic contract check with authorization to contact real members or modify customer CRM data.

## Next release verification boundary

The later release adds durable claims for authenticated, explicitly triggered integration checks, using integration-check- prefixed IDs in the existing operations_qa_runs table, a rolling five-minute claim window, and status-only outcome recording. The dashboard's synthetic QA evidence excludes those reserved IDs, so it continues showing the original synthetic QA panel rather than email-check outcomes. The claim suppresses overlapping checks within the window; it is not an exactly-once delivery guarantee across time windows or external providers. An uncertain delivery must be reconciled against real provider history, not automatically retried.

This design and the default-off private operations note lookup are covered by regression tests. The private note lookup is extractive, not generative AI; controlled live Slack command and scope verification remain pending. The five-provider receipt evidence above predates the durable-check upgrade: it does **not** assert a successful post-upgrade live delivery, a member-directed workflow, or a production CRM record write.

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
