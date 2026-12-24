# Tenant Operations Studio

The authenticated workspace console at `/tenant/data` is the single-owner
tenant pilot's interactive view. It is separate from the original dashboard and
uses the distinct verified tenant session. The user opens it from
**Dashboard → Pair workspace / Open paired session → Open tenant operations
console**. No user-defined workspace identifier is accepted.

## User workflow

- **Preferences:** change the 15/60-minute observation window and comfortable or
  compact display density. Current versions are checked at the server. The
  density changes the Studio layout; the observation interval is a scoped
  preference, not an activated scheduler. On conflict the view reloads the
  current version, and leaves the next save to the owner.
- **Workflow registry:** choose a new template or a saved template. Database
  readiness is mandatory; release evidence and recorded diagnostics are
  optional, unique and ordered using keyboard-accessible controls. Saving a new
  template creates revision 1. Saving a changed existing template appends a new
  immutable revision, preserving the previous revision.
- **Proposal:** select an unchanged saved revision, then explicitly propose
  it for human review. The registry shows the original steps and revision for
  each proposal, including earlier immutable snapshots. No approval, execution,
  scheduling, external action or provider routing is enabled here.
- **Provider quarantine:** show safe provider names/states and a count of
  signed evidence only. No private account/resource IDs, credentials or
  integration mutation controls are displayed.

All actions wait for confirmed JSON responses. Uncertain writes are not
automatically retried. A conflict refreshes the affected view and prompts
review. The UI disables unavailable controls, handles session expiry, uses
bounded scope data, and offers read-only JSON links for diagnostics. Refreshes
are read-only.

## Security and scope

The HTML is a fixed server-rendered shell with bounded display counts.
Its same-origin script and local font/style are permitted by a narrowly scoped
CSP; there are no inline scripts, HTML injection APIs, external dependencies,
browser-stored credentials or native form posts. JSON endpoints preserve the
existing stricter CSP. Every API request resolves the tenant cookie and current
owner role; each business store independently rechecks scope and privilege.
POST requires exact Origin, JSON, strict expected fields and size limits.
Preferences carry expected version, revisions carry expected revision, and
proposals identify an exact saved revision. Provider evidence remains read-only.
The interface is not a public multi-tenant product or a permission to run jobs.

## Verification

The offline tests verify the shell, guards, CSP and no unsafe DOM APIs. The
optional `scripts/verify-tenant-browser.mjs` runs actual Chromium against an
isolated TLS Express instance, disposable PostgreSQL schema and four ordinary
roles with synthetic Slack identity proof. It exercises pairing, saved
preferences (including compact density), a concurrent update conflict,
template creation and ordered step edit, immutable revision append, exact
revision proposals, data reads, responsive widths (390, 768, 1440), and logout.
It checks stored values and old proposal snapshots via the scoped stores,
not merely the UI. Screenshots contain fictional test data only. Production
activation requires actual owner pairing; tests do not impersonate that owner.
