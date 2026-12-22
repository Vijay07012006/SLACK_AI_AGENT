# Release gate and reproducible staging test
## Local-only automated verification
- Node.js 24, `npm ci --ignore-scripts`, `npm test`, `npm audit --omit=dev`.
- Real PostgreSQL: use a disposable PostgreSQL 18 instance bound to loopback. Create an empty database called `slack_agent_test_local` (the suite refuses remote or non-test names).
- `SLACK_AGENT_TEST_DATABASE_URI=postgresql://testuser:LOCAL_TEST_PASSWORD@127.0.0.1:55447/slack_agent_test_local npm run test:postgres`
- This exercises concurrent legacy schema migrations, atomic claims, rollback lock release, duplicate analysis, persisted CRM outcome, and the actual LangChain + Slack payload code using stub providers. No live service data.
- Demo: `npm run demo`, visit http://127.0.0.1:3000/demo. All data fictional; no production integration. For an offline file, open [demo.html](demo.html).
- GitHub Actions runs both offline and PostgreSQL service tests on pull requests. The integration suite creates tables in an empty test-only database.

## Required before main merge (production main auto-deploys)
1. Create a separate Slack **app** (not the ChatGPT Slack connector), in an isolated staging workspace or dedicated staging channel. Use a staging Bot Token, App Token, Signing Secret, and validated private channel ID; minimal scopes. Never copy these credentials into Git, chat, logs or portfolio files.
2. Configure an isolated staging database and verified TLS, a staging Groq API key/model allowed by the account, and an optional dedicated Sheets spreadsheet/service account. Configure secrets in the staging platform directly.
3. Verify Slack auth and Socket Mode connection, private channel membership (not Slack Connect), one synthetic consenting test account and one controlled message only. No real-user scoring or bulk contacts.
4. Verify Groq model listing and one synthetic analysis through actual LangChain. Verify Sheets spreadsheet access and one RAW append against a disposable test sheet; replay must not duplicate. Real provider contracts must be confirmed independently of mock tests.
5. Keep AUTO_ENABLED, AUTO_DM_ENABLED, MEMBER_ANALYSIS_ENABLED, CHANNEL_NOTIFICATIONS_ENABLED, DIGEST_ENABLED and FOLLOW_UP_ENABLED false until consent and behavior are verified; enable each explicitly if required. Research is opt-in by exact domain.
6. Check dashboard authorization, /ready and log redaction. Verify staging rollback and database backup; ensure production migration is compatible with existing schema and timestamp convention. Resolve any uncertainty about existing database credential or model validity.
7. Confirm all local + remote CI and staging provider tests pass, target branch is current, no sensitive changes and rollback plan in place. Then merge if authorized. Render will auto-deploy main; monitor service health and verify actual behavior. Do not infer health from deployment status alone.

This checklist is intentionally conservative: a passing fake-provider suite is not proof that actual provider credentials or a production database are valid.
