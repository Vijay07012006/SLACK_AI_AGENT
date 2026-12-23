# Reproducible AI contract evaluation

Run `npm run evaluate` from a clean installation. The CLI prints the fixed dataset
version, SHA-256 of its canonical JSON, pinned documentation revision, per-category
counts and individual fictional case IDs. It exits nonzero for any failed case.
No Slack, database, Groq inference, external URL, live member data or credentials
are used by this evaluation. This is a small deterministic contract suite, not
a statistically representative model accuracy or security certification.

| Contract | Measure |
| --- | --- |
| Retrieval | At least one independently labeled source among the first four results |
| Abstention | Unsupported questions return no evidence |
| Screening | Disallowed input returns invalid and no evidence |
| Visibility | Synthetic private candidates cannot alter unauthorized rankings |
| Parser | Canned valid order accepted; malformed, duplicate, invented, tool or refusal output rejected |

Initial run found a genuine retrieval miss: "register a second passkey" returned
no evidence. Normalizing registration/enrollment terminology fixed it without
changing dataset labels. Baseline 38/39; corrected 39/39 (11 retrieval, 5 abstention,
8 screening, 5 visibility, 10 parser). Future changes must report actual outcomes;
do not edit labels to hide failures. Live Groq performance remains unmeasured.

## Owner console

The authenticated owner can explicitly run the offline suite under Project
Knowledge. The recorded summaries contain only version, dataset hash, pinned
source revision, timestamp and five category counters. No user input, private
retrieval, scores, identities or raw model responses are saved. The server
derives the verified workspace namespace; no caller-supplied scope is accepted.
Same-origin authenticated owner session and bounded JSON are required; the
viewer, bearer-only client and public demo have no access. History is opt-in
manual, no scheduled action, with a durable one-hour cooldown, up to ten
summaries per workspace, 30-day visible retention, and 100 global slots. Old
summaries are pruned for that workspace on a later recorded run. Capacity
exhaustion fails closed; there is no cross-workspace deletion. FORCE RLS and
explicit namespace predicates are complementary; a privileged database role can
bypass RLS, so production role isolation must not be inferred.

Additive schema migration only; rollback retains records. A result proves the
fixed fictional contract checks ran, not live service or generative model quality.
