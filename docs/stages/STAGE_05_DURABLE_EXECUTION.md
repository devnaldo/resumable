# Stage 5 — Core Durable Execution Engine

- **Date:** 2026-12-08
- **Status:** Implemented, verified, and internally reviewed
- **Owner:** Kartik Mohan
- **Stage 4 commit:** `d31cd8a feat(workflows): implement immutable workflow definitions and DAG validation`
- **Next checkpoint:** Stage 6 — distributed workers and PostgreSQL queue

## Objective

Add explicit durable run/task/attempt state machines, transactional task materialization and scheduling, deterministic built-in executors, append-only event history, idempotent run creation, cancellation, and authenticated run APIs without implementing the separate worker process, leases/recovery (Stage 7), real AI, or frontend.

## Schema

Migration `0007_create_execution_tables` adds:

| Table                  | Purpose / key constraints                                                                                                                        |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `workflow_runs`        | Exact workflow version, workspace, input/output/error, status, timestamps; composite tenancy FKs; terminal-reopen trigger.                       |
| `run_idempotency_keys` | PK `(workspace_id, idempotency_key)`, request hash, existing run; durable duplicate-run handling.                                                |
| `tasks`                | One row per node/run, status, attempt count, max attempts/backoff, next attempt time, current attempt, outputs/error; partial ready-queue index. |
| `task_dependencies`    | Composite task/run/workspace PK and FKs; self-edge check; dependent index.                                                                       |
| `task_attempts`        | Attempt history, identity `fence_token`, worker, state, lease/heartbeat, result/error; one running attempt per task; lease index.                |
| `execution_events`     | Append-only identity log with run/task/attempt linkage and payload size check.                                                                   |

API keys accept `runs:read` and `runs:write` in addition to workflow scopes.

## State machines

Run: `running → succeeded | failed | cancel_requested | needs_attention`; `cancel_requested → cancelled | failed`; terminal states cannot reopen.

Task: `pending → ready → running → succeeded | retry_wait | failed | cancelled | unknown_outcome`; `retry_wait → ready`; terminal states cannot reopen.

Attempt: `running → succeeded | failed | expired | cancelled | unknown_outcome`; terminal attempts cannot change state.

Attempts are fenced by a monotonic identity token, worker ID, task current-attempt pointer, running state, and a live lease.

## Scheduling and execution

- Run creation authorizes inside the transaction, resolves the exact immutable version, validates runtime input, inserts the run, materializes tasks/dependencies in topological order, marks roots ready, and appends events.
- Claims lock the run `FOR SHARE` and one ready task `FOR UPDATE SKIP LOCKED`, insert a fenced attempt/lease, mark the task running, and commit before execution.
- Completion locks the run `FOR UPDATE`, verifies attempt/fence/lease/task ownership, records state + event atomically, schedules newly satisfied dependents, and finalizes the run.
- Concurrent upstream completions serialize on the run lock; a fan-in task becomes ready exactly once.
- Failure marks the task/run failed, cancels non-terminal work, and records events.
- Cancellation cancels pending/ready/retry work; an in-flight attempt may finish durably; the run becomes cancelled when no active attempts remain.
- Idempotency keys make duplicate run requests return the original run or conflict on a changed request hash.

## Built-in executors

| Node             | Deterministic behavior                                                               |
| ---------------- | ------------------------------------------------------------------------------------ |
| `llm`            | Simulated object with model/prompt/inputs/attempt.                                   |
| `tool`           | Simulated object, or `__simulate__` success/delay/retryable/permanent/unknown modes. |
| `agent`          | Simulated agent object.                                                              |
| `human_approval` | Simulated auto-approval.                                                             |
| `transform`      | Descriptive object; passes through an input matching an output name.                 |

Runtime inputs, references, and outputs are validated. No arbitrary code or real provider is executed.

## API

