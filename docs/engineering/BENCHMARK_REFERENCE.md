# Local benchmark methodology and results

Run [scripts/benchmark.mjs](../../scripts/benchmark.mjs) from a built checkout with the project's
Node.js version and a local Docker Unix socket. The harness uses Resumable's SDK and Node HTTP streams
to submit real API requests, read persistent state, and collect PostgreSQL and process samples.
This lets one process coordinate exact DAGs, stream connections, and independent worker processes
without an extra load-generator dependency.

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm build
mkdir -p .tmp
node scripts/benchmark.mjs > .tmp/resumable-benchmark.json
```

The script creates a uniquely named PostgreSQL container with a loopback-published ephemeral port
and a disposable database. It applies all migrations, starts the compiled API and workers as local
processes in a temporary directory, registers a synthetic account, and issues a scoped API key.
Both account setup and compilation are outside the measured windows. The worker processes receive
no provider credentials. The script stops its children and removes its own container, volumes, and
temporary directory. Run the harness during a quiet period to reduce background noise.

## Workload matrix

| Scenario | Work                                                                                                                            |
| -------- | ------------------------------------------------------------------------------------------------------------------------------- |
| API      | 240 authenticated run-list requests, at most eight outstanding together                                                         |
| A        | Eight two-node sequential transform workflows                                                                                   |
| B        | Twelve workflows, each with a root, 12 parallel transform branches and one merge                                                |
| C/D      | 36 concurrent submissions of the same two-node workflow with one, two and four workers                                          |
| E        | 12 mock LLM workflows and 12 mock agent workflows in independent batches                                                        |
| F        | 24 simultaneous SSE connection attempts to a paused approval run in one workspace. Accepted readers drain bytes for two seconds |
| G        | Eight workflows of eight mock LLM branches competing for one model call per run                                                 |
| H        | Four workflows with 64 transform branches each, two intermediate merges, and a final merge, at one, two and four workers        |

The default matrix uses two measured repetitions per entry. Two additional large DAGs seed the
ready-queue query plan before any worker starts. The harness drains those DAGs, then warms each
worker-count cohort with four sequential runs. The API read case has 16 additional warmup requests.
The 800 ms worker startup wait and warmup are excluded from reported scenario timings. Each worker
has two execution slots. The worker polling intervals are 50 ms base and 500 ms maximum, with
lease recovery every second. The API pool cap is 10 connections and each worker pool cap is four.
PostgreSQL is limited to two CPUs and 768 MiB, with a maximum of 80 connections and 128 MiB of
shared buffers. Environment variables `RESUMABLE_BENCH_REPETITIONS`, `RESUMABLE_BENCH_RUNS`,
`RESUMABLE_BENCH_API_REQUESTS`, and `RESUMABLE_BENCH_SSE` can change the bounded matrix.
The default confirmation rows in the results apply to the default matrix.

## Measurements

API latency is measured at the SDK caller. Creation throughput divides successful run-create
responses by the submission window. Task-claim and completion throughput divide durable claim
events and terminal runs by the full batch wall clock, which includes submission and a database
completion poll every 35 ms. End-to-end latency uses persisted run creation and completion
timestamps. Queue delay is the interval between `task_ready` and its subsequent
`task_claimed` event on PostgreSQL's clock. Percentiles use nearest rank. Each scenario reports
failures and incomplete work separately.

The sampler reads `pg_stat_activity` and Linux process counters approximately every 100 ms, plus
boundary samples. Connection peaks omit the sampler's own sessions. API and worker RSS and CPU
refer to those local Node processes. Worker RSS is the simultaneous sum across worker processes.
PostgreSQL RSS and CPU were outside the process sampler. Short-lived peaks and lock waits can
fall between samples. Sampled wait counts indicate concurrency, without measuring individual wait
durations.

SSE admission measures response headers and drains real HTTP streams against the API. The workload
tests the one-workspace connection cap with a small pending run over loopback. It leaves the
approval pending by design. The batch does not measure the proxy, a global subscriber limit, or
many large snapshots. Model calls run only against the built-in mock provider. G counts the
expected budget-failed terminal runs separately from failed HTTP requests.

Results represent this bounded local machine and dataset. Use the JSON output to compare comparable
runs with the same settings, runtime, workload sizes, and instrumentation.

## First Stage 16 run

The first matrix exercised the instrumented Stage 16 build with periodic operational logging at
its default off setting. It ran against PostgreSQL 18.7 on Docker 29.1.3, with Node 24.23.0 and pnpm
10.34.9. The WSL2 Linux host reported an Intel Core i5-12500H, 16 available logical CPUs and 7,788
MiB of memory. The 26 measured windows totaled 77.33 seconds. The measurement window excluded
Resumable's concurrent verification builds. This was a shared development host.

All 480 API reads succeeded, and the two trials measured 431.63 and 441.59 requests/s. All workload
run creation requests succeeded. Every run expected to reach a terminal state did so. The SSE
scenario admitted 20 streams and returned four expected HTTP 429s per trial, with zero unexpected
failures or early disconnects. The four-worker high-fan-out trials each executed 272 task claims
and recorded advisory waiters in 62 and 56 samples, respectively.

The run exited 1 because the budget contention work violated the expected terminal invariant.
Each batch of eight runs persisted exactly one successful model call per run and eight
`BUDGET_MODEL_CALL_LIMIT` task rejections. The first batch ended with two `failed` and six
`needs_attention` runs. The second ended with three `failed` and five `needs_attention` runs.
A sibling may have finished a model call in its journal while its task is still running. At the
time of the test, sibling shutdown treated the generic effect admission marker as uncertainty even
when the model journal already held a definitive outcome. The full matrix preserved this failed
run alongside the successful cases.

## Query plans and contention

`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` ran against a queue with 128 ready tasks and
the first completed high-fan-out run. The initial ready-candidate query hit six cached buffers,
performed a 128-row sequential scan, and used a top-N heapsort to return 20 rows in 0.411 ms.
The initial event-cursor query used `execution_events_run_idx` in a bitmap index scan, visited
27 shared buffers, and sorted qualifying events before returning 200 rows in 0.442 ms.
PostgreSQL can choose different plans when table size, selectivity, and cache state change.

The initial bounded high-fan-out batches reached 29.22–29.58 claims/s with one worker,
43.46–47.61 with two, and 38.37–41.63 with four. The one-worker batches observed an advisory
waiter in 34–40 samples and peaked at one waiter. Two workers peaked at three, and four peaked
at seven. This measured contention is consistent with the per-run event lock that orders
claims and durable event commits. The small warm-cache query-plan costs alone do not explain
the scaling pattern. The checkpoint retains per-run commit ordering and cursor correctness.

## Definitive-receipt correction and comparison

The second matrix used the same workload sizes and repetition counts. The store recognized a
standalone LLM sibling's definitive model receipt during run shutdown. This kept an already
recorded model outcome from being relabeled unknown while the sibling's task was still running.
The focused budget integration suite passed its completed, dispatched, and unknown receipt
cases against real PostgreSQL.

The comparison recorded 344 successful run-create requests, 2,596 task claims, and zero
incomplete runs across 26 measured windows totaling 76.69 seconds. API, SSE and workflows A,
B, C/D, E and H met their expectations. G still returned a non-zero gate result. Every budget
run recorded one successful mock call and one definite budget denial. The two batches had
three and four ordinary failures, and five and four attention states, respectively. All 11
unknown sibling attempts across those nine attention states had no model call receipt.
Additional branches had reached generic attempt admission before run shutdown, so the store
lacked evidence that the executor required a model receipt before issuing a call.

| Comparison                             | Initial trials  | Definitive-receipt trials |
| -------------------------------------- | --------------- | ------------------------- |
| API throughput, requests/s             | 431.63 / 441.59 | 433.52 / 385.42           |
| C/D completions/s, one worker          | 18.71 / 17.82   | 18.26 / 18.10             |
| C/D completions/s, two workers         | 22.04 / 26.22   | 22.08 / 24.44             |
| C/D completions/s, four workers        | 17.83 / 20.49   | 19.36 / 20.92             |
| H claims/s, one worker                 | 29.58 / 29.22   | 32.81 / 33.82             |
| H claims/s, two workers                | 43.46 / 47.61   | 42.34 / 45.43             |
| H claims/s, four workers               | 38.37 / 41.63   | 39.33 / 41.18             |
| G attention outcomes out of eight runs | 6 / 5           | 5 / 4                     |

The comparison confirmed the plan shapes. The ready candidate query finished in 0.414 ms and
the event-cursor query in 0.538 ms. The four-worker H case again observed up to seven advisory
waiters and lower throughput than the two-worker case. Two trials per cohort are enough to
observe contention here. Throughput differences across the implementations are not attributed to
the receipt correction.

## Worker registration regression

A third full matrix exercised the attempted journal-aware correction through the worker process.
It again exited 1. The G batches ended in two and four ordinary failures, and six and four
attention states. Seven unknown attempts had no receipt and three had a successful model
receipt. Each run still recorded one successful mock call and one definite budget denial.
The compiled executor and store both contained the journal requirement, but the worker's
executor registry copied only the executor type, effect class and bound function. The registry
dropped the requirement before the task runner recorded durable admission. The earlier
store-level tests supplied the requirement directly and bypassed that production entry point.

## Verified worker matrix

The final build registers the built-in LLM's journal requirement through its normal executor
registry and persists it at admission. When a sibling failure closes a run, the durable marker
lets the store distinguish a model effect that never dispatched from an untracked effect.
Dispatched or unknown calls and executors without the marker retain conservative handling.

The final command exited zero. Its 26 measured windows totaled 92.51 seconds. All 480 read
requests and 344 run creation requests succeeded. The matrix recorded 2,595 task claims,
328 successful runs, 16 expected budget failures, and zero incomplete runs. Every G run
recorded one successful mock call and one definite budget denial. G produced zero attention
runs and zero unknown attempts. The two F trials each admitted 20 streams and returned four
expected HTTP 429 responses, with zero unexpected errors or early disconnects.

Two independently isolated benchmark launches overlapped on the host and wrote to the same
local report path. The surviving report contained one complete JSON document and a nine-byte
trailing fragment. The figures below use the complete document. The launches used separate
PostgreSQL containers and independently bound API ports. Treat these timings as observations
under shared-host load. Use the first two matrices for quieter timing comparisons.

### API and SSE

| Trial | API requests/s | API p50 ms | API p95 ms | API p99 ms | SSE header p50 ms | SSE header p95 ms | SSE header p99 ms |
| ----- | -------------- | ---------- | ---------- | ---------- | ----------------- | ----------------- | ----------------- |
| 1     | 367.14         | 20.80      | 28.02      | 32.69      | 141.66            | 190.15            | 194.67            |
| 2     | 349.02         | 21.29      | 30.80      | 49.73      | 124.85            | 130.61            | 131.49            |

Each trial used 240 API requests and 20 SSE header latency samples from admitted streams.
SSE readers remained connected for the two-second measurement interval before teardown.

### Workflow measurements

Ranges show the two observed repetitions for each cohort. Completion rates include the expected
failed terminal state in G. The two F runs remained paused outside these workflow totals.

| Case    | Workers | Runs per trial | Created/s    | Claims/s    | Completed/s | Queue p95 ms | End-to-end p95 ms | Batch seconds |
| ------- | ------- | -------------- | ------------ | ----------- | ----------- | ------------ | ----------------- | ------------- |
| A       | 1       | 8              | 77.59–85.51  | 18.18–21.76 | 9.09–10.88  | 350–558      | 643–832           | 0.74–0.88     |
| B       | 1       | 12             | 81.18–86.20  | 29.54–32.45 | 2.11–2.32   | 3,793–4,240  | 5,051–5,558       | 5.18–5.69     |
| C/D     | 1       | 36             | 77.15–102.45 | 27.28–28.16 | 13.64–14.08 | 1,230–1,325  | 2,199–2,225       | 2.56–2.64     |
| C/D     | 2       | 36             | 84.63–85.27  | 37.02–38.45 | 18.51–19.22 | 893–927      | 1,509–1,568       | 1.87–1.94     |
| C/D     | 4       | 36             | 49.48–80.67  | 29.72–35.45 | 14.86–17.73 | 977–1,139    | 1,665–1,936       | 2.03–2.42     |
| E LLM   | 1       | 12             | 86.07–88.75  | 21.17–22.33 | 10.58–11.17 | 519–595      | 946–999           | 1.07–1.13     |
| E agent | 1       | 12             | 89.20–118.86 | 18.56–20.43 | 9.28–10.21  | 677–701      | 1,064–1,197       | 1.17–1.29     |
| G       | 4       | 8              | 67.70–89.66  | 16.45–22.17 | 3.87–5.37   | 1,042–1,487  | 1,391–1,962       | 1.49–2.07     |
| H       | 1       | 4              | 40.24–47.36  | 28.55–29.15 | 0.42–0.43   | 7,785–7,949  | 9,300–9,488       | 9.33–9.53     |
| H       | 2       | 4              | 21.21–41.36  | 27.02–35.61 | 0.40–0.52   | 6,513–8,850  | 7,597–10,032      | 7.64–10.07    |
| H       | 4       | 4              | 44.41–45.06  | 28.49–41.65 | 0.42–0.61   | 5,580–8,128  | 6,499–9,504       | 6.53–9.55     |

Sequential workflow completion averaged 13.86, 18.87 and 16.30 runs/s at one, two and four
workers respectively. For H, the quieter comparisons are more useful because the final
four-worker trials varied from 28.49 to 41.65 claims/s under overlapping host load.

The final sampler observed peaks of 21 PostgreSQL connections, 10 active DB sessions and seven
advisory waiters. Peak API RSS was 167.16 MiB and peak aggregate worker RSS was 579.42 MiB.
Maximum measured CPU per scenario was 0.82 API CPU-seconds and 10.82 aggregate worker
CPU-seconds. The ready queue and event cursor retained the same plan shapes at 0.268 and
0.426 ms respectively in the final matrix.
