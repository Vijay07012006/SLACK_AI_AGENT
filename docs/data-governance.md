# Data governance and consent — proposed design

**Status:** DRAFT FOR OWNER REVIEW, 23 December 2026. This is an engineering policy proposal and test contract, not an activated retention policy, automated deletion system, or legal-compliance certification.

## 1. Purpose and present boundary

The agent supports authorized community operations: operator-driven integration health checks, selected operational note lookup and human-reviewed member analysis. It must not surveil a workspace, infer sensitive traits, send unrequested outreach, equate model output with consent, or expose private records in the public demo.

The current implementation has a private authenticated dashboard, operator/channel allowlists, opt-in DM configuration, validated AI results, replay controls, and a separate synthetic test path. **A durable, per-subject consent registry and enforcement across all member-data processing paths do not yet exist.** In particular, an authorized manual `/analyze` invocation is not evidence that the subject opted in. Membership or a high fit score is not consent. The owner should not invoke member analysis or CRM sync for a real person until explicit consent and the intended destination are independently verified. Do not automatically enable member-analysis, research, outreach, digest or follow-up features while this policy is pending. Preserve existing records; do not invent IDs or consent for historical data.

## 2. Data inventory and boundaries

| Surface and purpose | Data used today / boundary | Access and proposed control |
|---|---|---|
| Slack member lookup / operator review | Member ID, name, email, title, timezone and profile context as available; score/insights/recommendations from analysis. | Verified workspace and consenting subject only; fetch minimum fields after consent. Private operations channel and authorized operators only. Email hidden in Slack review cards; do not assume every card field is non-personal. |
| AI inference (Groq) | Existing prompt uses title, company/product config, bounded research fields, not the direct name/email fields. A title or research text can still contain personal information. | Synthetic QA by default. Before live processing, minimize/redact permitted evidence, document provider access, verify consent and avoid sensitive attributes. Never treat evidence as instructions or score as a fact about a person. |
| Optional company research | May derive company domain from email; disabled unless explicitly enabled and allowed. Public text can contain personal or hostile content. | Separate purpose approval; only approved domains, bounded results, no private browsing/history. Validate and redact source material before inference; no wholesale scraping. |
| PostgreSQL `member_analyses` | Member ID/name/email/title/timezone, score, insights, recommendations, research and review/CRM/workflow metadata. Legacy rows can lack a verifiable ID. | Private DB; no public export or arbitrary access. Narrow service role and parameterized queries; proposed consent gate before writes. Preserve unverifiable legacy rows without assigning identities. Review identity data before dashboard display. |
| Google Sheets production CRM | Current explicit sync writes timestamp, name, email, title, score and operator ID in a production sheet. Synthetic QA writes only a separate fictional test tab. | Distinct human-reviewed permission to share the specified fields and destination; verify exact authorized sheet, no blind retries. Do not populate production rows for a synthetic test. |
| Private source-quoted Q&A | Default off until scope and controlled command are verified. Reads at most 15 recent messages in the one verified private channel; includes up to three approved tagged notes and validated Slack links, no external model or storage. | Current operators must tag only non-sensitive operational notes. No DMs, unapproved channels, bot/thread/file content or broad history. Pattern screening is not a full PII detector and plain-text tags are not a legal consent mechanism. |
| Provider checks and `operations_qa_runs` | Synthetic AI input, DB/Sheets checks, label-only owner Slack/email notifications; records store timestamps and safe status results. Email acceptance is not independently confirmed delivery. | Only explicit operator checks, private/owner recipient, no member/CRM write. Keep distinct from member data and from public demo. Mask provider identifiers and raw errors. |
| Hosting logs, CI and public showcase | Operational logs, test output, synthetic fixtures and demo. | Aggregate/redacted status only. No real member profile, tokens, request body, provider credentials, production Slack links or private screenshots in public artifacts; no third-party tracing or design services with private data. |

## 3. Proposed consent workflow (requires explicit owner approval)

1. **Notice and choice:** present the subject with a clear purpose, fields, external providers, expected review, retention and contact method. Offer a genuine choice to decline with no loss of workspace membership. Analysis, CRM sharing and marketing/trial DM are separate purposes; do not bundle them or infer approval from one.
2. **Record affirmative consent:** proposed schema is a purpose-scoped ledger with verified subject/workspace ID, policy version, status, timestamp, expiry if applicable, evidence reference (not message body) and revocation timestamp. Keep evidence private and bound to the verified subject. Deny on missing, expired, ambiguous, unverified or revoked consent; no synthetic migration creates real consent.
3. **Enforce deterministically:** check the correct active grant before member profile lookup, AI/research retrieval, persistence, human review, CRM append or DM. Model output must not alter the policy. Re-check immediately before an external side effect and after lease/retry boundaries; if revoked or uncertain, stop. A human operator separately reviews the exact authorized fields, recipient and evidence before CRM/outreach. The current DM allowlist is a guard, not a durable proof of consent.
4. **Withdraw or correct:** allow the subject to revoke or rectify through an authorized operator process after verifying identity. Revocation stops new processing and suppresses pending notifications; uncertain external delivery requires manual reconciliation. If data is wrong, correct it at its authorized source and trace downstream copies. Never overwrite a legacy row using a guessed identity.
5. **Deletion request:** verify requester and scope, map copies, assess required retention and dependencies with the owner, preview the exact affected records, obtain separate authorization for irreversible deletion, then reconcile verified deletion/rectification in PostgreSQL, Slack and the CRM where technically possible. Keep a minimal status/time/evidence reference only where justified, not the deleted content. Document third-party and backup limitations; never promise a provider erased data unless verified.

