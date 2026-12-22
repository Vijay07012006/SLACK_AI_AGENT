# Slack AI Agent & Community CRM

A Node.js/Express application using Slack Bolt, PostgreSQL, and Groq via LangChain to help community operators review product relevance and manage a CRM. Scores are suggestions for human review, not verified assessments of a person. No automatic participation or outreach is enabled by default.

## Architecture
- Slack Socket Mode receives join events and commands; an opt-in event gate and serial queue constrain processing.
- Manual `/analyze @U...` runs in a verified private, non-external-shared operations channel for allowlisted operators only.
- Optional company research accepts exact explicitly approved HTTPS domains, does not follow redirects, and rejects nonpublic IPv4 destinations. No identity matching by name.
- AI output undergoes strict schema validation; input excludes member names and email addresses from the model call. Invalid output fails closed.
- PostgreSQL saves analyses and provides per-member transaction-scoped advisory locking, duplicate prevention, and action claims.
- Operations dashboard requires a secret token, renders HTML escaped server-side, contains no third-party assets or email addresses, and provides aggregate counts and recent trends.
- Google Sheets CRM is a manual operator action using saved record IDs and RAW cell writes. An uncertain delivery stays pending/uncertain; reconcile manually.
- Autonomous internal sales alerts and member DMs are opt-in. A DM additionally requires a specific consented Slack user ID and HTTPS trial URL.
- Digest and follow-up reminders are opt-in at 09:00 Asia/Kolkata. Follow-ups distinguish claimed from confirmed notifications.

## Local installation and offline tests
Node.js 24 is the tested runtime. Use the committed lockfile.

```bash
npm ci
npm test
```

Offline tests use synthetic Slack users, stubbed provider calls, a fake DB and a localhost HTTP server. They do not require real tokens, real member data, or a running database. The default test suite does not execute `testdb.js`.

## Configuration

Copy `.env.example` to an ignored `.env` only in an isolated local environment. For deployment, set secrets directly in the hosting platform. Never add actual tokens or keys to GitHub, logs or chat.

| Variable | Purpose |
|---|---|
| SLACK_BOT_TOKEN, SLACK_SIGNING_SECRET, SLACK_APP_TOKEN | Your **application's** staging Slack credentials (not a ChatGPT Slack connector) |
| SLACK_PRIVATE_CHANNEL_ID | Private internal operations channel that the app bot has joined |
| SLACK_OPERATOR_IDS | Comma-separated verified Slack operator IDs; blank denies commands and CRM actions |
| GROQ_API_KEY, GROQ_MODEL | Staging AI provider key/model |
| DATABASE_URI, DB_SSL_ENABLED | PostgreSQL connection; remote DB requires verified TLS; local loopback can explicitly disable TLS |
| DASHBOARD_TOKEN | Random secret at least 32 characters. Authenticate via Authorization: Bearer or HTTP Basic user admin and token password. Use HTTPS. Unset means dashboard unavailable |
| MEMBER_ANALYSIS_ENABLED, CHANNEL_NOTIFICATIONS_ENABLED | Enable only after approving workspace/data policy; false by default |
| RESEARCH_ENABLED, RESEARCH_ALLOWED_DOMAINS | Explicit company website allowlist; off by default |
| AUTO_ENABLED, AUTO_DM_ENABLED, SLACK_DM_OPT_IN_USER_IDS, AUTO_DM_TRIAL_URL | Optional automatic internal review alerts and separately consented member DMs; false/empty defaults |
| AUTO_DM_THRESHOLD, SALES_TAG_THRESHOLD | Integers 0–100, sales threshold must not exceed DM threshold |
| GOOGLE_CREDENTIALS, GOOGLE_SHEET_ID | Optional staging Google Sheets service-account credential and spreadsheet ID |
| DIGEST_ENABLED, FOLLOW_UP_ENABLED | Optional scheduled internal reports; false by default |
| COMPANY_NAME, COMPANY_PRODUCT, PORT, NODE_ENV | Application configuration |

`/health` is an HTTP liveness endpoint; a 200 is not proof of current provider tokens or database health. The public development analysis endpoint has been removed.

## Staging and rollout checklist
1. Create a dedicated test workspace/channel, isolated PostgreSQL database, optional test spreadsheet and staging Groq key. Do not copy production member data.
2. Verify Slack app scopes for socket mode, users.info, conversations.info, private channel messaging, and conversations.open if using opt-in DMs. Verify that the Slack bot belongs to the private channel. Run a redacted credential/readiness check; never log a token or connection string.
3. Back up the intended database, inspect schema and exercise migrations on a disposable DB first. Confirm timestamp timezone convention and pooled connection compatibility.
4. Keep events, research, auto-actions, digest, follow-ups disabled until testing demonstrates intended behavior. Confirm dashboard authentication and no external assets.
5. Test fake events, Slack rejection, provider timeouts, repeated deliveries, CRM claim states, ignored review, and backup/rollback. Reconcile uncertain delivery states manually rather than auto-retrying.
6. Review the branch and explicitly approve deployment only once staging succeeds; do not enable automatic DM without recorded consent.

## Remaining work
- Real PostgreSQL migration/concurrency integration tests and staging Slack/Groq/Sheets contract tests.
- Data retention and deletion policy, role/timezone migration, per-workspace tenancy if needed, and explicit operator reconciliation UI.
- Credential status and production host health must be verified separately. No deployment is implied by a passing offline test.

Developed by Vijay Kumar — [GitHub](https://github.com/Vijay07012006).
