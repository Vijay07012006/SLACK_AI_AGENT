# Tenant isolation migration

The production deployment is one verified Slack workspace. The separate read-only identity check is **not** a SaaS login or a data-routing layer. Never treat a shared dashboard credential or a channel hash as a tenant principal. This migration is additive, staged and reversible; the legacy deployment remains functional until a separate verified cutover.

## Boundary inventory

| Surface | Current trust / storage | Required migration before multi-workspace activation |
| --- | --- | --- |
| Static dashboard assets, fictional demo, health/readiness | Public static or service-level status | Keep separate from tenant data; no workspace identifiers or records |
| Login/logout, passkeys, sessions | Shared owner/viewer credentials; dashboard session, identity/challenge/budget tables | Verified principal-bound sessions, workspace selection from membership only, per-principal rate budget and revocation |
| Dashboard/status, diagnostics, operation proposals/execution | Legacy aggregate and global `member_analyses`, `operations_qa_runs`, `operations_action_proposals`, `operations_action_executions` | Preserve/quarantine historical data; explicitly assign verified ownership; use composite workspace keys, role-aware reads and execution transitions |
| Durable jobs | Global `durable_jobs`; worker/lease fencing | Workspace FK, composite idempotency and lease keys, quotas, provider routing |
| Workspace preferences | Verified private-channel hash, `workspace_preferences` explicit predicate and RLS | Verified workspace UUID and membership-bound transaction; no caller namespace |
| Workflow design/runs | Channel-derived namespace; `workspace_workflow_templates`, `workspace_workflow_runs` | Tenant-owned definitions and immutable run versions; composite keys, per-tenant capacities, fresh authorization per transition |
| Incident and observation panels, knowledge/evaluation/connector reads | Namespace-scoped `workspace_incidents`, `workspace_incident_timeline`, `workspace_observation_history`, `workspace_evaluations`; legacy diagnostics mixed in | Scope all evidence sources, parent/child composite keys, cross-tenant denial on search, aggregates, caches and history |
| GitHub webhook | Fixed repository/signature, `github_release_events` | Bind verified installation/repository ID to one tenant before event consumption; per-installation replay key, per-tenant quota |
| Slack OAuth | Fixed team configuration, encrypted `workspace_oauth_attempts` and `workspace_oauth_quarantine` | Verified installation lifecycle and separate token routing; never auto-promote quarantine |
| Slack commands and historical actions | Existing Socket Mode bot/private-channel operator allowlist; isolated `agent_tenant.workspaces`, `agent_tenant.memberships` for access check | Verified installation, workspace/principal and role at every handler; disable legacy member processing until consent |
| Provider integrations | Fixed environment configuration, status-only synthetic QA | Separate scoped credentials, capability registry, consent and explicit approval; no shared external writes |

Legacy namespace tables frequently use **global** slots or unique keys. This bounds one deployment but creates shared capacity and potential identifier collisions across tenants. Do not reuse these tables as a multi-tenant data model. Ordinary PostgreSQL roles with RLS must be tested directly; a table owner or BYPASSRLS login is not sufficient proof.

## First release: reject explicit tenant selection in legacy HTTP

The outer middleware blocks tenant, workspace, principal, team and organization selectors in request headers or query keys, including common encoded and nested forms, before session lookup, database work or external calls. Existing fixed routes and Slack OAuth's code/state callback remain compatible. The response is fixed and non-cacheable, with no identifier echo. This is defense in depth, not authentication and not evidence that every future alias is blocked. Existing endpoint-specific body schemas, auth, origin, signatures and scope guards are still required. No user-controlled value is used to route tenant data.

The optional `TENANT_ROUTING_MODE` accepts only `single_workspace` (default). Unknown modes refuse startup instead of silently advertising tenant routing. This is independent of the verified `TENANT_ACCESS_ENABLED` read-only command.

## Next implementation gates

