# Operations runbook

## Release modes

**Read-only:** `PRODUCTION_READ_ONLY=true` probes the existing table and allows authenticated reporting and fixed provider checks, but denies production member/CRM writes. **Manual:** after backup, additive migration, private Slack channel membership and passing CI, set `PRODUCTION_READ_ONLY=false`; keep automatic features off. **Opt-in automation:** review each feature independently, verify consent and destination, and enable only intended workflows.

## Configuration reference

| Group | Required settings |
| --- | --- |
| Slack | `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_SIGNING_SECRET`, `SLACK_PRIVATE_CHANNEL_ID`, `SLACK_OPERATOR_IDS` |
| AI | `GROQ_API_KEY`, `GROQ_MODEL` (default GPT-OSS 120B) |
| PostgreSQL | `DATABASE_URI`, `DB_SSL_ENABLED=true` for hosted databases |
| Dashboard | `DASHBOARD_TOKEN` (random 32+ characters; Basic user `admin` or Bearer token) |
| CRM | `GOOGLE_CREDENTIALS`, `GOOGLE_SHEET_ID` |
| Owner test notification | `PRODUCTION_CHECK_USER_ID` (must be an allowlisted operator) |
| Email | `RESEND_API_KEY`, `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO` (authorized owner) |
| One-time QA | `PRODUCTION_QA_RUN_ID` (unique 8–80 lowercase alphanumeric, dash or underscore; integration-check- prefix reserved) |
| Private operational note lookup | `OPERATIONS_QA_ENABLED=false` by default; only enable after [controlled Slack scope and command verification](operations-qa.md) |

Keep `AUTO_ENABLED`, `AUTO_DM_ENABLED`, `MEMBER_ANALYSIS_ENABLED`, `CHANNEL_NOTIFICATIONS_ENABLED`, `RESEARCH_ENABLED`, `DIGEST_ENABLED`, and `FOLLOW_UP_ENABLED` false until appropriate authorization and checks. Consent-gated DMs also require `SLACK_DM_OPT_IN_USER_IDS` and a validated HTTPS `AUTO_DM_TRIAL_URL`. Never publish keys or private IDs.

## Backup and release gates

1. Identify intended Git branch, service, and database; verify actual CI and provider credentials without printing secret values.
2. Snapshot the production database and understand retention/restore limits. Exercise migrations on disposable PostgreSQL first; additive DDL only, short lock/statement limits; verify aggregate invariants and row counts. Do not invent IDs for legacy rows. Protect production restore/replacement with separate explicit approval.
3. Verify bot presence in the intended private non-external-shared channel and operator allowlist. Keep TLS verification enabled.
4. Test `/health`, `/ready`, unauthenticated dashboard rejection, authenticated `/status` and actual dashboard behavior. A successful deploy alone is not evidence of a working workflow.
5. Production QA is explicitly triggered using a unique run ID in secure hosting environment. It creates a durable claim in `operations_qa_runs`, validates fixed fictional model input, creates a new dedicated `Agent QA (Synthetic)` spreadsheet tab with fixed strings in an atomic batch if absent, checks exact readback, and attempts one labeled message only in the verified private channel. Do not retry uncertain outcomes automatically; inspect actual provider history and the QA ledger. Do not change the production CRM tab for testing.
6. Email: Use only the protected operator provider check after setting the authorized sender/recipient. Resend provider acceptance does not confirm mailbox receipt. The pre-upgrade test on 23 December 2026, 05:19:20 UTC (10:49:20 IST) confirmed actual owner email and matching Slack DM receipt; SPF, DKIM and DMARC passed, all five provider checks passed, and no member or CRM record was written. Repeat a controlled live test only when explicitly authorized after a new release. No auto outreach or arbitrary addresses.
7. Test manual `/analyze` with an explicitly consenting user, confirm expected one record and one private message, and reconcile any uncertain status. Only then consider feature flags.

## Durable operator provider checks

A database-backed rolling 24-hour maximum of 20 explicit operator checks (including uncertain/pending claims) is enforced before the five-minute cooldown. `PRODUCTION_CHECK_DAILY_LIMIT` can lower it from 0–20; invalid values fail closed. Each attempted provider records a bounded elapsed time in milliseconds in `durationsMs` alongside status-only audit outcomes. This is an app-level diagnostic budget, not an account-wide API usage or cost guarantee.

The dashboard uses an accessible in-app confirmation before requests, shows fixed per-provider outcomes and a separate latest completed status-only check. Slack reports use Block Kit with fallback text; email reports include responsive HTML and equivalent plain text. The interface distinguishes provider acceptance from confirmed mailbox delivery. No external fonts, tracking pixels, or premium assets are required.

- The authenticated `POST /ops/self-test` route requires the explicit `X-Agent-Check: run` header and a ready service. The upgrade stores a durable rolling five-minute claim in `operations_qa_runs` using a reserved integration-check- run ID, separate from operator-configured synthetic QA IDs. It records status-only outcomes, not note text, message bodies, personal data, credentials or provider identifiers.
- Repeated or concurrent checks within the claim window must not trigger duplicate external effects. The five-minute rolling window is **not** a guarantee of exactly-once delivery across time windows, crashes or external providers. A pending or uncertain result does not prove either failure or delivery. Do not retry automatically: inspect the actual Slack history and email mailbox/provider record first and reconcile the uncertainty manually.
- The dashboard synthetic QA panel excludes integration-check- claims and continues to show synthetic database/CRM/Slack QA evidence; never use it as proof of a new owner email receipt. A successful check uses fictional AI input, DB read and Sheets metadata access and does not create a member or CRM row.
- Local tests cover the upgraded claim logic. The earlier confirmed receipt is not evidence of a new post-upgrade live delivery; verify that separately before reporting it.

## Incident response

Use `/health` and `/ready` for first diagnosis; inspect redacted hosting logs. The authenticated dashboard shows stored records, QA evidence and permission/readiness indicators. Failed providers should never cause claims to be treated as successful. Preserve uncertainty states; check the provider before applying an operator reconciliation. Never reset tokens, turn off certificate verification or enable public access to compensate for a failure.

If unexpected writes, auth regression or wrong destination occurs, disable write and optional feature flags and redeploy the last known secure version. Additive database migrations do not require destructive rollback. To recover data, compare a snapshot restored to an alternate branch before considering any production replacement. Record the incident and release evidence privately. Avoid publishing live records or logs in the portfolio.

## Portfolio evidence

Share only synthetic demo screenshots, architecture, documented test commands, CI and non-identifying aggregate outcomes. Distinguish unit, integration, actual provider read, isolated QA write and confirmed delivery. Record the release revision and test date when updating the verification matrix.
