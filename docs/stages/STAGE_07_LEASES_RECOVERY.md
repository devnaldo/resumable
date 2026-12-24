# Stage 7 — Leases, Fencing, Retries, and Crash Recovery

- **Date:** 2026-12-08
- **Status:** Implemented and verified; committed locally. Audit 03 was interrupted, its four findings were remediated, and final Audit 03 acceptance is deferred to the release audit by owner decision
- **Owner:** Kartik Mohan
- **Stage 6 commit:** `ec4b2c4 feat(worker): implement concurrent PostgreSQL-backed task processing`
- **Next checkpoint:** Stage 8 — LLM provider integration

## Objective

Make durable execution reliable across worker crashes: time-bounded leases, heartbeats, stale
worker fencing, retry policies with persisted backoff, lease-expiry recovery, run reconciliation,
safe unknown-outcome handling, and deterministic chaos tests using real PostgreSQL and child
processes.

## Implementation

### Schema

Migration `0008_add_task_effect_safety` persists `tasks.effect_safety`
(pure/idempotent/non-idempotent/unknown) before execution so lease recovery can avoid retrying unsafe
external effects.

Migration `0009_harden_execution_invariants` adds `task_attempts.effect_started_at` and the
immutable per-attempt `effect_safety` class, conservative legacy-running-attempt backfill, `tasks_attempt_count_within_limit`, an
`(attempt_id, task_id, run_id, workspace_id)` event foreign key, a claim-ordered ready index, and
triggers for run/task transition legality, terminal immutability, immutable identity/input,
monotonic attempt counts, and immutable attempt identity/admission.

### Leases and fencing

- Attempt rows have monotonic identity fence tokens, worker IDs, `lease_expires_at`, and heartbeat
  timestamps.
- Lease/retry/completion decisions use PostgreSQL `clock_timestamp()`.
- Completion/failure require current attempt, fence, worker, running state, task current-attempt
  pointer, and a live lease.
- One running attempt per task is enforced by a partial unique index.
- `TaskRunner` heartbeats at lease/3; one transient heartbeat error is tolerated, sustained failure
  aborts execution. Shutdown/lease loss leaves the attempt recoverable.

### Retries

- Node retry metadata is persisted as `max_attempts`/`backoff_seconds`.
- Retryable failure → attempt failed, task `retry_wait`, persisted `next_attempt_at` with exponential
  backoff + bounded jitter; run stays running.
- Permanent/exhausted → task failed, siblings cancelled, run failed.
- Cancellation prevents retries.
- Attempt history and retry counters survive restarts.

### Recovery and reconciliation

- `recoverExpiredAttempts(batch)` locks run → attempt → task, rechecks expired/running state, closes
  the attempt `expired`, then retries (budget), cancels, or fails.
- Concurrent recovery processes serialize on the run lock; only one expires an attempt.
- `reconcileRuns(batch)` finalizes runs left with no active tasks.
- Workers run both periodically with bounded batches.

### Unknown outcomes and external effects

- Unknown mode produces task `unknown_outcome` and run `needs_attention`; no automatic retry.
- Executor effect safety is persisted on tasks (migration 0008) before execution. Lease recovery
  does not retry `non_idempotent`/`unknown` effects; it requires intervention.
- Executor context carries a stable logical idempotency key (`runId:taskId`) and a per-attempt key.
- At-least-once execution is intended; exactly-once external effects are not claimed.

## Chaos tests

