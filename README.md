# Slack AI Agent & Community CRM — Operations Studio

A Node.js/Express application using Slack Bolt, PostgreSQL, and Groq via LangChain to help community operators review product relevance and manage a CRM. Scores are suggestions for human review, not verified assessments of a person. No automatic participation or outreach is enabled by default.

## 60-second reviewer tour

1. Open [the self-contained synthetic dashboard preview](docs/demo.html) locally, or run `npm ci && npm run demo` and visit `http://localhost:3000/demo`. No provider credentials or database required.
2. Read the architecture diagram and inspect the [automated tests](test/).
3. Run `npm test` for synthetic application, HTTP and dashboard interaction tests. Run `npm run test:postgres` against a dedicated local test database using the [staging checklist](docs/staging-checklist.md).
4. Review security and operational controls before enabling any live automation.

All example names, scores and records in the demo are fictional. A real operations dashboard remains authenticated and its data is read-only.

The **Workflow scenario lab** runs eight deterministic, illustrative outcomes in the browser: new member analysis, duplicate replay, invalid scoring, confirmed CRM, duplicate CRM, uncertain provider timeout and blocked retries. Reset clears session-only state. These examples are distinct from the actual integration tests and do not call external providers. Build a public static preview with `npm run build:demo`; only the generated `public-demo/` directory contains public fixture data. Never publish a private database-backed dashboard.

```mermaid
flowchart LR
  S[Slack Socket Mode] --> G{Event opt-in / operator gate}
  G -->|authorized| Q[Bounded serial work queue]
  G -->|denied| X[No action]
  Q --> D{Recent analysis / DB lock}
  D -->|duplicate| X
  D -->|new| R[Optional allowlisted HTTPS research]
  R --> A[Groq via LangChain]
  A --> V{JSON schema valid?}
  V -->|no| M[Manual review; no external action]
  V -->|yes| P[(PostgreSQL analysis)]
  P --> H[Private dashboard and Slack operator review]
  H --> C{Authorized CRM action}
  C -->|claim acquired| W[Google Sheets RAW write]
  C -->|already claimed| X
  P --> E{Optional action / consent}
  E -->|opted in| K[Provider confirmation]
  K -->|confirmed| T[Persist success]
  K -->|uncertain| U[Manual reconciliation]
  F[Fixed fictional fixture] --> I[Standalone public demo]
```

## Architecture
- Slack Socket Mode receives join events and commands; an opt-in event gate and serial queue constrain processing.
- Manual `/analyze @U...` runs in a verified private, non-external-shared operations channel for allowlisted operators only.
- Optional company research accepts exact explicitly approved HTTPS domains, does not follow redirects, and rejects nonpublic IPv4 destinations. No identity matching by name.
- AI output undergoes strict schema validation; input excludes member names and email addresses from the model call. Invalid output fails closed.
- PostgreSQL saves analyses and provides per-member transaction-scoped advisory locking, duplicate prevention, and action claims.
- Operations Studio requires a secret token, renders HTML escaped server-side, contains no third-party assets or email addresses, and supports keyboard-accessible search, sort, score/status filters, chart selectors, and review/CRM indicators.
- Google Sheets CRM is a manual operator action using saved record IDs and RAW cell writes. An uncertain delivery stays pending/uncertain; reconcile manually.
- Autonomous internal sales alerts and member DMs are opt-in. A DM additionally requires a specific consented Slack user ID and HTTPS trial URL.
- Digest and follow-up reminders are opt-in at 09:00 Asia/Kolkata. Follow-ups distinguish claimed from confirmed notifications.

## Local installation and offline tests
Node.js 24 is the tested runtime. Use the committed lockfile.

```bash
npm ci
npm test
```

Offline tests use synthetic Slack users, stubbed provider calls, a fake DB and a localhost HTTP server. They do not require real tokens, real member data, or a running database. The default test suite does not execute `testdb.js`. The integration suite refuses non-local/non-test database URLs and requires an empty disposable database.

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
| DEMO_ENABLED | Opt-in public synthetic-only demo route in agent mode; standalone npm run demo needs no live credentials |
| COMPANY_NAME, COMPANY_PRODUCT, PORT, NODE_ENV | Application configuration |

`/health` is HTTP liveness. `/ready` checks startup/drain status and runs a bounded database probe. Authenticated `/status` exposes only aggregate queue counters, not secrets or personal records. Neither proves every external credential is valid. The public development analysis endpoint has been removed.

## Staging and rollout checklist
1. Create a dedicated test workspace/channel, isolated PostgreSQL database, optional test spreadsheet and staging Groq key. Do not copy production member data.
2. Verify Slack app scopes for socket mode, users.info, conversations.info, private channel messaging, and conversations.open if using opt-in DMs. Verify that the Slack bot belongs to the private channel. Run a redacted credential/readiness check; never log a token or connection string.
3. Back up the intended database, inspect schema and exercise migrations on a disposable DB first. Confirm timestamp timezone convention and pooled connection compatibility.
4. Keep events, research, auto-actions, digest, follow-ups disabled until testing demonstrates intended behavior. Confirm dashboard authentication and no external assets.
5. Test fake events, Slack rejection, provider timeouts, repeated deliveries, CRM claim states, ignored review, and backup/rollback. Reconcile uncertain delivery states manually rather than auto-retrying.
6. Review the branch and explicitly approve deployment only once staging succeeds; do not enable automatic DM without recorded consent.

## Remaining work
- Real provider staging Slack/Groq/Sheets contract tests (credentials and dedicated workspace/sheet required); actual local PostgreSQL regression is implemented.
- Data retention and deletion policy, role/timezone migration, per-workspace tenancy if needed, and explicit operator reconciliation UI.
- Credential status and production host health must be verified separately. No deployment is implied by a passing offline test.

Developed by Vijay Kumar — [GitHub](https://github.com/Vijay07012006).

## Live production operations rollout

Set `PRODUCTION_READ_ONLY=true` for an initial rollout against an existing database: startup probes the existing member table but does not migrate it; member events, CRM actions and automatic/scheduled writes are disabled. The private dashboard reads the actual database, including legacy schemas; it refreshes every 30 seconds while visible, retains the current filters, and labels refresh failures. A protected, explicitly triggered integration check verifies a database read, a real Groq request using fictional input, Sheets metadata read (when configured), and posts a single labeled message to the verified private Slack operations channel. Checks have a five-minute process cooldown; no member or CRM row is created. Optional email requires the service's Resend credentials and verified sender (`RESEND_API_KEY`, `ALERT_EMAIL_FROM`, `ALERT_EMAIL_TO`); an email acceptance is not proof of mailbox delivery. The test button never accepts arbitrary messages or recipients. Do not switch off read-only mode before verifying the production database backup and reviewing the write gates and consent policy.

During read-only rollout Slack channel verification failure does not prevent real database reporting. `PRODUCTION_CHECK_USER_ID` can identify the consented owner (must also appear in `SLACK_OPERATOR_IDS`) for a labeled test DM; production member notifications still require a verified private operations channel.

Groq defaults to `openai/gpt-oss-120b`, replacing the discontinued free-tier Llama 3.3 model. Provider JSON-object mode is enabled and completion tokens are capped. The owner test notification uses Slack's documented user-ID App Home destination, not a public channel.
