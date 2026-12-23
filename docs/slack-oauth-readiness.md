# Isolated Slack installation readiness

**Off by default.** This is an opt-in installation quarantine, not active
multi-workspace routing or public Slack Marketplace distribution. The existing
Socket Mode app, operator allowlist, owner passkeys and legacy records are
unchanged. No new workspace gains dashboard access, commands, workflow execution,
member access or automatic actions. The encrypted grant is never consumed by
the existing bot or tenant-access reader.

## Setup (separate app, explicit approval)

1. In a separately created private Slack app, configure only the bot scope
   `team:read` (workspace metadata). No user, message/history, admin or other
   scopes; no token rotation, Enterprise installation, public distribution or
   automatic app installation. Do not modify the existing Socket Mode app.
2. Register the **exact** existing HTTPS dashboard origin plus
   `/slack/oauth/callback` as the OAuth redirect. Use the separate app ID,
   client ID and confidential client secret, and allow only the exact approved
   workspace ID. In Render's private environment (never commit, paste into
   chat or screenshots), set `SLACK_OAUTH_APP_ID`, `SLACK_OAUTH_CLIENT_ID`,
   `SLACK_OAUTH_CLIENT_SECRET`, `SLACK_OAUTH_ALLOWED_TEAM_ID`, and
   `SLACK_OAUTH_ENCRYPTION_KEY` (independent cryptographically generated
   32-byte base64url key). Keep a secure independent backup of the key.
3. Set `SLACK_OAUTH_INSTALL_ENABLED=true` only after separately reviewing these
   settings and deploying. If missing/invalid, the routes fail closed. Never
   reuse current bot token, signing secret, dashboard token, or an existing app.
4. In the existing owner console, check status, choose Begin Slack approval,
   verify the separate app and intended workspace in Slack, then consent only
   if exactly the stated scope is shown. A clean return page links back to the
   existing console; manually check status and finalize the staged grant in
   the same original owner browser session. This is a real exchange and may
   install the separate app. Do not proceed with an unexpected team or scope.
5. Quarantined means an encrypted validated grant was stored, **not** active
   workspace service. Stop here pending a separately reviewed tenant-specific
   routing/authorization rollout, revocation and rotation strategy.

References: [Slack OAuth v2 installation](https://docs.slack.dev/authentication/installing-with-oauth/),
[OAuth v2 access method](https://docs.slack.dev/reference/methods/oauth.v2.access/),
[Slack PKCE guidance](https://docs.slack.dev/authentication/using-pkce/).
This confidential server flow uses the exact Slack v2 endpoint and Basic
client authentication; it does not enable PKCE's separate public-client setting
or claim PKCE support in this app.

## Threat model

Seven-minute state, random 256-bit state and browser cookie stored as hashes;
the Lax HttpOnly Secure host-only callback cookie permits a top-level Slack
return without relaxing the existing Strict dashboard cookie. Callback accepts
only exact code/state keys and stages encrypted code under the bound verified
scope, configuration generation and still-valid owner session. A fixed 12-callback/minute process budget bounds callback database work. Redirects strip
the query. The application never logs raw query/code/token, returns them in
status, or prints provider error bodies; review hosting/access-log redaction
before enabling (OAuth itself transfers the code in the callback URL). An
explicit same-origin authenticated owner POST proves the same cookie/session,
claims the code atomically and clears it before a single bounded exchange.
Lost/uncertain exchange is never retried automatically. Strict response
validation rejects other team/app, enterprise, extra scope, user or rotating
tokens; Slack's team hint alone is not evidence of the installed team.

Encrypted temporary code and quarantined bot token use AES-256-GCM with random
96-bit IV, authenticated purpose/namespace/configuration/reference binding.
No plaintext token is saved, exposed or usable by existing runtime. Two
additive, isolated FORCE RLS tables have explicit namespace filters and fixed
100-slot bounds, one attempt/quarantine per namespace. This is defense in depth,
not protection from a privileged database role plus encryption key. Expired
pre-exchange attempts are pruned on next authorized begin. Claimed/uncertain
attempts are preserved to prevent replay after crashes; if grant/response is
uncertain or validation rejects, inspect and revoke/uninstall the separate
Slack app manually before any administrator-reviewed reset. Turning the feature
off blocks all endpoints but does not revoke a remote grant. Key/app or owner credential rotation
changes the config fingerprint and fails closed rather than overwriting a
quarantined token. No automatic reset, token refresh, or remote revocation.

The callback never exchanges a code by itself, and no user-input URL, raw
scope or team can be supplied. Test with fictional grants and actual disposable
PostgreSQL only. Production is deliberately disabled; do not claim live
install or router verification.
