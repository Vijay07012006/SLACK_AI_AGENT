# Visual workflow designer

Compose a real read-only workflow in the authenticated owner dashboard. The editor shows ordered nodes connected as a sequence, with explicit add/remove/reorder controls, keyboard-operable buttons and pointer drag for optional nodes. PostgreSQL connectivity is mandatory and first; CI evidence and recorded integration history are optional. No arbitrary nodes, scripts, SQL, URLs, model prompts, tools or credentials can be supplied.

## Reuse a design

1. Adjust the visual sequence. Select **Save as new** to persist the approved step order as a reusable design. Labels are derived from the fixed catalog; there is no free-text field that could inadvertently capture a credential.
2. Choose a saved design and explicitly load it. Edit the draft and select **Update loaded design** to save a new version. A stale version is rejected rather than silently overwriting another session's update.
3. Select **Archive loaded design**, then confirm. This soft-archives the reusable definition; it never deletes or alters prior workflow runs.
4. Set an optional due time and **Propose workflow**. The exact current step order is copied into a new immutable run, independent of later design edits or archive. Review it, approve, separately confirm, and execute or resume when due. The [durable workflow engine](durable-workflows.md) provides claim fencing, bounded attempts, read-only evaluation and recovery.

The existing deployment supports up to ten active designs per verified workspace and 100 fixed slots globally. Archived definitions older than 30 days may be pruned on a new save; active definitions are not evicted. A template is not a schedule and cannot execute automatically.

## Trust boundary

```mermaid
flowchart LR
  G[Visual allowlisted graph] --> T[Owner save / version check]
  T --> S[(Scoped reusable designs)]
  G --> P[Immutable run proposal]
  P --> A[Approve and confirm]
  A --> E[Fenced read-only engine]
  E --> R[Recorded step results]
```

All mutations use the same strict owner-session, exact HTTPS origin, explicit header, bounded JSON and verified workspace gates as the workflow engine. The new table has forced restrictive RLS and explicit scoped reads/updates. The UI uses text nodes for all dynamic values. The legacy app remains single-workspace; multi-tenant public onboarding is not enabled.

A separately labeled **fictional workflow designer** in the public demo shares only the pure editor. It has no template API, private owner controls, storage, network calls or real executions. Its preview generates deterministic fictional results locally, and the hosted CSP forbids connections. This is a portfolio illustration, not live data.

Verification covers definition validation, actual HTTP access gates, optimistic concurrent saves, archive isolation, selected-order execution with real disposable PostgreSQL state, and independent fictional UI checks at desktop and mobile widths.