| Method | Path                                                             | Scope        |
| ------ | ---------------------------------------------------------------- | ------------ |
| `POST` | `/api/v1/workspaces/:workspaceId/workflows/:workflowId/runs`     | `runs:write` |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs?limit&offset`              | `runs:read`  |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId`                    | `runs:read`  |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/tasks`              | `runs:read`  |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/tasks/:taskId`      | `runs:read`  |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/events?after&limit` | `runs:read`  |
| `POST` | `/api/v1/workspaces/:workspaceId/runs/:runId/cancel`             | `runs:write` |

Start body: `{ version?, input?, idempotencyKey? }`. Run creation returns `201` when created and `200` for an identical idempotent retry. Authorization is rechecked inside create/cancel transactions. All reads filter by workspace.

## Tests

| Suite     |  Files |   Tests |
| --------- | -----: | ------: |
| Engine    |      4 |      55 |
| Database  |      5 |      34 |
| Execution |      1 |      10 |
| API       |     14 |      78 |
| **Total** | **24** | **181** |

Key coverage:

- linear, parallel/fan-out/fan-in, deterministic readiness;
- concurrent upstream completion schedules fan-in once;
- invalid input/output and illegal transitions;
- duplicate run requests and transaction rollback;
- failure propagation and cancellation races;
- duplicate claims/stale completion rejection;
- execution event/state atomicity and append-only triggers;
- cross-workspace run/version/task relationships;
- HTTP run queries, idempotency, pagination, API-key scopes;
- existing auth/workspace/workflow/readiness/shutdown regressions.

## Commands

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @resumable/engine test
corepack pnpm --filter @resumable/database test
corepack pnpm --filter @resumable/execution test
corepack pnpm --filter @resumable/api test
corepack pnpm format
corepack pnpm verify
corepack pnpm audit --prod
docker compose config --quiet
```

## Guarantees and non-guarantees

Verified:

- every run references an exact immutable workflow version;
- task readiness follows the dependency policy;
- state transitions obey the defined machines;
- state and events commit together;
- a task attempt is fenced uniquely and duplicate completion is rejected;
- completed task outputs remain durable;
- workspace isolation applies to execution storage/API;
- failed/cancelled runs reach terminal states;
- run creation idempotency is transactional.

Not yet implemented/claimed:

- separate worker process and multi-process claiming (Stage 6);
- heartbeat, lease recovery, retries, crash recovery (Stage 7);
- exactly-once external effects;
- real AI/tool execution;
- throughput, fairness, or production-scale guarantees.

## Independent review

A read-only transaction/concurrency review found two medium and several low issues; all material
findings were resolved:

- **Medium — cancelled sibling attempts stayed running.** Failure/unknown-outcome cancellation now
  closes each running sibling attempt as `cancelled`, clears `current_attempt_id`, and appends an
  `attempt_cancelled` event. A regression covers one failing task with a concurrent running sibling.
- **Medium — lease expiry could wedge a run because the runtime never renewed.** `TaskRunner` now
  heartbeats the attempt lease while executing; lease loss aborts the execution signal. A regression
  uses a 100 ms lease with a 250 ms task and verifies completion.
- **Low — bigint event cursor overflow returned 500.** The cursor now rejects values above
  `9223372036854775807` as 400.
- **Low — idempotency stored raw request JSON.** The API now stores a SHA-256 fingerprint and the
  database enforces 64-hex format.
- **Low — non-JSON runtime values could pass validation or throw.** Runtime input/output validation
  now rejects non-finite numbers, bigint, functions, symbols, circular values, and reserved keys.
- **Low — current attempt was not bound to its task.** The migration now uses a composite FK
  `(current_attempt_id, task_id, run_id, workspace_id)` with `ON DELETE SET NULL` on the current
  attempt only.
- **Low — missing executor type left a claimed attempt running.** Runtime lookup now completes a
  non-retryable `EXECUTOR_NOT_FOUND` failure.

The review found no material defect in composite tenancy FKs, idempotent concurrent creation,
dependency scheduling, fan-in exactly-once behavior, claim/fence checks, lock ordering/deadlock
behavior, cancellation/completion races, pagination/scope authorization, or bounded resource limits.

## Problems and resolutions

1. **Workspace seed constraint trigger required owner at commit.** Test seeding creates workspace + membership in one transaction.
2. **Empty dependency arrays generated invalid `IN ()`.** Upstream-output lookup skips the query when dependencies are empty.
3. **Global test drains claimed tasks from other runs.** Claims accept an optional run ID for deterministic test scoping.
4. **Lease/next-attempt time initially used transaction-frozen `now()`.** Replaced with `clock_timestamp()` after PostgreSQL research; this is essential for Stage 7.
5. **Terminal `needs_attention` was not included in all terminal checks.** All completion/cancel paths now use the terminal status set.

## Limitations

- No worker process yet; Stage 5 tests drive tasks through the shared runtime.
- No heartbeat/recovery/retry scheduling yet.
- `needs_attention` has no operator-resolution endpoint.
- Run finalization serializes per run; throughput is not benchmarked.
- Built-in executors are deterministic simulations.
- No real external side effects/providers.
