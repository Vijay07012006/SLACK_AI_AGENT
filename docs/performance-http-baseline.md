# Phase 5 — synthetic authenticated HTTP performance checkpoint

**Measured source:** main `87a2c1e209a8f8ccc3670639164f80c47d4886c4` (tree `49c08847c5762d54c79f075f7b38e02da9203b09`), plus the new benchmark harness. This measurement predates Phase 5 visual changes and should be rerun on their combined revision; it is not a claim of performance improvement.

This checkpoint times the actual protected Express dashboard route, including loopback HTTP request, mocked session resolution, repeated-read adapter calls, server-side HTML rendering and complete response-body transfer. **There is no real database, external network, provider, member data or browser rendering in the benchmark.**

## Method

- Node.js 24.24.0, Linux x64, shared development host reporting AMD EPYC 7763 and 9 available parallelism units. Single process and sequential requests; no throughput or concurrency stress.
- Fresh clean isolated checkout; script refuses a local .env and common real integration configuration before importing the application. Uses generated in-memory synthetic credential/session and a fixed literal loopback server on an ephemeral port. Does not construct the provider clients or connect to PostgreSQL.
- Twenty warm-up requests discarded, then 100 individually timed requests using monotonic `performance.now()`. Bound response time to five seconds. Percentiles use nearest-rank; timings include complete body read but not assertions.
- Fictional aggregate ten, fixed twenty audit rows (mixed completed, pending and review states), one synthetic QA record. The fixture fixes history times; the actual renderer can still display current time/process uptime. The unauthenticated browser navigation must redirect to sign-in before database adapter access.
- Every measured owner response required HTTP 200, no-store, Action Center and Observability markup, exactly twenty audit rows and no individual member rows or synthetic session value. All 120 authorized requests performed exactly three allowed data-adapter selects and one mocked session resolution per request. Unexpected database access fails closed.

## One observed run

| Metric | Observation |
|---|---:|
| Warm-up / measured samples | 20 / 100 |
| Response size | 52,827 bytes (min = max) |
| Minimum | 1.538 ms |
| p50 | 4.071 ms |
| p95 | 10.049 ms |
| p99 | 14.955 ms |
| Mean | 5.075 ms |
| Maximum | 17.729 ms |

Shared host scheduling, garbage collection, runtime versions and UI markup can change these results. This is neither the deployed service's p95 nor a real database/provider/cold-start benchmark, client render measurement, production capacity ceiling or comparison with the earlier [renderer-only baseline](performance-baseline.md). Do not compare numbers from different fixtures as a measured improvement.

## Reproduce

Use a fresh isolated clone, no .env or real integration settings:

```bash
npm ci --ignore-scripts --no-audit --no-fund
node scripts/benchmark-dashboard-http.js
```

The script emits aggregate JSON metrics without printing tokens, credentials, IDs or raw fixture HTML. It is a reproducible measurement, not a wall-clock CI performance gate. Existing [isolated real PostgreSQL tests](staging-checklist.md) independently exercise the database contracts; measure real database latency separately on a disposable fixture if needed. Do not run an HTTP stress test, synthetic load or keepalive against production.
