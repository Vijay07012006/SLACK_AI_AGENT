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

## Encrypted credential vault

The dormant vault accepts a fresh single-use claimed capability, fresh
independent owner proof and validated new grant facts from the trusted
adapter. It encrypts before SQL with AES-256-GCM, a random 96-bit nonce, and
domain-separated canonical AAD binding workspace, installation, exact
app/team, scope, owner and workspace generations, key ID and bot identity.
The key is an independently supplied 32-byte secret; production key
provisioning, adapter and routing are not implemented here.

- The ordinary writer uses read-only workspace and membership access,
  SELECT and UPDATE(stage) on consent attempts (no insert), metadata-only
  SELECT and explicit INSERT columns on the credential vault, and SELECT
  plus explicit INSERT columns on local revocations. It cannot retrieve
  ciphertext, change metadata or supply database audit timestamps.
- The distinct verifier has SELECT only on these five tables; its service
  verifies GCM authentication and returns status only. It never returns
  decrypted credentials. Both roles reject unexpected privileges and
  require forced tenant RLS and active owner generations. Neither role is
  granted in production by this foundation.
- A unique team/app and workspace/app prevent automatic replacement even
  after local revocation; composite foreign keys bind both append-only
  records. A scope-checked consent transition and deferred insert constraint
  require vault and completed claimed attempt in one commit. Failure leaves
  the original claim uncertain and blocks retry. Explicit local revocation
  hides the credential from the ordinary roles; generation changes also
  deny verification. No fallback or automatic reactivation is introduced.
- The trusted adapter remains a security boundary: SQL can enforce scope
  and atomicity but cannot authenticate a remote grant or a GCM envelope.
  A compromised administrator can modify database bytes, but tampering
  fails GCM authentication. Local revocation is not remote uninstallation.
  Real provider routing or rotation requires separate reviewed activation,
  verified fresh owner consent, and separately managed key material.

No production route or credential is introduced by these foundations.
The actual isolated two-tenant PostgreSQL tests verify exact confirmation,
hashed state/binder, concurrent claim, cross-tenant and different app denial,
revoke/reactivate generation fencing, direct transition denial, role privilege
drift and synthetic provider response validation. Vault tests exercise genuinely
separate PostgreSQL logins, partial commit rejection, key/AAD/ciphertext
tampering, cross-tenant proof and read denial, generation changes, replay,
local revocation and drift. No external network or provider exchange is used.
