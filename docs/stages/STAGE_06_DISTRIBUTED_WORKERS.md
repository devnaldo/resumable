# Stage 6 — Distributed Workers and PostgreSQL Task Queue

- **Date:** 2026-12-08
- **Status:** Implemented, verified, and internally reviewed
- **Owner:** Kartik Mohan
- **Stage 5 commit:** `fc077a5 feat(engine): implement durable workflow execution and scheduling`
- **Next checkpoint:** Stage 7 — leases, fencing, retries, and crash recovery

## Objective

Add independent worker processes that claim ready tasks through PostgreSQL, execute with bounded
concurrency, renew leases while running, report fenced completion/failure, poll with backoff/jitter,
and shut down gracefully without holding transactions during execution.

## Worker process

`apps/worker` is a separate executable:

```text
apps/worker/src/
├── config.ts   # worker env schema + defaults
├── logger.ts   # structured safe worker logs
└── main.ts     # pool, store, runtime, signals, hard shutdown deadline
```

Default config: concurrency 4, lease 30s, poll 500ms, max poll 5s, shutdown deadline 15s. Worker ID
defaults to host/pid/random suffix. All database settings reuse the shared database schema.

## Runtime

`WorkerRuntime` starts `concurrency` slots. Each slot:

1. claims one ready/retry task with `FOR SHARE` run + `FOR UPDATE SKIP LOCKED` task;
2. executes through `TaskRunner` with no transaction open;
3. renews the attempt lease while executing;
4. completes/fails with attempt/fence/worker/lease/task checks;
5. polls with exponential backoff + bounded jitter when no task is claimable.

A zero-row claim is ambiguous (empty or locked), so slots keep polling. PostgreSQL provides no FIFO
or fairness guarantee; the ready index is ordered by next-attempt time and worker backoff prevents a
tight loop. No fairness/throughput claim is made.

## Shutdown

- SIGTERM/SIGINT stop new claims.
- Cooperative in-flight executions receive an AbortSignal.
- Slots are given a bounded shutdown deadline.
- The pool is closed; a hard process timer prevents indefinite `pool.end()`.
- Leases left by hard exits expire for Stage 7 recovery.

## Completeness

Implemented: separate process, atomic claims, worker/attempt identity, configurable concurrency,
bounded polling/jitter, retry-ready queue index, graceful shutdown, executor registry, typed task
contracts, input resolution, deadlines/AbortSignal, output validation, fenced completion/failure,
safe structured logging, multi-process tests.

Deferred: lease recovery, retry scheduling/exhaustion, crash-recovery chaos, operator unknown-outcome
resolution (Stage 7); real AI/tool providers; throughput benchmarks.

## Tests

| Suite                       |  Files |   Tests |
| --------------------------- | -----: | ------: |
| Engine                      |      4 |      56 |
| Database                    |      5 |      35 |
| Execution (store + workers) |      2 |      15 |
| Worker process              |      1 |       1 |
| API                         |     14 |      78 |
| **Total**                   | **26** | **185** |

Stage 6 coverage:

- two in-process worker runtimes executing a fan-in run;
- one attempt per task and fan-in under contention;
- worker concurrency limit of one;
- graceful shutdown/started/stopped events;
- two sequential real worker child processes against PostgreSQL, each completing a six-task run
  with exactly six attempts;
- SIGTERM cleanup;
- all Stage 5 execution and prior auth/workflow/readiness regressions.

## Commands

```bash
corepack pnpm --filter @resumable/execution test
corepack pnpm --filter @resumable/worker test
corepack pnpm format
corepack pnpm verify
corepack pnpm audit --prod
docker compose config --quiet
```

## Guarantees and limitations

Verified: independent processes claim different tasks; one running attempt per task; fenced
completion; no transaction during execution; bounded concurrency/polling; graceful signal shutdown.

Not claimed: FIFO/fairness, throughput, exactly-once external effects, forced termination of
non-cooperative work, or recovery/retry after crashes (Stage 7).

## Problems and resolutions

1. **Worker child startup failed config validation.** Test used poll 25ms and max 100ms below schema
   minimums; corrected to valid bounds.
2. **Worker process logging hid the startup cause.** Child test captures stdout/stderr; startup
   failures log only safe metadata, so config bounds were corrected directly.
3. **Lease renewal was missing in Stage 5 runtime.** Stage 6 runtime now heartbeats while executing
   and aborts on lease loss.

## Independent review

A read-only worker/queue review found one high and several medium/low issues. All material findings were
resolved:

- **High — graceful shutdown committed a failed run.** Shutdown/lease-loss aborts now leave the
  attempt running and recoverable instead of calling `completeFailure`; a shutdown-during-execution
  test verifies the run/attempt remain recoverable.
- **Medium — abort-listener leak in poll sleep.** The sleep helper removes its abort listener on the
  normal timer path.
- **Medium — shutdown deadline timer kept the process alive.** The timer is unref'd and cleared after
  slots settle; child processes now exit within a sub-deadline and assert code 0.
- **Medium-low — `claimed` logged after execution.** The worker logs at claim time before executing.
- **Low — error backoff never advanced.** Error paths now increase the poll attempt/backoff.
- **Low — one heartbeat hiccup killed a task.** One transient renewal error is tolerated; a second
  sustained failure aborts. Shutdown/lease-loss reasons are preserved.
- **Low — stop before run was ignored.** Runtime records a stop request and refuses to start.
- **Low — config cross-field/logging gaps.** Max poll < base poll and concurrency > pool max are
  rejected; startup config failures log safe field names only.
- **Low — child-process test gaps.** It now asserts SIGTERM exit code 0, clears timers, and verifies
  attempts were claimed by two distinct process prefixes.

The review found no defect in atomic claims, duplicate processing, fencing completion, concurrency
slot bounds, polling caps, no-transaction execution, unhandled rejection paths, safe logs, pool
lifecycle, or child cleanup.