1. Inventory migration ownership and all read/write paths; introduce new tenant-keyed data tables separately from legacy public tables. Use workspace UUID foreign keys; composite child references and idempotency keys; restrictive RLS with explicit predicate and no runtime owner or bypass grants.
2. Define a dedicated authenticated session/installation identity adapter. Use an ordinary dedicated database login. Reauthorize each read/write within its transaction, including membership state/role and request/propose/approve/execute separation. Dynamic caller identifiers must never be trusted. Test same identifiers in two tenants, concurrent use, revoked memberships, suspended workspaces, no context, credential drift, and cross-tenant denial.
3. Prove backfill mapping from independently verified installation/ownership; quarantine ambiguous legacy rows rather than inventing a tenant. Backfill in an isolated copy with counts, constraints and restore drill; no live deletion or production credentials in tests.
4. Migrate routes in groups (preferences, templates/runs, evidence/diagnostics, auth/session, webhooks, workers), validate all route coverage. Introduce per-installation OAuth and secret keys with revocation and no fallback to the legacy token.
5. Only after the entire read/write and routing proof, pilot a consenting second workspace with a real isolated installation. Preserve a rollback path and keep member analysis/outreach disabled without explicit consent.

Current rollback: revert the application change; no database schema, data, credentials, privileges, provider scopes or activation flags are changed by this first release. Test positive current requests and adversarial selector requests before rollout.

## Tenant-owned preference foundation

The next additive schema introduces `agent_tenant.workspace_preferences`, keyed by the verified workspace UUID and referencing `agent_tenant.workspaces`. Unlike legacy hashed-channel preferences, it uses the same membership/principal context as the tenant access resolver and has no globally shared slots. A member with an active workspace and membership can read the two display preferences; only an active owner may insert/update. No deletion is allowed. Optimistic revision checks prevent lost updates; concurrent creates/updates produce a single winner and explicit conflicts. Separate restrictive RLS predicates enforce workspace and active membership on every operation, including direct ordinary-role SQL; owner-only insert/update predicates supplement the application check.

This is a **dark foundation**: no HTTP or Slack route, no production data copied, no new production credential or role provisioned, and no grant to the existing tenant reader. Legacy dashboard preferences remain unchanged. Before wiring any public route, provision a separate least-privilege preference login, verify its grants, establish a trusted principal-bound session/installation adapter and rehearse the migration on an isolated database. The new service refuses elevated or inherited roles, legacy table access (including column grants), missing or excess table permissions, and database/schema creation privileges; never substitute the legacy database pool. The database role is an application credential, not itself proof of the Slack actor, so caller context must come from a verified adapter. No production migration of existing rows is authorized by this foundation.

The disposable PostgreSQL suite exercises two active workspaces, four roles, a stranger, missing transaction context, cross-tenant SQL mutation, revoked membership, suspension, version concurrency, and privilege drift. It provisions a separate ordinary login only in the disposable test database.

## Principal-bound browser session foundation

A separate, dormant session store requires an in-process one-use identity capability created from a verified Slack SDK command and fresh installation/channel evidence. A plain object, shared dashboard password, namespace or arbitrary request ID cannot start a challenge. The issuing code must use the trusted SDK adapter only; the capability is not itself a remote identity provider.

In the planned browser pairing flow a 256-bit browser nonce binds a separate 256-bit, five-minute Slack challenge. Both are required for exchange; only domain-separated SHA-256 digests are stored. A transaction serializes by the verified workspace/principal, consumes the challenge once and creates one 12-hour session. A newer challenge replaces the older challenge; a newer session replaces the older session. The composite membership key bounds storage to one row of each kind per subject. Session lookup uses the exact digest and rechecks active membership, workspace and current role; no caller-selected tenant is accepted. Explicit logout revokes the credential. Workspace suspension, membership revocation and role changes rotate database-managed authorization generations; reactivation cannot resurrect an older challenge or session. Membership removal is restricted while credential rows exist; use revocation and design a separate audited teardown before customer deletion.

The isolated ordinary-role store verifies its grants on every transaction, including no access to existing legacy or preference data, no role or schema ownership, no inherited roles, no bypass, and no membership write rights. Forced restrictive RLS separates capability-hash lookup (read only) from active subject-scoped writes. Hash and scope context are set transaction-locally and cleared before use. The application credential and its ability to select context remain trusted; RLS is defense in depth, not a remote identity proof. Any consuming business action must reauthorize the resolved principal in its own data transaction rather than caching a session role.

Production deployment only adds two empty tables, additive authorization generation columns on the two tenant identity relations, and invoker triggers for future changes. It provisions no new runtime role or grant, changes no existing login session, and does not activate a dashboard or Slack pairing route. The old reader still reads only identity tables. Before any pairing route is exposed, implement authenticated browser initiation, exact Origin/CSRF, secure cookie issuance, private delivery, durable request budgets, generic failure handling and an independent end-to-end login/logout and replay test; never place codes, nonces, session values or digests into public URLs or logs. The existing owner/passkey session remains separate.
