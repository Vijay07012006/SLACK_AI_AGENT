# Member-data purpose boundary

This release is an operations-verification product, not a lead-scoring,
surveillance or automated outreach product. No verified subject-consent
workflow is implemented. Real-member processing therefore remains disabled
unconditionally; legacy environment flags, an operator role, a Slack
mention, or an old profile record cannot override this boundary.

- Workspace and channel join handlers acknowledge/ignore events without
  reading their payloads, calling member/profile APIs or queueing analysis.
- `/analyze ask` continues its existing private operational lookup, with
  operator authorization, bounded retrieval and explicit source evidence.
  All other `/analyze` requests return an ephemeral consent-boundary notice
  before querying stored records or Slack.
- Historical CRM and ignore buttons return an ephemeral denial; neither
  reads nor modifies records. Direct legacy member-analysis/CRM/outreach
  methods also fail closed. Member digest and follow-up cron jobs are not
  registered even if old flags remain set.
- Existing member records remain unchanged. No consent is inferred,
  enrolled, migrated, or manufactured. The fixed synthetic provider check
  and synthetic public demo continue separately without real-member data.
  Legacy storage/service code remains for isolated regression fixtures, not
  accessible through production member entry points.

Before any new member feature: document a narrowly defined non-marketing
purpose and the minimum data, conduct policy/security review, establish a
verifiable consent mechanism tied to the actual subject and purpose,
support withdrawal and retention, enforce current authorization before
each separate read, model call, persistence or export, and audit decisions
without logging member text. Do not implement a generic opt-in flag,
operator enrollment, or external side-effect replay as a substitute.
