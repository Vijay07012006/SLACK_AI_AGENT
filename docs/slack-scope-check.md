# Slack history permission diagnostic

On startup, after the Slack socket is connected and the dashboard is ready, the bot runs one asynchronous read-only scope check per running instance. The check is limited to five seconds and does not delay readiness.

The authenticated request is sent only to the official [Slack auth.test endpoint](https://docs.slack.dev/reference/methods/auth.test/), with redirects disabled. The configured bot token stays in the runtime Authorization header. Successful auth and a valid [x-oauth-scopes response header](https://docs.slack.dev/authentication/installing-with-oauth/#appending-scopes) are required before classifying the result:

- `Slack bot groups:history scope: present`: the token's reported permissions include the exact scope.
- `Slack bot groups:history scope: missing`: valid scope metadata does not contain the exact scope.
- `Slack bot groups:history scope: unknown`: the metadata could not be established (for example, invalid auth, missing/malformed header, or timeout).

The diagnostic does not expose a token, user/workspace identity, scope list or raw provider error. It does not read messages, change permissions, enable a feature, or send notifications. A present scope is necessary but not sufficient for access to private-channel history: workspace policies and membership still apply. A scope update requires explicit operator approval and separate verification.
