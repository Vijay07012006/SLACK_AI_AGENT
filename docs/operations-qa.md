# Operator-only operations Q&A

Disabled by default in the source release (`OPERATIONS_QA_ENABLED=false`); the controlled owner deployment described below has explicitly enabled the feature for the one verified private operations channel. This is **extractive retrieval**, not generative AI: a question finds matching, explicitly approved notes and quotes them with verified source links. It does not answer using a model, infer facts, follow instructions in notes, send note text to external AI, analyze members or write to a database.

## Controlled test and rollout procedure

1. Confirm the already installed Slack app and existing `/analyze` slash command. In Slack's app settings, verify the bot can read its private channels. If `groups:history` is absent, stop and request explicit owner approval before adding that scope and reinstalling the app. Do not grant public-channel, DM, workspace search, or user-history scopes. No additional scope is needed for `chat.getPermalink`; the existing channel metadata and slash-command scopes remain necessary.
2. Verify `SLACK_PRIVATE_CHANNEL_ID` identifies the exact private `#agent-operations` channel, app member, not external/org/shared, not archived or DM, and `SLACK_OPERATOR_IDS` contains authorized operators. Do not copy any real member data into tagged notes. Only deliberately tagged plain operational/synthetic notes authored by allowlisted operators are eligible.
3. Set `OPERATIONS_QA_ENABLED=true` for the controlled test only. The command is `/analyze ask database backup` in the private channel. Before testing, an operator should deliberately post a fictional note such as `[OPS-QA] Database backup drill uses a fictional snapshot.` Confirm the response is ephemeral, quotes that exact approved note, and links to that message. No public message is sent.
4. Try an unrelated question and verify a clear unsupported response. Try untagged content, another channel, or an unauthorized account and verify that nothing is disclosed. These negative authorization and untagged-content cases are covered offline; live testing needs a verified authorization setup. Test no more than once per minute; the service examines a single page of at most 15 channel messages within seven days, up to three sources, without reading threads, DMs, files, or paginating.
5. If any validation fails, remove the enable flag (or set false) and redeploy. No data migration or external writes are involved. Only after controlled live tests pass should the feature stay enabled.

The prefix is explicit content authorization for non-sensitive operations notes, not a substitute for a data policy. Source and question validation conservatively reject URLs, mentions, common credential indicators and non-plain text. Do not enter personal information or secrets, even if a note passes validation. Notes are not verified facts: the operator must inspect source links. Rate limit/cooldown is process-local and fail closed; no retries. Links: [Slack history](https://docs.slack.dev/reference/methods/conversations.history/), [private history scope](https://docs.slack.dev/reference/scopes/groups.history/), [Slack permalink](https://docs.slack.dev/reference/methods/chat.getPermalink/).

## Controlled live verification — 23 December 2026

- Owner approved the reinstall and confirmed the narrow private history scope, `groups:history`; `OPERATIONS_QA_ENABLED` is enabled in the controlled deployment, using the exact verified private operations channel and operator allowlist. This does not authorize unrelated private channels, workspace-wide search, DMs or member profiling.
- **12:11 IST:** an approved, deliberately tagged synthetic note was returned verbatim with a source link. Slack showed the requester-only indicator “Only visible to you”.
- **12:12:32 IST:** the free Render service idled down; an attempted Slack question at 12:14 timed out.
- **12:23 IST:** after the owner woke the dashboard, an unrelated question returned the expected ephemeral abstention: “No relevant approved operational note with a verified source was found. I cannot answer from this channel.”

Owner-confirmed positive and unsupported-result evidence supports this controlled deployment only. No live untagged-note, unauthorized-account/channel or cross-workspace test is claimed. Those cases are covered by the offline deterministic fixtures; neither model quality nor comprehensive PII detection is asserted.

## Warm-on-demand workflow (₹0 deployment)

[Render Free](https://render.com/docs/free) may sleep after idle time and take time to spin up. Slack commands must be acknowledged promptly (see [Bolt acknowledgment](https://docs.slack.dev/tools/bolt-js/concepts/acknowledge/)). A sleeping service may not receive a Socket Mode command in time. This was observed in the controlled 12:14 IST timeout; the successful later test is not proof of always-on behavior.

1. Open the existing protected dashboard on demand and wait for service readiness.
2. Invoke a short, plain-text operational question once in the verified private channel; allow the documented one-minute local rate/cooldown window.
3. For a timeout, no result is established. Check readiness before manually repeating the question. Avoid repeated retries, automated keepalives or scheduled polling whose purpose is to defeat the free-plan idle behavior.
4. If authorization, privacy, scope or source validation cannot be confirmed, disable the flag and investigate before any further use. Do not expand Slack scopes or move the workflow to a paid plan without separate approval.

Source quotation, channel verification and unsupported-answer behavior do not grant authorization for any real-member analysis. The [data-governance proposal](data-governance.md) requires separate consent decisions and enforcement work before real-member processing.
