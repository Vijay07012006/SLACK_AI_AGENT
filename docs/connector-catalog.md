# Connector capability catalog

The authenticated owner may load a fixed integration catalog in the console,
search by capability/name/category and filter by configuration state. Each entry
separates configuration, process-local state and scoped historical evidence.
There is no credential form, arbitrary connector URL, install action or
network call to a provider. A valid configuration is not proof of connectivity.

| Entry | Implemented surface |
| --- | --- |
| PostgreSQL | Scoped records and read-only database workflow step |
| Slack | Private operator commands and explicitly approved diagnostic message |
| Groq | Explicit constrained evidence ordering, synthetic diagnostic input |
| Google Sheets | Configured metadata verification; CRM writes paused |
| Resend email | Explicit diagnostic email; acceptance is not receipt |
| GitHub public | Fixed repository release evidence command |
| GitHub signed | Opt-in signed main CI event receiver |
| Render | Hosting only; no agent management connector |
| Slack workspace installation | Optional encrypted grant quarantine; no active workspace routing |

Configuration is derived from existing validated status projections and opt-in
flags. The last scoped recorded completed workflow database pass, and latest
signed CI conclusion in a bounded seven-day window, are inspected in a
read-only transaction with explicit scope. These are historical only. Unscoped
legacy provider diagnostic claims are deliberately not attributed to a workspace.
The catalog does not test provider receipts, check a live model, send Slack or
email, edit spreadsheets, deploy, or enable any integration. A missing record
is not a failure. Local client initialization or observed socket is not proof
of remote provider health. When historic evidence cannot be read, it is labeled
unavailable. No run ID, commit SHA, namespace, environment value, request body
or provider credential is returned. Existing configuration remains unchanged.

This is an owner-only fixed read surface: verified deployment scope, same-origin
read header, no query parameters, no caller-provided identities. No mutation
or new database tables. Public demo, viewer and bearer-only clients cannot load
the catalog. Related links point only to fixed existing console sections.
