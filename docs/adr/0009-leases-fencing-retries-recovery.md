# ADR 0009: Leases, Fencing, Retries, and Crash Recovery

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 7

## Context

Stages 5–6 added durable execution state, fenced attempts, leases, a separate worker runtime, and
multi-process claiming. Stage 7 must make execution reliable across crashes: renew/expire leases,
recover abandoned attempts, retry safely, fence stale workers, preserve completed outputs, avoid
blind retries of unsafe external effects, and prove these properties with real PostgreSQL/process
chaos tests.

## Decisions

### 1. PostgreSQL clock and fencing are authoritative

- Lease deadlines, heartbeats, retry times, and completion guards use `clock_timestamp()`, never
  transaction-frozen `now()`.
- Every attempt has a monotonic identity `fence_token`.
- A completion/failure requires attempt ID, fence token, worker ID, task current-attempt pointer,
  `state='running'`, and a live lease.
- A partial unique index permits one running attempt per task.
- A stale worker's DB writes are rejected after a replacement attempt starts.

Fencing protects database state only; it cannot stop an old worker's external call.

### 2. Heartbeat and lease loss

`TaskRunner` renews the lease at one third of the lease window. One transient renewal error is
tolerated; a second sustained error aborts cooperative execution. A real `renewLease=false` aborts
immediately. Lease loss/shutdown does not commit a failure; the attempt remains running and is left
for recovery.

### 3. Retry policy

Node retry metadata (`maxAttempts`, `backoffSeconds`) is persisted on tasks. On a retryable failure:

- attempt is closed `failed` with error metadata;
- task becomes `retry_wait`;
- `next_attempt_at` is computed with PostgreSQL `clock_timestamp()` plus exponential backoff and
  bounded jitter;
- attempt history remains;
- the run stays running.

Permanent failures or exhausted retry budgets mark the task failed, cancel non-terminal siblings,
and fail the run. Cancellation prevents retry scheduling. Backoff is capped at 300 seconds in the
current implementation.

### 4. Recovery and reconciliation

`recoverExpiredAttempts(batch)` safely processes attempts whose lease has expired:

- lock run → attempt → task;
- recheck `state='running'` and expired lease;
- close the attempt `expired`, append event;
- if cancellation/terminal run: cancel the task/finalize cancellation;
- else retry if budget remains (persisted backoff), otherwise fail/cancel and fail the run.

Concurrent recovery processes serialize on the run lock and attempt state; only one closes an
attempt. Completed/succeeded attempts are never touched.

`reconcileRuns(batch)` finalizes a run with no pending/ready/running/retry tasks (idempotent repair
for interrupted finalization).

Workers run recovery/reconciliation periodically while serving task slots. Recovery is bounded by
batch size and does not hold a transaction while executing tasks.

### 5. Cancellation and unknown outcomes

Cancellation stops queued scheduling and lets in-flight attempts finish or be recovered. A run
finalizes cancelled when no active work remains. Cancellation cannot undo completed external effects.

Unknown outcomes are explicit: `tasks.state='unknown_outcome'`, `runs.state='needs_attention'`,
attempt state `unknown_outcome`. Recovery does not retry them. An operator reconciliation interface
is deferred; unknown non-idempotent effects must not be blindly repeated.

### 6. External side-effect contract

Executors expose `effectSafety`: `pure`, `idempotent`, `non_idempotent`, or `unknown`. Effect safety
is persisted on the task before execution (migration 0008). The execution context carries a stable
logical `idempotencyKey` (`runId:taskId`), a per-attempt key, fence token, and effect safety.
Lease recovery does not retry non-idempotent/unknown effects; it moves to `needs_attention`.

Resumable uses at-least-once execution with fenced state. Effectively-once is possible only when an
external provider honors an idempotency key or supports reconciliation. Exactly-once external effects
are not claimed. No real payment/email/external mutation integration is added in this batch.

### 7. Failure and retry state diagrams

```mermaid
stateDiagram-v2
  running --> retry_wait: retryable failure
  retry_wait --> running: next_attempt_at due + claim
  running --> failed: permanent/exhausted
  running --> unknown_outcome: ambiguous external result
  retry_wait --> cancelled: run cancellation
```

```mermaid
stateDiagram-v2
  state "running attempt" as R
  state "expired attempt" as E
  state "retry_wait task" as W
  R --> E: lease expires
  E --> W: recovery with budget
  E --> failed: recovery exhausted/cancelled
```

## Independent review fixes

The review found and fixed heartbeat renewal after timeout, ambiguous non-idempotent effect retries,
missing persisted effect safety, per-attempt-only idempotency keys, execution after shutdown began,
inconsistent cancellation/task state, poison-item recovery batching, no-op reconciliation counts,
and documentation/test gaps. Migration 0008 adds task effect safety.

## Consequences

### Positive

- Crashed workers no longer wedge tasks forever.
- Stale workers cannot overwrite replacement results.
- Retry counters/times survive worker restarts.
- Completed outputs are durable and are not re-executed.
- Unsafe unknown outcomes require attention rather than automatic repetition.
- Recovery is concurrency-safe and idempotent.
- Real child-process crash/lease-reassignment is tested.

### Negative and limiting

- At-least-once execution can duplicate external effects unless the executor/provider is idempotent.
- Fencing cannot stop external calls by an old worker.
- Recovery/finalization serializes per run; throughput is not benchmarked.
- Backoff is capped at 300s; no per-workflow retry policy beyond node metadata.
- Unknown-outcome operator resolution is deferred.
- Database outage evidence is closed-pool worker-loop survival plus a PostgreSQL restart with the worker stopped and a fresh client/reconnect; live mid-query reconnect is not proven.
- Heartbeats create tuple churn; no lease-table separation is implemented.

## Rejected alternatives

- Lease alone without fencing: stale workers could overwrite newer results.
- Fencing without leases: crashed owners would block forever.
- `now()` for lease checks: frozen within a transaction, accepts expired leases.
- In-memory retry counters/timers: lost on restart.
- Automatic retry of unknown non-idempotent effects: unsafe.
- Exactly-once claims: impossible across DB/external systems.
- Recovery without run/attempt locking: duplicate expiration/retry races.
- Holding a transaction during execution: resource/lock hazard.

## Verification

Stage 7 was verified with real PostgreSQL retry/recovery tests, concurrent recoveries, stale
completion rejection, cancellation during recovery, unknown outcomes, and a real child-process kill
where a second worker recovered the lease and preserved the first completed task's output. Audit 03
added durable admission, cancellation evidence, and JSONB data boundaries; see
[ADR 0010](0010-executor-admission-and-data-boundaries.md). Exact counts and commands are in the
Stage 7 checkpoint.