| Scenario                            | Result                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Retryable failure then success      | Attempt 1 failed, persisted retry, attempt 2 succeeded.                                               |
| Backoff before next attempt         | Immediate claim rejected until `next_attempt_at` due.                                                 |
| Retry exhaustion                    | Task/run failed after max attempts.                                                                   |
| Permanent failure                   | No retry; one attempt.                                                                                |
| Expired lease recovery              | Attempt expired, task retried, run succeeded; attempts `expired`+`succeeded`.                         |
| Stale completion after reassignment | Old completion rejected; replacement succeeded.                                                       |
| Concurrent recovery processes       | Two recoveries processed two attempts exactly once.                                                   |
| Cancellation during recovery        | Task/run cancelled; no retry.                                                                         |
| Unknown outcome                     | `needs_attention`; recovery did not retry.                                                            |
| Run reconciliation                  | All-terminal run finalized with durable output.                                                       |
| Store restart                       | Completed upstream output preserved; run completed after restart.                                     |
| Real worker crash                   | SIGKILL during task; second worker expired the lease, retried, and preserved completed task A output. |
| Database connection loss            | Worker loop logged a safe error, survived, and stopped cleanly.                                       |

## Invariants verified

1. Runs reference exact immutable versions.
2. Task readiness follows dependency success.
3. State transitions obey state machines; terminal states cannot reopen.
4. Only the current attempt/fence/worker/lease owner commits.
5. Expired/superseded workers cannot overwrite newer results.
6. State and events are transactionally consistent.
7. Retries preserve attempt history/counters/times.
8. Recovery preserves completed outputs.
9. Unknown unsafe outcomes are not blindly retried.
10. Workspace isolation applies to execution storage/API.
11. Resource usage is bounded by configuration/limits.
12. Cancellation/failure terminate runs or leave an explicit needs-attention path.

## Tests

| Suite     |  Files |   Tests |
| --------- | -----: | ------: |
| Engine    |      4 |      58 |
| Database  |      5 |      39 |
| Execution |      4 |      43 |
| Worker    |      3 |       5 |
| API       |     14 |      78 |
| **Total** | **30** | **223** |

