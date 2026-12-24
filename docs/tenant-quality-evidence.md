# Tenant quality and operational evidence

Run `npm run evaluate:tenant` from a clean installation. The command emits a
versioned synthetic case report with a SHA-256 dataset fingerprint, individual
case outcomes, category totals, and a nonzero exit status if any case fails.
The evaluation calls production validators and dispatch/readiness decision
functions, not a second implementation. All labels are fixed fictional
expectations; never edit them to hide failures.

| Category | Cases | What is checked |
| --- | ---: | --- |
| Workflow definition | 10 | Allowed readiness steps; duplicate, injected and arbitrary tool denial |
| Authorization | 10 | Exact role and permission checks; no implied execution rights |
| Execution intent | 8 | Explicit confirmation, exact shape, revision and date |
| Dispatch | 9 | Bounded attempts, due state, terminal state and uncertainty |
| Readiness | 6 | Verified database probe; absent provider evidence fails closed |
| Identity | 7 | Private-channel owner proof, workspace mismatch, guest and replay refusal |
| Grant | 10 | Exact minimal bot grant, app/team/owner/bot matching, scope and token rejection |

These 60 offline contracts do not measure generative model accuracy,
hallucination rate, production uptime, monetary spend or external provider
availability. The actual ordinary-role PostgreSQL integration suites separately
verify concurrent claims, atomic workspace daily quota, active generation
fencing, distinct approvals, and cross-tenant access. No paid inference,
credentials, real member records, or network calls are part of this suite.

The private Operations Studio presents only the fixed aggregate suite results
and current scoped proposal inventory from its existing authenticated workflow
read. Proposal state counts are a bounded inventory, not execution outcomes.
The dormant dispatch policy permits 30 claims per workspace per UTC day and
two attempts per step. Actual budget consumption, model quality and spend are
unavailable in this view; claims are neither tokens nor currency. No new
route, table, runtime grant, provider activation or telemetry export is enabled.