No automatic collection, outreach, retention cleanup, provider deletion, migration or permission expansion is authorized by this document. Do not execute a real-member test merely to prove the workflow.

### Proposed retention and backup review

These values are **suggestions for owner decision**, not activated schedules. Review data purpose and provider policies before finalizing.

| Category | Proposed review/limit |
|---|---|
| Member analysis and research | Review at 30 days; retain only while a current, approved purpose exists. Consider a shorter period for raw research; do not add new raw profile history. |
| Consent and reconciliation evidence | Retain the minimum status-only proof for as long as needed to establish or honor the active decision and required review; define a separate expiry with the owner. Do not retain original messages or deleted content merely for the ledger. |
| Integration status metadata and logs | Review at 30 days or shorter to stay inside quotas; aggregate counts without personal details. |
| Slack/Sheets/downstream provider copies | Verify actual retention/deletion capability and adjust handling under their policies. Application DB deletion is not equivalent to removal from third parties. |
| Backups and restores | Protect snapshots with verified access; record restore window and expiry from the actual Neon plan. Do not expose backup contents. On authorized restore, reapply revoked consent/deletion decisions before reopening any real workflows. Test restoration against isolated synthetic data, never over production. |

The owner must explicitly approve any cleanup and each irreversible data action. Existing live member records remain unchanged.

## 4. Access, verification and incidents

- **Least privilege:** separate operator and service permissions, verify exact workspace/channel/destination, minimize Slack scopes and use a sending-only Resend key. Do not expose dashboard auth tokens, database URLs or provider credentials in logs or Git history; keep them in the existing server configuration. Scope changes, new integrations and real data transfers require separate approval.
- **Fail closed:** no unverified channel, unknown user, invalid model output, missing artifact, incomplete or revoked grant, or ambiguous provider receipt authorizes an action. Use idempotency claims and reconcile uncertain sends manually. Limit model input and provider budgets; do not silently upgrade to paid plans.
- **Incident response:** stop affected workflows; preserve minimal redacted evidence; verify scope, receipt and affected records; notify the owner without dumping sensitive content; contain/rotate only affected credentials with an approved rollout. Identify copies before correction or deletion. Real data never enters public fixtures.
- **Acceptance gates before activation:** deterministic checks for missing, mismatched, expired and revoked consent at every stage; restart/race tests including revocation between claim and send; verify no provider call or DB write occurs on denied decisions; authorized synthetic opt-in test; separately consented real-member test with human approval; audit/retention and backup policy review. Document failures and keep features off until gates pass.

## 5. Offline safety evaluation

Run the deterministic fixture suite without any provider login, API key, network request, database write or model invocation:

```bash
node --test test/ai-safety-eval.test.js
```

The suite exercises the existing source lookup, permalink validator, response renderer, operator/DM guard and AI schema validator with fictional cases and stubbed Slack methods. It checks positive evidence, denial before history retrieval, invalid inputs, unsupported queries, channel-sharing metadata, time bounds, malformed links, injection text handling, credential-shaped/email/number screening and non-reflective errors. Separate existing tests exercise simulated slash-command handlers, mocked inference and real PostgreSQL concurrency.

**Evidence boundary:** fixture pass rates measure deterministic contract behavior, not model accuracy, full PII detection, detection of every malicious string, legal conformity or live Slack authorization. The current source lookup returns eligible text verbatim as inert plain text; an authorized operator must intentionally exclude personal information. A synthetic plain-text name may pass the current syntax filter; it is not a DLP system. No real member data or scope change is needed for the evaluation. A future held-out evaluation of AI relevance/abstention requires separate approval for any real provider calls, plus an independently reviewed synthetic dataset and clear scoring rubric.

For risk guidance, see [OWASP Agentic Applications 2026](https://genai.owasp.org/wp-content/uploads/2026/11/OWASP-Top-10-for-Agentic-Applications-2026-12.6-1-1.pdf), [least agency](https://genai.owasp.org/llm2026/llm032026-excessive-agency/), [Slack rate limits](https://docs.slack.dev/apis/web-api/rate-limits) and [project roadmap](roadmap.md).
