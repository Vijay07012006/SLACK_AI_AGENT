# Curated project documentation help

`/analyze docs <question>` is a deliberately small **deterministic, read-only**
knowledge module for this single-workspace project. Unlike `/analyze ask`,
which reads a bounded page of authorized private operational notes, the docs
command only selects reviewed summaries of the project's already-public
documentation. It is not generative AI, RAG, current production status, or a
general command executor.

## Examples

Use one short English project question in the verified private operations
channel:

| Example | Source |
| --- | --- |
| `/analyze docs help` | Fixed list of supported topics |
| `/analyze docs dashboard roles` | Dashboard authorization boundary |
| `/analyze docs member consent` | Unconditional real-member denial |
| `/analyze docs synthetic worker lab` | Disposable local worker |
| `/analyze docs queue lease recovery` | Atomic claims, fences and uncertainty |
| `/analyze docs integration-check budget` | Diagnostic limit, not account-wide usage |
| `/analyze docs email delivery receipt` | API acceptance versus receipt |
| `/analyze docs database backup` | Release safety |
| `/analyze docs Render sleep` | Warm on demand |
| `/analyze docs container CI` | Reproducible checks |
| `/analyze docs public demo` | Portfolio fixture versus live verification |
| `/analyze docs project architecture` | Implemented engineering foundation |

Unsafe, ambiguous, unrelated or mixed-topic requests produce a fixed refusal
or abstention. The command never reflects the raw question in a response.
Questions must be plain text of at most 160 characters and 24 words. Every
meaningful word must match the finite, manually reviewed vocabulary of exactly
one topic. This intentionally favors abstention over relevance or conversational
flexibility. An input filter is not a complete detector of personal data or
malicious intent; do not enter either.

## Source and execution boundaries

Each answer is a static curated summary reviewed against the pinned sources, not a live quotation or a
synthesized assertion. Source links pin their line ranges to the verified PR #10
merged main commit
[`cb96e7f3d5f118d87987068f9a7e8908d1bbe75a`](https://github.com/Vijay07012006/SLACK_AI_AGENT/tree/cb96e7f3d5f118d87987068f9a7e8908d1bbe75a).
The answer and link are derived only from a fixed internal topic ID; user input
cannot create a URL or modify content. Review citations and wording together
when intentionally updating the corpus. Older answers describe the pinned
documentation snapshot, not current deployment status.

- Existing `OPERATIONS_QA_ENABLED=true`, existing operator allowlist and ready
  service are required; disabled by default in source configuration.
- The permitted channel is the exact configured, verified private,
  non-shared, non-external, non-archived, non-DM `#agent-operations`. Every
  supported answer or help request rechecks channel metadata before disclosure.
- Replies are ephemeral and link/media unfurls are disabled. The command has a
  separate process-local one-minute cooldown; no automatic retries.
- The only Slack API read by this module is an exact channel metadata check.
  It does not retrieve Slack message history, thread/file data or profiles;
  does not browse or fetch documentation; does not call an external model;
  does not access secrets, local files or database; and does not send mail,
  create CRM records, enqueue jobs or execute an action. No extra app scope,
  account, host, service or dependency is required.
- Existing private note lookup, integration diagnostics, and unconditional
  real-member denial remain distinct and unchanged.

Run deterministic tests: `node --test test/project-docs.test.js`. They verify
all supported citation routes, refusal and no query reflection, no API call
for invalid/unauthorized input, exact channel metadata gates, registered
slash-command acknowledgement/ephemeral response, independent cooldown and
member-data refusal. Tests use fictional fixtures and mocked Slack methods.
They are not evidence of a new live Slack response. No new live test is
performed by the module's automated suite.
