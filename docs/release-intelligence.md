# Read-only release intelligence

A verified operator can type exactly `/analyze release` in the configured private, non-shared `agent-operations` channel when the service is ready and `OPERATIONS_QA_ENABLED=true`. No new Slack scope, GitHub token, paid integration, or environment variable is required. The response is ephemeral with links/media unfurls disabled.

The command revalidates channel metadata before accessing GitHub. It performs at most two unauthenticated HTTPS GETs against a fixed public repository, `Vijay07012006/SLACK_AI_AGENT`:

1. Read the main branch ref and validate its exact 40-character commit SHA.
2. Read `ci.yml` workflow runs filtered to that SHA, the main branch and push events. Accept only the expected repository provenance, workflow name `Engineering verification`, a valid run ID, timestamps, and known status/conclusion. Do not infer a result from a PR run, unmatched revision, missing or malformed evidence, incomplete result set, or unknown enum. The newest matching run takes precedence; evidence older than 24 hours or explicitly marked stale is reported as stale, not proof of present reliability.

These are point-in-time observations, not a transaction across GitHub endpoints. A new commit can arrive immediately afterward. A successful CI run does not establish live Render deployment, health, mailbox receipt, or provider success. A valid existing `RENDER_GIT_COMMIT` is compared with observed main as process configuration only, and rendered as matches, differs, or unknown; its raw value is never disclosed. Source links are reconstructed from the validated commit and numeric run ID.

Both GETs share an eight-second deadline, each decoded response is limited to 256 KiB, redirects are rejected, and no arbitrary URL, arguments, credentials, commit text, actor information, logs, artifacts, raw provider response or error is exposed or logged. No database operation, model invocation, code modification, issue creation, CI dispatch, deployment, or outbound notification is performed. The process-wide single flight and five-minute monotonic cooldown apply even on failed channel checks or GitHub errors; at most 24 GitHub GETs per hour per running process, no automatic retry/polling. Restarts reset the local cooldown and other processes share the origin IP's GitHub quota, so this is not an account-wide guarantee. Rate limits and errors yield an abstention.

Reference: [GitHub workflow runs REST API](https://docs.github.com/en/rest/actions/workflow-runs#list-workflow-runs-for-a-workflow), [GitHub REST rate limits](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api).

## Verification

The feature is verified with mock-only tests, including the actual registered Slack command with a synthetic authorized operator/channel and responses. After exact CI and Render rollout are verified, an operator can try the exact command once in the existing private channel and compare its result to the linked GitHub main commit/run. This is not a live command verification claim. No real Slack message or GitHub API request was sent as part of the test suite.
