# Signed GitHub release evidence

The opt-in webhook receives completion events from the public `Vijay07012006/SLACK_AI_AGENT` repository's **Engineering verification** workflow on main-branch pushes. It records a bounded, status-only ledger and shows the latest ten verified CI results in the protected owner dashboard. It does not trigger deployment, execute code, contact Slack/email, read PR contents, or interpret arbitrary payload text. The existing on-demand `/analyze release` command remains independent.

```mermaid
flowchart LR
  G[GitHub workflow completion] --> H[Raw-body HMAC SHA-256]
  H --> A[Fixed repo / workflow / main checks]
  A --> D[Delivery and run-attempt deduplication]
  D --> L[(Bounded PostgreSQL evidence)]
  L --> O[Private owner dashboard]
```

## Security and retention

- Disabled by default. The HTTP endpoint returns 404 until the opt-in flag, unique secret, running service and boot-verified configured private Slack workspace are available. The secret must be canonical base64url and must not reuse an existing credential.
- Raw JSON only, up to 256 KiB, no compressed bodies, duplicate security headers or query parameters. Authenticate exact raw bytes before parsing with constant-time HMAC comparison. GitHub event and delivery headers are not themselves signed; a signed run ID/attempt pair is a separate durable replay fence.
- Fixed numeric repository ID, public repository name, exact workflow ID/name, main branch, push event, completed status, bounded conclusion, run/attempt, commit SHA and timestamp are validated. Forks, PRs and unrelated or incomplete runs never enter the ledger. A signed ping is acknowledged without persistence. Old completions (over 24 hours) or timestamps more than five minutes in the future are rejected.
- Unique delivery ID and run/attempt across the ledger, atomic insert under a global transaction lock, 500 fixed slots globally. No still-valid replay fence is evicted to make room. Only dedicated evidence older than seven days is pruned on an authenticated, valid completion; a full ledger refuses new events rather than silently dropping history. Retention is logical on reads, not a scheduled deletion. A conflicting completion never overwrites an existing result.
- The new table has forced, restrictive namespace RLS; insert and owner read paths use transaction-local trusted workspace context and explicit scoped lookup. The existing legacy app may have BYPASSRLS; this is the single-workspace deployment boundary, not certification of a live multi-tenant runtime. The dedicated tenant reader has no access to this legacy table. No raw payload, secret, sender, commit text, PR content, user identity or provider error body is stored.
- Owner session only: the dashboard displays sanitized commit prefix, CI status, run attempt and timestamp. No viewer/anonymous/public demo display. CI completion is not proof of deployment health. No automatic sends, arbitrary actions, retries or new provider permissions are introduced.

## Activate privately (optional)

No configuration is required for the existing service. After deployment and an inspected backup, create a fresh webhook secret with a trusted password manager or local cryptographic generator (32 random bytes encoded as base64url; do not paste the secret into chat, source, logs or screenshots). Save it directly in both secret fields:

1. In [Render service environment](https://dashboard.render.com/web/srv-d931o3laeets73au6580/env), define `GITHUB_WEBHOOK_SECRET` and `GITHUB_WEBHOOK_ENABLED=true` privately. Do not reuse the dashboard token or Slack secret. Deploy and verify readiness.
2. In the repository's [webhook settings](https://github.com/Vijay07012006/SLACK_AI_AGENT/settings/hooks), choose Add webhook. Set Payload URL to `https://slack-ai-agent-11gb.onrender.com/webhooks/github-release`, Content type to `application/json`, Secret to the same private value, SSL verification enabled, and choose only **Workflow runs**. Enable the hook. The signed ping should return 204.
3. Wait for a genuine next main-push completion (no test-only push required), or redeliver an eligible signed delivery from GitHub's authenticated Recent Deliveries view. A new record returns 202; a previously recorded completion returns 200. Refresh the private dashboard to see it. A 503 may mean the service is cold, the ledger is full or unavailable; inspect service status and GitHub delivery details before manual redelivery. Do not repeatedly retry uncertain delivery.
4. To suspend ingestion, set `GITHUB_WEBHOOK_ENABLED=false` and disable the hook. Rotate a compromised secret privately in both places before re-enabling. No code or credential needs to be changed in GitHub source.

No actual secret, repository webhook configuration or live event is created as part of the code release. Activation requires the owner's verified private setup.

## Verification

Offline tests cover raw HMAC, wrong signature, event/repo/workflow/age validation, exact HTTP handler, body limits, duplicate headers, and protected owner rendering. The isolated PostgreSQL suite verifies concurrent duplicate deliveries, distinct delivery IDs replaying one attempt, conflicting records, cross-namespace denial, RLS with an ordinary role, full capacity and expired-only pruning. All provider payloads are fictional. See [GitHub signature validation](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries) and [webhook best practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks).
