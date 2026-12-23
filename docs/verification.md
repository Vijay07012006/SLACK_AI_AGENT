# Engineering verification evidence

Last production QA verified on **23 December 2026 at 10:10 IST**.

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
| Production email | Resend configuration absent at this checkpoint | Not verified |
| Member workflows | Manual operator mode enabled; automated actions disabled | Actual member-targeted test and CRM live record reconciliation not verified |

[CI run](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51248839674) · [Release PR](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/4)

The dashboard displays real operational evidence under authentication. The portfolio demo is fictional. Do not confuse a successful synthetic contract check with authorization to contact real members or modify customer CRM data.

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

`OPERATIONS_QA_RUNS` is separate from member records. Legacy records without verified IDs are preserved, not automatically reassigned. The data model diagram omits personal fields from the portfolio view. Production snapshots and provider logs are never published.
