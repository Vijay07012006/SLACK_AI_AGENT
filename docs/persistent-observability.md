# Persistent observation snapshots

The owner can explicitly capture a bounded **60-minute process-local** summary.
A separate tracker records only fixed operation classes that start and finish in
the same verified deployment namespace. It is not retroactively populated from
the older process-wide panel. The tracker resets when the selected namespace
changes; on restart, only new samples count. Existing 15/60-minute transient
charts continue independently. A snapshot may include partial minute buckets.
The durable workflow execute endpoint is instrumented as an authorized request,
not as a claim that every workflow step succeeded.

The record contains observation-minute count, sample and outcome counters, rounded
mean/max latency, saturation and latency-cap flags, and a capture timestamp. No
raw commands, routes, IDs, prompts, provider payloads, member data, credentials,
process identifiers or external telemetry. Zero observations have null latency;
handled means a response, not provider correctness. The chart compares at most
12 recent individual captures, and detailed list up to 24. Do not sum overlapping
windows or interpret absence as downtime, health, or uptime. No automatic capture,
scheduler, background worker or paid infrastructure is needed.

## Access and retention

Only an exact-origin authenticated owner session with a verified workspace
namespace may request capture or read history. Strict fixed action, no submitted
metric counts or scope. The server derives a bounded snapshot after a durable
transactional one-hour cooldown. FORCE RLS and explicit namespace filters are
complementary; a privileged database role may bypass RLS. Maximum 24 snapshots
per scope, 200 global slots, seven-day visible window. Old/excess owned snapshots
are pruned on a later capture; global exhaustion fails closed without evicting
another scope. A capture does not call providers or execute workflows.

Additive schema migration only. Rollback retains snapshots. The public demo and
viewer have no controls or history. A capture is evidence of recorded operations
in a single process, not a live check or accuracy benchmark.
