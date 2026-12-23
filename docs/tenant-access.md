# Workspace authorization boundary

The multi-workspace access layer reserves a separate PostgreSQL schema for future tenant-scoped integrations. It does not expose a sign-up, invitation, membership-editing, Slack OAuth or tenant-switch endpoint. The live dashboard, passkey, operations records and Slack bot remain single-workspace. Existing tables are **not** migrated to tenants.

## Model

```mermaid
flowchart LR
  I[Future verified identity adapter] --> A[Internal access resolver]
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
- The trusted identity adapter must authenticate an installation/user, resolve its principal UUID, then call the internal resolver. Never derive the principal from arbitrary request headers, query fields, or the legacy shared dashboard credentials. No adapter is enabled by this release.
- Migration runs under the current existing schema migration transaction and lock. It creates only the new schema and relations, revokes PUBLIC access, and does not create credentials, accounts, tenants, memberships, or provider grants. The legacy application's credential is not repurposed as the tenant runtime.
- Before onboarding, a separate trusted administrator must provision one least-privilege login and maintain a verified identity-to-membership registry. Grant only USAGE and SELECT on these two tables; do not use the database owner's connection in the new runtime. Keep any connection string exclusively in the deployment secret manager. Provisioning and membership mutations are intentionally not exposed by the runtime.
- Do not activate multi-workspace installation until authentication, membership provisioning/revocation audit, all data paths, provider token isolation, and cross-tenant API tests are complete. Roll back the application version if necessary; retain the additive empty schema rather than dropping production data.

## Verification

Run `npm test` for the full role matrix and invalid-context checks. The existing `npm run test:postgres` suite creates a separate fictional login on a disposable PostgreSQL database and tests scoped access, cross-workspace denial, membership revocation, suspension, forbidden mutation, pool reuse, concurrent requests, permission drift, and permissive-policy interaction. Test membership fixtures are never created by production startup.

Reference: [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html), [Slack OAuth installation](https://docs.slack.dev/authentication/installing-with-oauth/).
