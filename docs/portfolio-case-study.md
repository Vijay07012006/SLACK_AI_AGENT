# Case study — a controlled operations assistant, not an autonomous CRM

**Project:** Slack AI Agent Operations Studio · single-workspace engineering prototype with an isolated owner pilot. [Public fictional demo](https://slack-ai-operations-demo.onrender.com/) · [Source](https://github.com/Vijay07012006/SLACK_AI_AGENT) · [CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions)

## Design challenge

Operations automation is only useful if a human can tell what was authorized, what actually ran, and which evidence remains uncertain. The engineering goal is reliable, auditable, bounded assistance under a free-hosting constraint — not broad autonomous automation or real-member scoring.

The Node.js/Express and Slack Bolt service stores minimal durable operational state in PostgreSQL; the separate fictional demo illustrates state transitions without provider connections. Constrained Groq inference orders fixed reviewed public evidence rather than allowing the model to invent facts or initiate actions. The owner dashboard combines status-only audit history, process-local telemetry and secure access. See [architecture and threat boundaries](portfolio-engineering.md).

## Demonstrable engineering

| Feature | What to show | What not to claim |
|---|---|---|
| Human authorization | Plan approval and a distinct execution confirmation, one durable record, manual fenced recovery | Autonomous worker or exactly-once external delivery |
| AI knowledge | Pinned reviewed source, complete evidence-order permutation, invalid response fallback | General-purpose RAG, arbitrary AI tool execution or model accuracy |
| Reliability | Isolation and concurrency tests, stale-fence rejection, terminal outcomes, receipt uncertainty | Production uptime or guaranteed provider delivery |
| Authentication | Owner/viewer separation, tested session flow, optional user-verified passkeys and token recovery | Mandatory MFA, public SSO or distributed tenant onboarding |
| Observability | Fixed process-local counts and elapsed times, separate historical diagnostic rows and explanations | Current provider health from old audit records or durable cross-process metrics |
| Delivery engineering | Pinned dependency lock, CI jobs, synthetic container/demo, redacted secret scan and measured fixture benchmark | Comprehensive security or production-scale capacity |

Phase 4's historical [exact-head CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51342939702) and [PR](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/22) provide a verified 360-test baseline. The Phase 5 UI baseline has its own [main-push CI](https://github.com/Vijay07012006/SLACK_AI_AGENT/actions/runs/51385126171); the integrated candidate must repeat exact checks. The UI uses a self-hosted licensed typeface. This portfolio deliberately excludes private production rows, recipient details, provider identifiers, credentials, real use screenshots and live request logs. Reproduce the new [local authenticated HTTP fixture benchmark](performance-http-baseline.md); this is not a production benchmark. Free hosting can sleep; a warm test does not establish cold-start performance.

Current reproducible evidence: [PR #57](https://github.com/Vijay07012006/SLACK_AI_AGENT/pull/57) passed 443 offline regressions, 60/60 tenant contracts, actual ordinary-role PostgreSQL integration, responsive fixture tests and four CI jobs. The owner pilot supports scoped proposals, not tenant execution. [Standalone synthetic walkthrough](portfolio-tour.html) demonstrates the active/dormant distinction without private data. See the [project report](project-report.md) for evidence and commercialization limits.

## Recruiter walkthrough — 90 seconds (recording plan)

Use a clean isolated checkout, current generated fictional public demo, and **only synthetic owner fixtures** where a protected screen is needed. Label every scene clearly; never capture the actual owner dashboard, Slack private messages, authenticator PIN, browser profile or host console. If a real feature cannot be safely recreated, use a labeled architecture/state diagram instead of pretending the public demo implements it.

| Time | Visual / action | Suggested voiceover or caption |
|---|---|---|
| 0–12 s | Title, current fictional demo, repository | “I built a security-first Slack operations prototype. This is a fictional demonstration, not production data.” |
| 12–28 s | Demo filters and deterministic Workflow Scenario Lab; show pending/uncertain | “The operator can inspect states and evidence. An uncertain result is a reason to reconcile, not automatically resend.” |
| 28–44 s | Actual safe test fixture or workflow state diagram, approval then separate execution | “Approval records intent. A second confirmation creates one durable read-only claim, protected by leases and fencing.” |
| 44–58 s | Architecture and public source citation display (synthetic fixture) | “The AI assistant can order reviewed evidence. It cannot introduce facts or trigger actions; an invalid model output falls back.” |
| 58–72 s | Synthetic monitoring screen and optional passkey diagram/fixture | “Process metrics and historical diagnostic evidence stay separate. Owner access is role-bound, with optional device-verified passkeys and token recovery.” |
| 72–90 s | CI evidence, isolated benchmark methodology, GitHub source | “Tests cover replay, concurrency, recovery and access controls. The benchmark is a local synthetic measurement. Free hosting and single-workspace scope are explicit limits.” |

Use a static fictional demo capture if the isolated owner UI is unavailable; do not fabricate interaction evidence. Public publishing is separate from creating this recording.

## Interview questions

- **Why PostgreSQL rather than a paid queue?** For a small manually triggered workflow, it enables transactional uniqueness, lease claims and fencing without another service. The request-driven diagnostic is read-only. Real external side effects have separate uncertainty and human reconciliation requirements.
- **Why does the model only order fixed evidence?** The risk is an invented or unsafe instruction presented as policy. Deterministic selection, closed-evidence permutation and validated fallback make this feature smaller but verifiable. Public citations are reconstructed locally, not supplied by the model.
- **How is auth tested?** Distinguish owner/viewer sessions, exact origin and intentional mutation header, durable one-time challenge, WebAuthn signature/user verification and replay/counter protection, token recovery. Optional passkeys do not replace the recovery secret or create SSO.
- **What happens on a crash?** Refresh stored state rather than assuming success, only resume an eligible request with expected prior attempt, prevent stale claimant settlement, and never auto-resend ambiguous delivery.
- **What does your dashboard measure?** Process-local counts and bounded elapsed/outcomes, reset on restart; persisted recent diagnostic evidence is a separate historical record. It is not a cloud monitoring service or production SLA.
- **What is still unsolved?** Public tenant onboarding, distinct real-user approval, fresh scoped OAuth activation and key management, subject-consent governance, distribution, cross-instance monitoring and production capacity measurement. Free hosting can sleep; no automated keepalive or continuous worker is promised.

Suggested interview positioning: “I developed a controlled Slack operations engineering prototype and used AI-assisted tools for implementation and review. I can explain the design, show reproducible synthetic evidence and describe what remains unimplemented.” Be candid about your contributions and AI-assisted changes.

The source is public for inspection; no complete verified license grant or Slack endorsement is claimed. Real-member processing, profiling-based marketing and CRM/outreach automation remain disabled. See [member boundary](member-data-boundary.md), [Slack policy](https://docs.slack.dev/developer-policy/) and [the future engineering plan](engineering-execution-plan.md).
