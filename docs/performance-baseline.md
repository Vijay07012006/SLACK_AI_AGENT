# Local dashboard renderer performance baseline

**Measured:** 23 December 2026 · **Source:** main `547707feca5cc3f9b5be5a126e84470c0a930c25` (tree `16380901c965f6a64185c8ad4f365cff616c655a`)

This is a **local synthetic server-side renderer timing**, not a production benchmark, HTTP load test, AI inference measurement, or uptime/SLA claim. It measures the actual `renderDashboard(view)` function used by the dashboard, including HTML construction, status normalization, provider badges, and integration history table rendering. No live service, network request, Slack, database, AI, email, or CRM provider was used. No real data was loaded.

## Method

- Node.js v24.24.0, linux/x64, shared execution environment; single process and sequential calls, no concurrent load.
- Fixed fictional fixture: ten member rows, twenty integration-check history rows (completed, pending, needs-review), seven trend points, five score buckets, one separate synthetic QA result, and protected dashboard mode.
- Fixed UTC clock for deterministic date rendering. Fifteen warmup calls discarded, then exactly 100 measured calls timed individually with `performance.now()`. Only execution of the render function is timed, not assertions, fixture construction, transport, CSS/JS loading or client execution.
- Percentiles use nearest rank (sorted sample, index `ceil(p × n) - 1`). All 100 outputs verified byte-identical; ten rendered member rows and twenty rendered integration-history rows verified.

## Observed results

| Metric | Result |
| --- | ---: |
| Sample count (warm) | 100 |
| HTML size | 34,785 bytes |
| Minimum | 0.239 ms |
| p50 (median) | 0.995 ms |
| p95 | 4.421 ms |
| Mean | 1.708 ms |
| Maximum | 10.767 ms |

These are results from one fixed fixture on a shared development machine. Scheduling, process warmup, garbage collection and host characteristics may change later timing. They do not establish requests/second, performance under concurrency, database query latency, HTTP response timing, frontend responsiveness, provider response time, a production capacity ceiling or an improvement over a prior commit.

## Reproduce offline

From the repository root on the cited source, run the following using Node.js. No new dependencies, credentials or provider access are required.

```bash
node --input-type=module <<'BENCHMARK'
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { Buffer } from 'node:buffer';
import { renderDashboard } from './src/dashboard/render.js';

const clock = Date.parse('2026-01-01T12:00:00Z');
const oldNow = Date.now;
Date.now = () => clock;
const date = (ms) => new Date(ms).toISOString();
const statuses = { database:'passed', groq:'passed', sheets:'passed', privateChannel:'verified', slack:'passed', email:'accepted' };
const view = {
  demo:false, ready:true, readOnly:false, autoEnabled:false, slackConnected:true,
  privateChannelVerified:true, totalCount:10, avgScore:52, highFitCount:2, todayCount:4,
  threshold:85, legacyCount:0, lastUpdated:'Synthetic fixed date',
  trendLabels:['Day 1','Day 2','Day 3','Day 4','Day 5','Day 6','Day 7'],
  trendValues:[0,1,0,2,0,3,4],
  distLabels:['0-20','21-40','41-60','61-80','81-100'],
  distValues:[2,2,2,2,2],
  recent:Array.from({length:10},(_,i)=>({
    member_name:`Fictional Member ${i}`, member_title:'Synthetic role', fit_score:10*i+5,
    analyzed_at:date(clock-i*3600000), review_state:i%3===0?'ignored':'review',
    crm_sync_state:['pending','sent','uncertain','not-synced'][i%4],
  })),
  qa:{finished_at:date(clock-120000), results:{database:'passed',ai:'passed',crm:'passed',slack:'passed'}},
  providerHistory:Array.from({length:20},(_,i)=>{
    const started=clock-(i+1)*60000;
    return {
      started_at:date(started), finished_at:i===0?null:date(started+2000),
      results:i%4===0?{...statuses,email:'uncertain'}:statuses,
    };
  }),
};

try {
  for (let i=0;i<15;i++) renderDashboard(view);
  const scores=[];
  let html;
  for(let i=0;i<100;i++){
    const t=performance.now();
    const result=renderDashboard(view);
    scores.push(performance.now()-t);
    if(i===0) html=result;
    else assert.equal(result,html,'fixed fixture stays byte-identical');
  }
  assert.equal((html.match(/class="member-row"/g)||[]).length,10);
  assert.equal((html.match(/class="audit-history-row"/g)||[]).length,20);
  const sorted=scores.slice().sort((a,b)=>a-b);
  const pick=(p)=>sorted[Math.ceil(p*sorted.length)-1];
  console.log(JSON.stringify({
    node:process.version, platform:process.platform, arch:process.arch,
    warmups:15, samples:scores.length, renderedBytes:Buffer.byteLength(html),
    minMs:sorted[0], medianMs:pick(.50), p95Ms:pick(.95), maxMs:sorted.at(-1),
    meanMs:scores.reduce((a,b)=>a+b,0)/scores.length,
  },null,2));
} finally { Date.now=oldNow; }
BENCHMARK
```

## Next measured checkpoints

1. Add a local authenticated HTTP dashboard fixture with mocked database adapters and independently measure p50/p95 including serialization and routing; measure a real isolated synthetic PostgreSQL fixture separately. Report sample sizes and timings.
2. Compare equivalent fixtures across revisions; inspect bounded query plans, payload size and browser performance before optimizing. Track provider latency, timeouts, error/retry rates, token budgets and queue depth as separate redacted metrics.
3. Measure warm versus cold behavior separately in controlled owner use. The live free Render deployment has exhibited an idle shutdown and a subsequent Slack command timeout; warm local renderer performance says nothing about the cold-start deadline. Do not create artificial traffic or continuous keepalive to defeat idle behavior.

The [roadmap](roadmap.md) lists desired performance gates. This timing establishes one local baseline only; it does not verify those broader gates.
