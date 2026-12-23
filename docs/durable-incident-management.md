# Durable incident review ledger

The owner console records grouped incident evidence on explicit request. It is
not a health monitor or automated remediation engine. It uses only the verified
workspace's durable workflow execution failures/expired recoverable leases,
recorded signed GitHub CI failures, and offline evaluation mismatches from
the past seven days. No unscoped legacy diagnostics, identities, raw errors,
secrets, private content, or model queries enter this ledger.

| Group | Severity | Manual investigation |
| --- | --- | --- |
| Workflow failure | High | Inspect recorded step and redacted logs |
| Recoverable workflow lease | Medium | Inspect eligibility in the workflow ledger |
| Signed CI failure | High | Inspect exact recorded CI evidence and fix checks in a PR |
| Offline evaluation mismatch | Medium | Reproduce fixture failures and retain labels |

Choose **Record incident evidence** to group the current bounded records; duplicate
refreshes do not create duplicate incident or timeline events. The latest evidence
timestamp (and increased count at that timestamp) fences repeated observations.
Counts represent evidence in the seven-day window at last observation, not an
ever-increasing incident count. A missing/newly successful record does not
automatically resolve a previously recorded issue. Acknowledge, investigate,
then explicitly mark resolved; later newer evidence reopens the group. Manual
reopen is also supported. The version fence rejects stale clicks and concurrent
replays. No provider call, workflow execution, message or repair is performed.

The fixed four groups per workspace, 100 global incident slots and 100 events per
group bound storage. The timeline is append-only through application routes,
and changes and their timeline event are committed atomically. Only own resolved
groups older than 30 days (including last evidence) are pruned on explicit
refresh; open issues are retained, not hidden. Capacity exhaustion fails closed
without evicting outstanding evidence. A privileged database role may bypass
RLS; forced scoped policies and SQL predicates complement each other, not a
claim of isolation from the database administrator. Exact-origin authenticated
owner routes, strict inputs, no external API or free-text content. Public demo,
viewer and bearer-only users cannot reach these operations.

Migration adds two dedicated tables; rollback retains them. Verify fresh CI
and a qualified owner session before recording real evidence. The existing
read-only triage panel remains separate because unscoped old claims are not
attributed to a tenant.
