# ADR 0007: Durable Execution State Machines, Scheduling, and PostgreSQL Queue Foundation

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 5

## Context

Stages 0–4 established HTTP, authentication, workspaces, immutable workflow definitions, and PostgreSQL. Stage 5 must add a framework-independent durable execution core with explicit state machines, transactional scheduling, append-only history, deterministic built-in executors, and run/task/attempt APIs.

PostgreSQL remains the authoritative state store and task queue. No Redis, BullMQ, Kafka, Kubernetes, or external orchestrator is introduced.

## Decisions

### 1. Current-state tables plus append-only events

Execution uses current-state rows plus an append-only event history, not full event sourcing:

- `workflow_runs`: exact workflow version, workspace, input/output/error, status, timestamps.
- `tasks`: one row per workflow node, status, attempts, retry metadata, output/error.
- `task_dependencies`: composite-FK edges to tasks in the same run/workspace.
- `task_attempts`: one row per claim/retry with worker identity, lease, state, result/error.
- `execution_events`: append-only, identity-ordered run/task/attempt history.
- `run_idempotency_keys`: `(workspace_id, key)` durable dedupe with request hash.

State and corresponding events are written in the same transaction. Events reject direct `UPDATE`/`DELETE`/`TRUNCATE`; cascaded parent deletion is the only allowed delete path.

### 2. Explicit run state machine

```mermaid
stateDiagram-v2
  [*] --> running: run created + tasks materialized
  running --> succeeded: all tasks succeeded
  running --> failed: task fails permanently
  running --> cancel_requested: cancellation API
  running --> needs_attention: unsafe unknown outcome
  cancel_requested --> cancelled: no active attempts
  cancel_requested --> failed: unrecoverable execution error
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
  needs_attention --> [*]: operator intervention deferred
```

Terminal states (`succeeded`, `failed`, `cancelled`, `needs_attention`) cannot reopen. A database trigger enforces this.

### 3. Explicit task and attempt state machines

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> ready: dependencies succeeded
  ready --> running: claim
  running --> succeeded: fenced completion
  running --> retry_wait: retryable failure (Stage 7)
  running --> failed: permanent/exhausted failure
  running --> cancelled: cancellation wins
  running --> unknown_outcome: unsafe external outcome
  retry_wait --> ready: next attempt due
  pending --> cancelled
  ready --> cancelled
  retry_wait --> cancelled
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
  unknown_outcome --> [*]
```

Attempts move from `running` to exactly one terminal state (`succeeded`, `failed`, `expired`, `cancelled`, `unknown_outcome`) and cannot reopen.

### 4. Transaction and lock ordering

Global lock order is **run → task → attempt**. Current state and events are updated in one short transaction.

- **Run creation:** authorize inside transaction, resolve exact immutable version, validate runtime input, insert run, materialize all tasks/edges in topological order, mark roots ready, append events.
- **Claim:** lock run `FOR SHARE` to allow parallel claims but block terminal/cancellation writes, then lock one ready/retry task `FOR UPDATE SKIP LOCKED`, insert a fenced attempt, mark task running, commit. No transaction remains open during execution.
- **Completion/failure/cancellation/recovery:** lock run `FOR UPDATE`, then task/attempt. This serializes run finalization and dependent scheduling.
- **Heartbeat (Stage 6/7):** touches only the attempt row and never waits on a run lock.

`SKIP LOCKED` is only a lock-acquisition rule. Durability comes from the committed task/attempt state update, not the lock itself.

### 5. Fencing and lease foundation

Each attempt gets a globally monotonic `fence_token` from a PostgreSQL identity column. A completion must match attempt ID, fence token, worker ID, task current-attempt ID, running state, and an unexpired lease. A partial unique index permits at most one running attempt per task.

Lease/retry decisions use PostgreSQL `clock_timestamp()`, not transaction-frozen `now()`. This foundation is used by Stage 6 workers and Stage 7 recovery.

### 6. Deterministic built-in executors

`@resumable/engine` owns state transitions, runtime input/output validation, reference resolution, retry delay, and built-in executors. No arbitrary user code or real AI provider exists.

Built-ins: simulated LLM, tool, agent, auto-approved human approval, and descriptive transform. A `__simulate__` tool provides deterministic success, retryable/permanent failure, unknown-outcome, and delay modes for tests. The executor contract carries effect-safety metadata for future external integrations.

### 7. Idempotent run creation

`(workspace_id, idempotency_key)` is unique with a request hash. Same key + same hash returns the existing run; same key + different hash returns a conflict. Run creation and task materialization are one transaction, so a failed request leaves no partial run.

### 8. Bounded API pagination and tenant isolation

Run listing uses `limit` 1–100 and offset, events use keyset pagination (`after` event ID) with limit 1–200. API keys gain `runs:read`/`runs:write`. Authorization is rechecked inside run creation/cancellation transactions. Run/task/event queries always filter by workspace.

### 9. Integration shape

`@resumable/execution` depends only on `@resumable/database` and `@resumable/engine`. The API uses it for run creation/query/cancel. Stage 6 adds a separate worker process using the same claim/execute/completion store methods.

## Consequences

### Positive

- Explicit, tested state machines and terminal-state protection.
- Transactional run creation/materialization and event consistency.
- Exact immutable version references and database-level workspace isolation.
- Fenced attempt rows with leases and one-running-attempt enforcement.
- Deterministic end-to-end execution without AI providers.
- No transaction held during task execution.

### Negative and limiting

- Run completion/finalization serializes per run.
- Stage 5 has no worker process, heartbeat, recovery, or retry scheduling yet.
- `needs_attention` has no operator-resolution API in this batch.
- Built-in executors are simulated, not real AI/tool integrations.
- PostgreSQL queue fairness/throughput is not benchmarked or guaranteed.

## Rejected alternatives

- Redis/BullMQ/Kafka: second stateful system without measured need.
- Full event sourcing: unnecessary reconstruction complexity for V1.
- Holding a transaction during execution: blocks locks/vacuum and risks duplicate claims.
- `SKIP LOCKED` as a durability guarantee: locks vanish on crash; state must commit.
- Lease checks using `now()`: transaction-frozen; inaccurate under long transactions.
- Exactly-once external effects: impossible across DB and external systems.
- Retrying unknown non-idempotent outcomes automatically: unsafe; requires intervention.

## Independent review fixes

The review found and resolved: cancelled siblings leaving running attempts, missing lease renewal
during execution, bigint cursor overflow, unhashed idempotency fingerprints, non-JSON runtime values,
current-attempt task binding, and missing-executor failure handling. Regressions were added for each.

## Verification

Stage 5 verified with engine state/runtime tests, execution-store tests, execution schema invariants, and run HTTP tests against real PostgreSQL. Exact counts and commands are in the Stage 5 checkpoint.
