# Tenant data lifecycle and migration rehearsal

## Intent and safety boundary

The single-owner operations pilot has a separate verified browser session and
isolated preference/workflow stores. The existing private dashboard and its
legacy channel-derived namespace remain independent. Migration is not a
permission to activate multi-workspace routing or external provider actions.
There is no production migration route, import button, scheduled copy,
credential export, or automatic destructive retention job.

The current release provides an offline, **review-only** planner and a
repeatable synthetic two-database logical backup/restore rehearsal. It is not a
full PostgreSQL infrastructure backup or a production disaster recovery claim.

## Data disposition

| Existing relation or group | Disposition and gate |
|---|---|
| Legacy display preferences | Candidate only from exact namespace obtained from fresh verified Slack workspace-owner/private-channel evidence. Preserve a conflicting tenant setting; never overwrite. |
| Legacy workflow templates | Candidate only if exact namespace, active, unique, bounded and fixed readiness definition. Import as a **new first revision** under the current authorized owner after explicit review; old historical creator/revisions cannot be reconstructed. Preserve legacy row and prior version evidence. Archived, foreign or conflicting definitions remain untouched. |
| Workflow runs and action executions/proposals | Keep legacy history isolated. Never recreate pending jobs, approvals, execution authority or lease claims. |
| Incident timeline, observation history, evaluations, QA and release evidence | Keep legacy history read-only. Design separately scoped schemas with composite references, provenance, retention and per-installation proof before migration. |
| Slack OAuth quarantine, dashboard/passkey sessions, challenge/budget rows | **Never copy**. Rebind through trusted identity/installation adapters and generate fresh scoped credentials; quarantine is not activation. |
| Member analyses, profile data, research and CRM/outreach records | **Excluded**. No member analysis/outreach migration or processing; see data governance. |
| Existing provider receipt and tenant browser tables | Preserve isolation and generations; do not transfer live tokens or replay evidence during migration. |

The planner requires fresh owner/private-channel facts (from the trusted SDK,
not a request payload), exact source namespace, complete bounded projection
with strict fields and current target inventory. The in-process proof expires in
60 seconds and is single-use. It returns review-required status, safe candidate
definitions, explicit conflict/unmapped/archive/capacity counts and an internal
digest of target and proposed content. It does not connect to any database or
execute an import. The dormant reviewed-template apply foundation below requires fresh proof,
explicit review, target fencing and an immutable receipt; a future production
route additionally needs trusted source revalidation. A plan digest identifies content; it is not a signature, proof of
approval, or authorization credential. No raw digest, IDs, private values or
actual inventory are written to public reports. Capacity failures do not select
an arbitrary subset.

## Rehearsal and restore

Run only on a disposable PostgreSQL server with a literal loopback address and
a dedicated database named `slack_agent_test_...`. CI runs:

```sh
node --test test/tenant-migration-plan.test.js
node --test test/tenant-lifecycle.integration.js
```

The integration test creates two new randomly named databases, applies the real
schema and creates explicit fictional source records. It takes a consistent
read-only snapshot of the two permitted source projections, rejects unmapped
and archived rows, then saves a minimal synthetic logical backup with mode 0600
and checks its digest. The test restores the reviewed proposal through the
ordinary-role preference/workflow stores in a separate database. It checks
fresh revision numbering, exact projected content, source counts unchanged,
no proposals/approval authority, cross-workspace denial and replay/conflict
handling; finally it removes only the databases and roles that the test itself
created. No production credentials or records are accepted.

## Production release checklist (apply not enabled)

1. Obtain read-only counts and reconcile selected legacy namespaces against an
   independently verified tenant identity. Do not export profiles, credentials,
   existing sessions, OAuth grants, or raw provider bodies.
2. Review exact candidate content privately with the owner. Keep conflicting
   or ambiguous rows quarantined in their original legacy tables; no
   deletion or mutation.
3. Establish an atomic version-fenced apply mechanism with fresh identity,
   scoped ordinary-role writes and an immutable receipt; test interrupted apply,
   concurrent updates, replay, suspension/revocation, RLS and rollback.
4. Verify the hosting plan's backup retention and availability before any real
   backup/restore. Restore to an isolated approved target, never over production;
   reconcile counts, constraints, access and revocations; do not resume workflow
   executions automatically.
5. Migrate only reviewed candidates and confirm independent source/target
   counts, no cross-tenant visibility and unchanged legacy state. Keep rollback
   and retention/deletion decisions separately authorized.

The rehearsal is not authorization for production import, an existing provider
scope change, expanded distribution, or paid hosting.

## Audited single-template apply foundation

The next additive release introduced `agent_tenant.migration_receipts` and an
internal, **dormant** workflow-only writer. A current verified workspace owner
may explicitly select one candidate from an original unexpired review plan,
confirm the exact plan digest, and present a new independently verified
owner/private-channel proof bound to the same workspace, principal and
namespace. Cloned plans/capabilities are not accepted. Plans expire after five
minutes; scope and apply capabilities expire after one minute and are one-use.
A mixed preference import is refused; preference preservation/restore remains
separate. No historical actor attribution is fabricated.

The writer consumes the in-memory review capability before connecting to its
separate ordinary role. It checks exact schema/table grants, non-elevated
session identity, forced RLS and fresh active owner state, and shares the
per-workspace template advisory lock. In a READ COMMITTED transaction under the shared lock it
compares the complete reviewed target template-ID inventory, checks capacity,
conflict, semantic duplicate of any current definition, and replay. It creates
only a first revision of the reviewed allowlisted definition, then records the
original legacy version and internal review digest with the new owner and
revision. Root, revision and receipt commit atomically or roll back together.
The receipt has a workspace-composite key and unique plan digest, an exact
first-revision reference, restrictive owner RLS, immutable update/delete
policies and no public grants. The new role is designed for SELECT/INSERT on
only those three workflow relations and SELECT on the identity relations;
existing roles receive nothing. It has no access to legacy tables, preferences,
proposals, approval, sessions, provider or member data.

This is an import of the **reviewed snapshot**, not an assertion that mutable
legacy data still has the same version after review. There is no live source
connection or privileged dual-scope reader. Before enabling any owner-facing
apply route, an independent trusted source adapter must verify exact current
app/team/channel/owner, re-read the minimum permitted source projection,
reconcile the source snapshot/version and produce a new reviewed plan when
anything changes. The receipt digest is internal binding evidence, not a
signature or remote authorization proof. The scoped application credential and
ability to set transaction-local context remain trusted.

The synthetic two-database lab now also exercises the dedicated migration
login, actual atomic receipt creation, copied first revision, revoked actor,
wrong scope, stale target, duplicate definition, replay, unexpected privilege
grants, concurrent append and forced rollback at receipt insertion. It verifies source records
remain intact. No real imports, production migration credentials, HTTP routes,
scope expansions or provider actions are enabled by this schema release.
