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
| One-time QA | `PRODUCTION_QA_RUN_ID` (unique 8–80 lowercase alphanumeric, dash or underscore) |

Keep `AUTO_ENABLED`, `AUTO_DM_ENABLED`, `MEMBER_ANALYSIS_ENABLED`, `CHANNEL_NOTIFICATIONS_ENABLED`, `RESEARCH_ENABLED`, `DIGEST_ENABLED`, and `FOLLOW_UP_ENABLED` false until appropriate authorization and checks. Consent-gated DMs also require `SLACK_DM_OPT_IN_USER_IDS` and a validated HTTPS `AUTO_DM_TRIAL_URL`. Never publish keys or private IDs.

## Backup and release gates

1. Identify intended Git branch, service, and database; verify actual CI and provider credentials without printing secret values.
2. Snapshot the production database and understand retention/restore limits. Exercise migrations on disposable PostgreSQL first; additive DDL only, short lock/statement limits; verify aggregate invariants and row counts. Do not invent IDs for legacy rows. Protect production restore/replacement with separate explicit approval.
3. Verify bot presence in the intended private non-external-shared channel and operator allowlist. Keep TLS verification enabled.
4. Test `/health`, `/ready`, unauthenticated dashboard rejection, authenticated `/status` and actual dashboard behavior. A successful deploy alone is not evidence of a working workflow.
5. Production QA is explicitly triggered using a unique run ID in secure hosting environment. It creates a durable claim in `operations_qa_runs`, validates fixed fictional model input, creates a new dedicated `Agent QA (Synthetic)` spreadsheet tab with fixed strings in an atomic batch if absent, checks exact readback, and attempts one labeled message only in the verified private channel. Do not retry uncertain outcomes automatically; inspect actual provider history and the QA ledger. Do not change the production CRM tab for testing.
6. Email: Use the protected provider check only once after setting authorized sender/recipient. Resend provider acceptance does not confirm mailbox receipt. No auto outreach or arbitrary addresses.
7. Test manual `/analyze` with an explicitly consenting user, confirm expected one record and one private message, and reconcile any uncertain status. Only then consider feature flags.

## Incident response

Use `/health` and `/ready` for first diagnosis; inspect redacted hosting logs. The authenticated dashboard shows stored records, QA evidence and permission/readiness indicators. Failed providers should never cause claims to be treated as successful. Preserve uncertainty states; check the provider before applying an operator reconciliation. Never reset tokens, turn off certificate verification or enable public access to compensate for a failure.

If unexpected writes, auth regression or wrong destination occurs, disable write and optional feature flags and redeploy the last known secure version. Additive database migrations do not require destructive rollback. To recover data, compare a snapshot restored to an alternate branch before considering any production replacement. Record the incident and release evidence privately. Avoid publishing live records or logs in the portfolio.

## Portfolio evidence

Share only synthetic demo screenshots, architecture, documented test commands, CI and non-identifying aggregate outcomes. Distinguish unit, integration, actual provider read, isolated QA write and confirmed delivery. Record the release revision and test date when updating the verification matrix.
