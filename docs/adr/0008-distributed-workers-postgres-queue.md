# ADR 0008: Distributed Workers and the PostgreSQL Task Queue

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 6

## Context

Stage 5 added durable execution state, transactional scheduling, fenced attempts, retries metadata,
and a shared task runtime. Stage 6 must add independent worker processes that claim work through
PostgreSQL, execute within bounded concurrency, report results safely, and shut down without holding
transactions or losing recoverability.

PostgreSQL remains the authoritative queue. No Redis, BullMQ, Kafka, Kubernetes, or external
orchestrator is introduced.

## Decisions

### 1. Separate `apps/worker` executable

`apps/worker` is a standalone Node process. It owns configuration, lifecycle, signals, safe logging,
and a database pool. Execution logic remains in `@resumable/execution`; node validation/executors
remain in `@resumable/engine`. The API does not execute tasks.

### 2. Claim with one short transaction, execute with none open

Each worker slot calls `ExecutionStore.claimTask`:

- lock run `FOR SHARE`;
- lock one ready/retry task `FOR UPDATE SKIP LOCKED`;
- insert a fenced attempt with lease;
- mark task running and append an event;
- commit.

No transaction remains open during execution. `SKIP LOCKED` is a lock-acquisition rule, not a
durability guarantee; the committed attempt/state row is the durable claim.

### 3. Bounded concurrency slots and polling backoff

`WorkerRuntime` starts `WORKER_CONCURRENCY` independent claim/execute slots. Empty claims use
exponential backoff with bounded jitter; a successful claim resets the delay. A zero-row claim is
treated as "possibly empty or locked", so workers keep polling.

Indexes support `(status, next_attempt_at, created_at, id)` for ready/retry work and
`(lease_expires_at, id)` for recovery. PostgreSQL does not promise FIFO/fairness; the ordering and
backoff reduce hot-row monopolization but no fairness guarantee is claimed.

### 4. Fenced completion and lease renewal

Attempts have identity fence tokens. `TaskRunner` heartbeats the attempt lease while executing;
lease loss aborts the cooperative AbortSignal. Completion/failure still requires attempt/fence/
worker/task-current-attempt/running-state/live-lease checks. A stale worker cannot commit after a
replacement attempt takes ownership.

Fencing protects database writes, not external calls. Exactly-once external effects are not claimed.

### 5. Cooperative execution and shutdown

Executors receive an AbortSignal and may cooperate with timeouts/shutdown. Non-cooperative
operations cannot be forcibly stopped from inside the process; the worker stops claiming, waits a
bounded grace period, and leaves expired leases for recovery.

Shutdown sequence: stop claiming, abort in-flight cooperative work, await slots up to the configured
deadline, close the pool, then exit. A hard process deadline prevents a hung `pool.end()` from
leaving the process alive forever.

### 6. Worker configuration and safe logging

Environment: worker ID, concurrency 1–32, lease 1s–300s, poll interval 50ms–10s, max poll 0.5s–60s,
shutdown deadline 1s–60s, plus the shared database environment. Defaults are conservative.

Worker logs are structured JSON with worker/run/task/attempt IDs, event type, and safe error
name/code only. Outputs, inputs, credentials, and connection strings are not logged. Idle logs are
debug-level.

### 7. Verification shape

- In-process multi-worker tests cover two runtimes, fan-in, duplicate claims, concurrency limit,
  and graceful shutdown.
- A real child-process test runs two independent worker executables sequentially against PostgreSQL,
  each completing a six-task run with one attempt per task and exiting on SIGTERM. Concurrent
  two-worker claims are covered by the in-process runtime tests.

## Independent review fixes

The review found and fixed shutdown commits that failed runs, poll-listener/timer leaks, claim-time
logging, error-backoff advancement, transient heartbeat tolerance, early-stop handling, config
cross-field validation/safe field reporting, and child-process shutdown/worker-distribution
assertions. Shutdown-aborted attempts now remain recoverable.

## Consequences

### Positive

- Multiple independent processes claim different tasks safely.
- No long-lived transaction or pool connection is held during execution.
- Fenced attempts prevent stale database completion.
- Bounded concurrency, polling, and shutdown protect resources.
- Worker logs are safe and useful.
- Worker reuses the exact Stage 5 execution semantics.

### Negative and limiting

- PostgreSQL queue throughput/fairness are not benchmarked.
- Polling adds latency; no LISTEN/NOTIFY optimization is implemented.
- Cooperative cancellation cannot stop non-cooperative external calls.
- Lease recovery and retry scheduling remain Stage 7.
- Exactly-once external effects are not provided.

## Rejected alternatives

- Redis/BullMQ/Kafka: second stateful system without measured need.
- Claiming and executing inside one long transaction: unsafe resource/lock behavior.
- Assuming SKIP LOCKED guarantees processing or fairness: false.
- API-process execution: couples availability and prevents independent scaling.
- Unbounded worker concurrency: connection/lock exhaustion.
- Logging task inputs/outputs: credential/data leakage risk.
