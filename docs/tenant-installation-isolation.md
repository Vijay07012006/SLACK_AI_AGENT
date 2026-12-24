# Tenant installation isolation

The original Slack Socket Mode app and the existing encrypted single-workspace
OAuth quarantine remain independent. Nothing in this foundation reads,
transfers or activates that existing grant. No actual provider exchange,
installation, scope expansion, token rotation, remote revocation or production
role is enabled.

## Scoped installation consent

A trusted internal adapter must fetch the original app's verified team,
active non-guest owner and exact private-channel facts. It must independently
authenticate the owner and display the exact configured **separate** OAuth app,
team and team:read scope. The target is not a request-selected workspace or
app; confirmation values must equal the independently verified proof. Proofs
are opaque, single-use, and expire after one minute.

A dedicated consent writer has only read-only workspace/membership grants
and SELECT/INSERT/UPDATE on agent_tenant.installation_consent_attempts. It
rechecks current active owner role, current generation rows and exact
privileges on every transaction. The table has forced restrictive owner RLS,
workspace-composite keys and a fixed maximum of eight retained attempts per
workspace. A per-workspace transaction lock serializes initiation and claim.
No legacy/public table, credential vault, session, workflow, provider or member
data is available to this role.

- Begin requires explicit confirmation of exact app, team and minimal scope,
  generates a new random installation ID and independent 256-bit state and
  browser binder. Only domain-separated SHA-256 hashes are kept in PostgreSQL.
  The internal adapter receives the secrets for the future confidential OAuth
  flow; no route or browser delivery is enabled here. The seven-minute
  attempt binds owner, workspace and both authorization generations, app,
  team, key identifier, and scope.
- Claim requires a fresh verified same owner, exact installation, state and
  binder, explicit final confirmation and unexpired pending state. It
  atomically transitions once to claimed and issues an opaque one-use
  in-process capability. Concurrent/replayed claims lose. A successful
  claim does not authorize requests; crash or uncertainty blocks automatic
  retry. An expired never-claimed attempt can be superseded without deletion
  if capacity remains. Claimed/uncertain attempts require review.
- Revoked/recreated owner or workspace generations invalidate stale attempts.
  Immutable metadata, state transition trigger, exact RLS generation check
  and no delete policy prevent in-place reinterpretation of prior consent.
- The synthetic grant validator accepts only exact minimal bot scope, expected
  app/team, matching authenticated OAuth owner, matching new bot identity
  from independently obtained auth.test facts, and no user/rotating/enterprise
  token or unexpected webhook. These are internal trusted-adapter facts, not
  a public request payload or remote identity proof in themselves. It returns
  a boolean, not a credential.

## Next gate: encrypted credential vault

A fresh claimed capability, new validated grant and fresh owner authorization
must be consumed atomically by a separate scoped vault writer. Bind an
authenticated AES-256-GCM envelope to workspace, installation, exact app/team,
scope, owner and workspace generations and key ID. Use a dedicated
cryptographically generated key independent of legacy OAuth, bot or dashboard
secrets; never print plaintext or persist authorization codes. Separate status
and ciphertext access, put local revocation and immutable audit facts behind
independent scope guards, reject key mismatch/tampering/replay, and preserve
old quarantine. No fallback to an old token. A local revoke is not remote app
uninstallation; real routing requires explicit owner consent, verified
per-installation credentials and separately approved activation.

No production route or credential is introduced by this consent-only release.
The actual isolated two-tenant PostgreSQL tests verify exact confirmation,
hashed state/binder, concurrent claim, cross-tenant and different app denial,
revoke/reactivate generation fencing, direct transition denial, role privilege
drift and synthetic provider response validation. No external network or
provider exchange is used in these tests.
