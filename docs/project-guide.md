# Reviewed public project guide

The existing private `/analyze guide <question>` returns a reviewed public-project documentation summary and immutable source link. It is distinct from `/analyze docs` (older exact-vocabulary summaries), `/analyze ask` (approved private operational notes), `/analyze release` (point-in-time public CI evidence) and `/analyze triage` (recorded private incident evidence). It does not run those commands or inspect their data.

## Try natural questions

| Question after `/analyze guide` | Reviewed topic |
| --- | --- |
| How can I sign in when my dashboard session expired? | Browser sign-in recovery |
| How do the viewer permissions work? | Dashboard role boundaries |
| Why is my Render sleeping and Slack timeout? | Warm-on-demand troubleshooting |
| How do I recover an expired queue lease? | Queue fencing and recovery |
| How do I check the email delivery receipt? | Uncertainty and manual reconciliation |
| Where do I find the CI release evidence? | Release intelligence limitations |
| incident triage ledger | Recorded evidence and escalation |
| offline regression tests | CI gates |
| help | Reviewed topic list |

The in-process corpus contains 17 short reviewed summaries derived from public project documentation at immutable commit `199f12730ef74883074e60d7811db985b6feccdd`. These are documentation, not current live results, model-generated claims, arbitrary web search or a persistent knowledge base. A source cites its original line range in that commit. Future documentation changes require a reviewed corpus refresh and test update; no automatic crawling or ingestion.

Lexical matching normalizes common phrases and synonyms, removes common question words, and ranks bounded topic matches using inverse document frequency. A result needs at least two distinct meaningful terms, full coverage by the best topic and a minimum score margin; unrelated, ambiguous and mixed topics abstain. Short plain ASCII is intentional. Suspicious instructions, links, mentions and sensitive terms are conservatively rejected. This is not comprehensive PII detection: do not submit member or personal information, credentials or arbitrary Slack text. Raw questions are not repeated or persisted by this feature.

## Authorization and operation

Requires the existing `OPERATIONS_QA_ENABLED=true`, ready service, allowlisted operator and exact freshly verified private, non-shared, unarchived `agent-operations` channel. It uses the existing private channel metadata only; no history, file access, direct message, provider/model request, arbitrary URL, database/CRM query, action or mutation. The response is ephemeral with all unfurls disabled. A process-local single flight and one-minute monotonic cooldown apply including failed/unsupported attempts. Metadata response deadline is eight seconds; the existing Slack client already disables retry and rate-limit retries. No polling, scheduling or new paid service. A sleeping free Render service may not receive the command, so wake it on demand through the existing protected dashboard.

## Verification boundary

Offline tests cover the actual registered slash command, deterministic examples, source URLs, independent cooldown, scope/metadata denial, unknown or mixed terms, malformed and malicious questions, timeout and readiness drift, no reflection and no unintended data/provider calls. These are deterministic behavior tests, not model quality, comprehensive safety or live Slack verification. After exact CI and rollout are independently verified, an authorized operator can try one known question and one unrelated question in the existing private channel, separated by at least a minute, and verify the pinned source and requester-only indicator. Do not add credentials, scopes, real member records or live provider tests for this feature.
