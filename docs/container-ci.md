# Reproducible delivery and security gates

The Render deployment remains the existing Node.js web service. This container is
a separately testable delivery foundation, not a claim that production has
migrated to Docker or that it is an always-on paid service.

## Build and smoke-test without credentials

Use Docker Engine with BuildKit:

```sh
docker build -t slack-ai-agent:local .
docker run --detach --name slack-agent-demo --network none --read-only \\
  --tmpfs /app/logs:rw,noexec,nosuid,size=16m,uid=1000,gid=1000,mode=0750 \\
  --cap-drop ALL --security-opt no-new-privileges \\
  slack-ai-agent:local node index.js --demo
docker exec slack-agent-demo node -e "fetch('http://127.0.0.1:3000/health').then(async r=>console.log(r.status,await r.json()))"
docker exec slack-agent-demo node -e "console.log(process.getuid())"
docker rm -f slack-agent-demo
```

Expected: HTTP 200 with mode `demo`, UID 1000 (non-root). The synthetic demo
binds to container loopback; the network-disabled smoke test does not publish a
port or connect to Slack, Groq, PostgreSQL, Sheets or Resend. For an interactive
local demonstration, use the existing `npm run demo` instead.

The Docker build uses a deny-by-default source allowlist, an official Node
24.24.0/bookworm-slim multi-architecture manifest digest, lockfile-based
`npm ci --omit=dev --ignore-scripts`, and a separate runtime stage. Application
code and dependencies remain root-owned; only the log directory must be
writable. No build arguments or files containing credentials are necessary.
Never put a local environment file, key, backup, log or production data in the
build context. Real configuration belongs only in the hosting service's runtime
secret settings and any future production migration requires separate review
and a verified rollback. Do not pass real tokens to demonstration commands.

## Verification gates

GitHub Actions validates pull requests and updates to main with read-only
repository permissions and no persisted checkout credentials:

- **Offline:** exact Node 24.24.0, frozen npm lockfile, disabled install
  lifecycle scripts, regression suite, deterministic fixture build,
  production-dependency audit (moderate or higher blocks).
- **PostgreSQL:** official PostgreSQL 18.7 manifest digest, dedicated isolated
  service and synthetic tests; no production database or provider tokens.
- **Secrets:** Gitleaks v8.30.1 from its official release, checked against the
  pinned SHA-256 checksum. Scans the tracked checkout only, with default
  rules and no repository-controlled ignore configuration. Findings are
  redacted; no unredacted report is uploaded. A clean scan is not a proof that
  history, private files, cloud secrets or all credential formats are safe.
- **Container:** builds the pinned image and exercises its synthetic HTTP entry
  point with a non-root user, read-only root filesystem, all capabilities
  dropped, no privilege escalation and no external network.

Action refs for checkout v4.2.2 and setup-node v4.4.0 are pinned to their
verified release commit SHAs. Image digests were verified against the Docker
Hub official image manifest responses (SHA-256 of the returned manifest data).
All pins need periodic reviewed updates; immutable pins do not automatically
apply security patches. Audit/scan findings require triage and remediation, not
an exemption merely to make CI green. Container system-package vulnerability
scanning is not yet a release gate; the dependency audit covers npm only.

The Docker daemon is not available in the local audit environment, so actual
image build and network-disabled runtime execution must be confirmed by the
new CI container job before describing those checks as passed.
