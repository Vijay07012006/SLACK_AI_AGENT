# Grounded project search

Search the project's authorized documentation locally, with exact reviewed excerpts and immutable source-line citations. The new search complements the existing constrained Groq evidence-ordering command. It is not a generative answer, an external document crawler, an open-ended RAG pipeline, or a way to execute actions.

## Search modes

- In the existing verified private operations Slack channel, use `/analyze search workflow lease recovery`, `/analyze search passkey token rotation` or `/analyze search github webhook signature`. The bot rechecks the configured private channel and operator, responds only to the requester, and returns reviewed public excerpts or abstains. A process-local 30-second cooldown and one in-flight metadata check bound requests.
- In the authenticated owner dashboard, search **Reviewed public docs** or select **Recorded workspace status**. Try `workflow run status`, `saved designs`, `github ci status`, or `workspace status` in the latter mode. The application retrieves only relevant scoped status aggregates from existing workflow, template and GitHub evidence stores. This mode never reads member profiles, private messages, CRM records or raw provider data. A recorded CI result or completed workflow is not proof of current health.

```mermaid
flowchart LR
 Q[Bounded technical question] --> A[Channel or owner session verification]
 A --> F[Filter evidence by visibility and trusted workspace]
 F --> R[Local BM25 relevance / abstention]
 R --> S[Exact reviewed excerpts + source citations]
 R --> E[Owner-only recorded status summary]
```

## Provenance and trust

The shipped catalog contains 80 explicitly selected passages across 11 public source documents pinned to Git commit `5c3b780474f121bfaf6a70da68f0b7c5a83b8d3c`. Each excerpt retains the original source title, heading, line range and source SHA-256. Runtime uses the bundled catalog only, never a filesystem path or URL supplied by the user. Quotes are returned as inert text, with links reconstructed from the fixed repository and revision. The catalog is static until explicitly re-reviewed:

```bash
node scripts/build-reviewed-knowledge.js --check
```

The reproducible generator reads the exact pinned revision locally. Review new source ranges and pin an accepted revision before intentionally refreshing the catalog; do not simply relabel historical excerpts as current.

Lexical BM25 scores the authorized corpus after filtering, with bounded token normalization, coverage threshold and at most four results. Sensitive/instruction-shaped and unsupported queries are screened locally, not echoed or forwarded. The filter is conservative, not a comprehensive DLP system. No search query, private status, model prompt or credential is logged, persisted or sent to Groq or another model. The existing separate `/analyze knowledge` model ranker remains constrained to its previous reviewed public inputs.

Known private workspace evidence is computed on explicit owner request, with server-derived namespace and exact scoped store reads. It receives no public link or fabricated citation; it is labeled **Recorded workspace evidence**. The viewer, unauthenticated requests and bearer-only credentials cannot access the search interface. The current app is single-workspace; this does not authorize multi-workspace onboarding or private-corpus ingestion.

The owner interface renders text safely and restricts links to the reviewed GitHub source format. The public fictional demo does not include the owner search UI.

## Verification

Deterministic tests check exact source-line provenance, relevance, unsupported and instruction-shaped inputs, visibility filtering before scoring, private aggregate isolation, real owner HTTP/Slack handler gates and actual isolated PostgreSQL scoped records. This is evidence of the implemented retrieval contract, not a general measure of AI accuracy. No private query, model invocation, provider action or live account data is used in the fixtures.
