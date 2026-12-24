# Tenant reader HTTPS transport

The tenant-only reader defaults to PostgreSQL TCP. An explicit `TENANT_DATABASE_TRANSPORT=neon_https` selects the pinned official Neon serverless driver over HTTPS. It is useful when network reachability to the database TCP endpoint fails. No automatic fallback, admin URI reuse, or existing application database change is permitted.

Set the dedicated `TENANT_DATABASE_URI` privately to the existing `slack_agent_tenant_reader` Neon connection with TLS enabled. The HTTPS variant accepts only a validated Neon endpoint hostname, the dedicated role and a nonempty password, and forbids HTTP redirects. The existing `DATABASE_URI` is unchanged. `TENANT_ACCESS_ENABLED` remains false until provisioning and deployment are verified.

The HTTP batch is a read-only transaction. The exact ordinary-login/privilege/RLS assertion is shared with the TCP path and independently gates both transaction-local context and the scoped membership SELECT. The returned role is accepted only if the assertion and context succeeded. No provider or arbitrary user query, credential, identifier, or private data is logged. The one bounded startup probe checks the role assertion and absence of unscoped tenant rows without issuing Slack messages or exposing record counts. A failed startup probe does not block the existing Slack agent and cannot authorize a caller.

Tests use a real disposable PostgreSQL database for the query batch and restriction tests, and the installed driver with a mocked fetch for HTTPS destination, read-only header and redirect rejection. Live acceptance still requires a configured reader, startup probe, and an owner-authorized Slack command. To deactivate, set `TENANT_ACCESS_ENABLED=false`; do not rotate unrelated credentials.
