# Phase 2 — constrained AI-grounded public knowledge

`/analyze knowledge <question>` uses the existing configured Groq key/model for **evidence ordering only**. It is not an open-ended chatbot and cannot perform tools or actions. The previous model-free `/analyze guide` stays available independently, and Phase 1 execution is untouched.

## How it works

1. Require the existing enable flag, ready service, allowlisted operator and exact freshly verified private, non-shared `agent-operations` channel. Unknown, ambiguous, sensitive and instruction-like queries are rejected locally using the existing strict guide vocabulary before any provider call.
2. Retrieve exactly one of 17 reviewed topics from the existing [public project guide](project-guide.md), pinned to commit `199f12730ef74883074e60d7811db985b6feccdd`. Derive one closed intent label from the accepted question: overview, procedure, troubleshooting or limits.
3. Send only a fixed task instruction, canonical topic and intent labels, and two to four fixed source-derived public documentation summary sentences with local evidence IDs to the configured Groq model. These summaries are reviewed text, not verbatim source quotes. No raw question, Slack identities, member data, private notes, URLs, secrets or database data is included in the model messages. The credential is used only for normal authentication to the fixed official Groq completion endpoint. No new dependency, credential, paid service or Slack scope.
4. Require exactly one JSON key `order` containing all the provided evidence IDs exactly once. The model may reorder but cannot remove safety caveats, add text or supply links, instructions or facts. The application renders only the fixed reviewed sentences in that order, with an immutable GitHub source-line link reconstructed locally. It never renders raw model text, tool calls, error bodies, reasoning, arbitrary links or caller text.
5. If the model times out, fails, is unavailable, returns malformed/unsupported output, or the local budget is exhausted, render the full reviewed evidence in original deterministic order and explicitly label the fallback. Authorization and readiness failures abstain rather than disclose a fallback.

## Resource and privacy limits

- Explicit command only, requester-only ephemeral Slack reply, no unfurls. No history, member lookup, storage, workflow execution, retry, broadcast, scheduled call or provider action.
- Separate process-local single-flight and two-minute monotonic cooldown (including rejected/failed attempts). Maximum four attempted model calls per rolling hour and twelve per rolling 24 hours in each running process; failed/uncertain attempts count. Help and unknown questions do not use model quota. The counters reset with process restart and are not a cross-instance/account-wide quota or cost guarantee.
- Input is capped at 180 characters by the guide; provider message text at 2,400 UTF-8 bytes. Configured SDK has zero retries, max 384 completion tokens, seven-second transport timeout and eight-second application model deadline with abort. Metadata has a six-second deadline and existing retry-free Slack client. The model transport permits only POST to the exact Groq HTTPS completion URL, rejects redirects and non-success status, and caps decoded HTTP response to 64 KiB before the SDK parses it. Accepted model content is capped at 512 bytes and must match the narrow complete-permutation JSON grammar.
- No production model call is required by tests. This does not add a paid plan or claim provider-side cost guarantees, free-tier availability or successful live model behavior. The existing free setup and quotas remain the owner's constraint; when unavailable use `/analyze guide`. Do not submit PII or credentials even if a local syntax filter accidentally accepts them.

## Try after exact CI and deployment

In the existing verified private channel, after warming the free Render service on demand, try one known question, e.g. `/analyze knowledge How do I recover an expired queue lease?`. The result should say **AI-ranked reviewed evidence** if structured model ordering succeeded, or **Deterministic fallback** otherwise. Verify the requester-only indicator and the pinned source. After at least two minutes, an unrelated question should abstain without model use. Do not trigger Phase 1 execution or integration diagnostics for this test. No model quality, always-on availability, live receipt or broader RAG claim follows from the offline fixtures.

## Verification

Deterministic fixtures exercise all 17 topics, canonical intent/message serialization, strict schema and evidence-set checks, malicious/adversarial input and outputs, metadata and readiness drift, timeout/abort, independent hourly/day budgets, and actual registered slash entry point. Mock transport verifies fixed endpoint, redirect refusal and decoded body size limit. The previous model-free guide is unchanged except for its narrow fixed evidence projection. Independent exact CI, rollout and explicit owner command evidence remain separate.
