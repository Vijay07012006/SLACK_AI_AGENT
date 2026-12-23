# Workspace authorization boundary

The workspace access layer reserves a separate PostgreSQL schema for tenant-scoped integrations. An optional read-only Slack identity command and explicit owner bootstrap are implemented; sign-up, invitations, membership editing, Slack OAuth and tenant switching are not exposed. The live dashboard, passkey, operations records and Slack bot remain single-workspace. Existing tables are **not** migrated to tenants.

## Model

```mermaid
flowchart LR
  I[Verified Slack Socket Mode actor] --> A[Internal access resolver]
  A --> R[Dedicated read-only database login]
  R --> T[Transaction-local workspace and principal context]
  T --> W[Active workspace]
  T --> M[Active membership]
  W --> P[Role permission decision]
  M --> P
  P --> D[Read-only authorization snapshot]
```

| Capability | Owner | Admin | Operator | Viewer |
|---|:---:|:---:|:---:|:---:|
| Read workspace and runs | Yes | Yes | Yes | Yes |
| Request a workflow | Yes | Yes | Yes | No |
| Design workflows / manage integration configuration | Yes | Yes | No | No |
| Approve workflows | Yes | No | No | No |
| Manage membership | Yes | No | No | No |

These are policy decisions, not implemented business actions. No role grants direct provider execution, secret exposure, or cross-tenant operations. The resolver only returns a fresh authorization snapshot. Future mutations must reauthorize and enforce state transitions within their own authenticated transaction, including approval separation.

## Isolation and operating contract

- `agent_tenant.workspaces` and `agent_tenant.memberships` are empty on migration. Composite membership keys prevent duplicate membership within one workspace; suspended workspaces and revoked memberships deny access.
- The runtime must connect as a distinct login with SELECT on these two tables and schema USAGE only. It must not be table/schema/database owner, inherit another role, bypass RLS, hold administrative flags, have schema CREATE, write grants on either table or access legacy public relations. The resolver checks these conditions per transaction and rejects unsafe connections.
- Restrictive row-level security fences reads by the server-set workspace and principal UUIDs; the workspace policy also requires an active membership. Explicit query predicates provide defense in depth. Context is transaction-local; missing context exposes no rows. PostgreSQL RLS does not constrain superusers or BYPASSRLS roles. A SQL login permitted to choose its own context is **not** an independently authenticated identity boundary.
- The Slack adapter accepts only the trusted Bolt Socket Mode listener context and fresh bot authentication and private-channel metadata. It matches the workspace, actor and bot identity, rejects enterprise/shared channels and uses deterministic domain-separated UUIDv8 keys. These IDs are not secrets or anonymization. Never derive the principal from arbitrary request headers, query fields, or legacy shared dashboard credentials. The adapter is disabled by default.
- Migration runs under the current existing schema migration transaction and lock. It creates only the new schema and relations, revokes PUBLIC access, and does not create credentials, accounts, tenants, memberships, or provider grants. The legacy application's credential is not repurposed as the tenant runtime.
- Before enabling the read-only check, a trusted administrator must provision a least-privilege login and run the explicit verified owner bootstrap. The runtime never provisions memberships. No existing records or credentials are transformed.
- Do not activate multi-workspace installation until authentication, membership provisioning/revocation audit, all data paths, provider token isolation, and cross-tenant API tests are complete. Roll back the application version if necessary; retain the additive empty schema rather than dropping production data.

## Optional owner access check

No settings are required for the existing deployment. The optional command `/analyze access` responds privately with the verified role or a generic denial/unavailable result. It does not accept a user or workspace ID as an argument. Existing private-channel operator checks still apply, followed by fresh Slack bot and channel metadata and PostgreSQL authorization. A process-local 30-second cooldown and one in-flight check bound its provider calls.

For a controlled opt-in, complete these separate steps in a private administrative environment, after checking a backup and confirming the intended database and Slack workspace. Do not run the bootstrap from the ordinary web service.

1. Use an independently provisioned PostgreSQL login with no administrative flags or memberships. The database owner or migration administrator supplies only these grants. In a private interactive `psql` session, create a fresh reader (if the role already exists, inspect it instead of recreating it). Set its password using the secure interactive prompt, never a SQL literal in source or shell history:

   ```sql
   CREATE ROLE slack_agent_tenant_reader LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;
   \password slack_agent_tenant_reader
   GRANT USAGE ON SCHEMA agent_tenant TO slack_agent_tenant_reader;
   GRANT SELECT ON agent_tenant.workspaces, agent_tenant.memberships TO slack_agent_tenant_reader;
   ```

   Check that the login has no inherited roles, no legacy table access, no schema CREATE and no other grants. The runtime check fails closed if it is privileged. A managed database provider may have different user defaults; never use an automatically elevated login as the reader.
2. Supply the existing bot token and configured private channel/operator allowlist privately to a trusted admin shell, along with `TENANT_BOOTSTRAP_OWNER_SLACK_ID` (the explicitly selected Slack workspace owner), and `TENANT_PROVISION_DATABASE_URI` (a separate administrator connection with BYPASSRLS or superuser). Do not persist the admin connection in Render or the repository. Use HTTPS/TLS for remote PostgreSQL. Run:

   ```sh
   node scripts/provision-slack-tenant-owner.js --confirm-owner-bootstrap
   ```

   The script reads only Slack auth metadata, that specific user's workspace-owner status and the configured private channel's metadata and first 200 members. If necessary scopes or evidence are unavailable, it refuses; it never expands scopes. It inserts the workspace and one owner atomically, and is idempotent for that same active owner. It cannot add a second owner or revive a revoked or suspended workspace. Output is a fixed status; no IDs, tokens or provider error bodies.
3. In the private deployment secret manager, set `TENANT_DATABASE_URI` to the **reader** connection only and `TENANT_ACCESS_ENABLED=true`. Never put the privileged provisioning URI in the runtime. After verified deployment, invoke `/analyze access` in the existing authorized private channel. If it fails, set the flag back to false; existing operations are independent. No tenant enrollment, new scopes or public install are enabled by this command.

**Limit:** only the existing single-workspace Socket Mode installation is supported. Users not already in the configured operator allowlist cannot use the command. Owner membership bootstrap is not a general membership-management UI; admin/operator/viewer assignment remains a future, audited provisioning flow. Legacy data is inaccessible to the new reader. Multi-tenant public distribution requires per-installation OAuth, verified token routing and migration of all applicable data paths.

## Verification

Run `npm test` for the full role matrix and invalid-context checks. The existing `npm run test:postgres` suite creates a separate fictional login on a disposable PostgreSQL database and tests scoped access, cross-workspace denial, membership revocation, suspension, forbidden mutation, pool reuse, concurrent requests, permission drift, and permissive-policy interaction. It also checks fictional Slack owner bootstrap concurrency, identity collision denial, revocation and suspended workspace refusal; the offline suite exercises the actual command listener. Test membership fixtures are never created by production startup.

Reference: [Slack auth.test](https://docs.slack.dev/reference/methods/auth.test/), [Bolt authorization](https://docs.slack.dev/tools/bolt-js/concepts/authorization/), [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html), [Slack OAuth installation](https://docs.slack.dev/authentication/installing-with-oauth/).