## Commands

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @resumable/execution test
corepack pnpm --filter @resumable/worker test
corepack pnpm format
corepack pnpm verify
corepack pnpm audit --prod
docker compose config --quiet
```

## Guarantees and non-guarantees

Verified: fenced ownership, lease expiry recovery/reassignment, stale completion rejection, persisted
retries/backoff/exhaustion, concurrent recovery safety, cancellation interaction, unknown-outcome
non-retry, completed-output durability, worker crash recovery, and worker-loop survival on DB loss.

Not claimed: exactly-once external effects, stopping old workers' external calls, throughput/fairness,
live mid-query database reconnection, or operator unknown-outcome resolution.

## Audit 03 recovery

Audit 03 was interrupted after reporting four material defects. The working tree contained partial
Codex changes including migration 0009, admission/effect-safety runtime work, cancellation evidence,
and adversarial tests. Those changes were inspected, preserved, completed, and verified by the
orchestrator. This is not an independent Audit 03 completion; final Audit 03 acceptance is deferred
to the release audit by owner decision.

### Reproduced defects and fixes

1. **No durable fenced admission before external execution.** `recordEffectSafety` now persists the
   executor effect safety and `task_attempts.effect_started_at` in a fenced transaction
   (attempt/fence/worker/current-attempt/live-lease/run checks), appends `effect_admitted`, and only
   then invokes the executor. A regression reads the attempt from inside the executor and observes a
   committed admission timestamp.
2. **Cancellation could erase uncertain-effect evidence.** Admission and cancellation share the run
   row as a linearization point. Cancellation before admission refuses execution; admission before
   cancellation is durable. Cancellation appends `run_cancel_requested` with `unsafeInFlight` and
   `unsafe_effect_in_flight` events. Failure, crash, or lease expiry after admission moves unsafe
   effects to `unknown_outcome`/`needs_attention`; a completed effect is recorded and the run
   finalizes `cancelled`.
3. **Normalized input budget bypass.** The original limit was checked before defaults were applied.
   Validation now checks both submitted and normalized input. The exact 68,015-byte reproduction
   (34,000-byte default + 34,000-byte provided value + JSON overhead) is rejected.
4. **JSONB-unstorable output accepted.** Runtime validation now rejects NUL/lone surrogates,
   non-finite numbers, bigint/functions/symbols/undefined, accessors, non-plain objects, excessive
   depth/size, and exponent expansion beyond PostgreSQL decimal text limits. Accepted outputs are
   cloned before persistence. Database tests demonstrate raw JSONB rejection codes `22P05`/`22P02`.

### Additional Audit 03 hardening

- Cancellation evidence preserves the original failure code and adds `unknownOutcome: true`.
- Worker IDs reject NUL/lone surrogates before they reach PostgreSQL text/logs.
- Collection run responses omit `input`/`output`/`error`; detail responses retain them.
- Worker shutdown hard-exit timer has a grace period above the cooperative deadline.
- Engine output validation clones the accepted value to avoid validation-to-persistence mutation.

## Independent review

A read-only reliability review found four medium and several low issues. All material findings were
resolved:

- **Heartbeat kept renewing after timeout.** Timeout now clears the heartbeat and the heartbeat
  skips renewal once aborted, so a non-cooperative executor's lease can expire and recovery can run.
- **Ambiguous non-idempotent effects were retried.** Timeout/executor exceptions for
  `non_idempotent`/`unknown` effects now map to `unknown_outcome`/`needs_attention`.
- **Effect safety was not persisted for recovery.** Migration 0008 adds `tasks.effect_safety`;
  TaskRunner persists it before execution; lease recovery does not retry non-idempotent/unknown
  effects.
- **The logical idempotency key changed every attempt.** Executor context now carries a stable
  `runId:taskId` logical key plus a per-attempt key.
- **A slot could execute after shutdown began.** The slot rechecks the abort signal after claim and
  leaves the attempt for recovery.
- **Cancellation/unknown precedence and task state were inconsistent.** Cancellation marks a failed
  attempt's task `cancelled`; unknown outcome takes precedence over cancellation to force attention.
- **Recovery batch stopped on one poison item.** Per-candidate/run errors are reported through a
  callback while the rest of the batch continues.
- **Reconciliation could report a no-op.** `finalizeRun` returns whether it changed state.
- **Documentation/test gaps.** Counts and outage wording were corrected; crash test now asserts task
  and run outputs; restart durability is scoped to a fresh store instance.

## Problems and resolutions

1. **Retry state initially absent.** Stage 7 added retry scheduling/exhaustion and persisted backoff.
2. **Graceful shutdown initially failed runs.** Shutdown/lease-loss aborts now skip completion and
   leave attempts recoverable.
3. **Recovery needed deterministic lease expiry.** Tests expire leases with PostgreSQL
   `clock_timestamp()` rather than arbitrary sleeps where possible.
4. **Real worker crash required process termination.** The chaos test kills a worker with SIGKILL,
   starts a replacement, and verifies the lease was recovered and completed output preserved.
5. **Effect safety needed durable storage before external execution.** Migrations 0008/0009 and
   fenced admission close the crash-before-completion gap; admission failures now propagate to the
   worker's error log instead of being hidden as a rejected completion.

## Limitations

- At-least-once external execution; no exactly-once guarantee.
- Fencing only protects DB state.
- Run recovery/finalization serializes per run; no throughput benchmark.
- Backoff cap 300s; retry policy is node-level.
- Unknown-outcome resolution/operator UI is deferred.
- Database outage evidence covers live worker-loop survival, a stopped worker, PostgreSQL restart,
  and a fresh client on the new mapped port. Live mid-query reconnection is not proven.
- Heartbeat update churn; no separate lease table.
- Executors that block the Node event loop can delay heartbeats. Fencing still protects database
  writes, but external effects may duplicate under at-least-once semantics.

## Related documents

- [ADR 0009: Leases, Fencing, Retries, and Recovery](../adr/0009-leases-fencing-retries-recovery.md)
- [ADR 0010: Executor Admission and Data Boundaries](../adr/0010-executor-admission-and-data-boundaries.md)
- [Development journey](../engineering/DEVELOPMENT_JOURNEY.md)
- [Testing reference](../engineering/TESTING_REFERENCE.md)
- [Database reference](../engineering/DATABASE_REFERENCE.md)
- [Stage 6 checkpoint](STAGE_06_DISTRIBUTED_WORKERS.md)
