# Audit 03 final review

Stage 15 independently reviewed execution from the Stage 14 baseline at `93f6641`. This record
follows the interrupted review and remediation preserved in the Stage 7 checkpoint.
[Stage 7 checkpoint](STAGE_07_LEASES_RECOVERY.md)

**Final verdict — Accepted for the local-first execution guarantees below.** The four original
findings have current regression coverage. The stale-dispatch finding discovered in Stage 15 has a
passing regression against real PostgreSQL.

## Finding and fix

**A03-05 (P2) — a slow admission acknowledgement could outlive the database lease.** The runtime
started its local lease timer after the admission transaction and optional tool budget reservation
returned. It assumed a fixed margin covered the acknowledgement delay. A disposable PostgreSQL
test delayed the transaction for 1.1 seconds after writing a fresh 1-second lease. The worker
invoked the fixture executor on receipt of the successful commit. PostgreSQL rejected the late
completion as `stale_attempt`, after the executor had already run.

`TaskRunner.executeClaim` now measures the first local lease window from before the admission
request. If admission and the optional reservation consume at least half of that conservative
window, it performs another fenced lease renewal before dispatch. The local watch also measures
from before the renewal starts. A rejected renewal or exhausted local window blocks the invocation.
The regression observes zero invocations, an expired original attempt, a higher replacement fence,
and one successful retry. Unsafe effects still require reconciliation when admission committed and
its execution cannot be established from durable records.
[Runtime](../../packages/execution/src/runtime.ts) · [PostgreSQL regression](../../packages/execution/test/execution.test.ts)

**A03-06 (P2) — transaction locks could survive a suspended but connected worker.** One full-gate
run left the fixture's run active past the recovery deadline. The test had observed committed
admission before the separate tool reservation completed, so a paused worker could leave PostgreSQL
waiting for the next statement inside an open transaction. The exact paused statement was unobserved.
A real PostgreSQL regression confirmed that `idle_in_transaction_session_timeout` releases locks
held by an idle worker connection. The worker sets the timeout to its lease duration, capped at
30 seconds. The process fixture now observes both admission and the committed reservation before
pausing the executor. [Worker bootstrap](../../apps/worker/src/main.ts) · [Database regression](../../packages/database/test/database.integration.test.ts)

## Evidence by invariant

| Invariant                                   | Evidence                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Admission and cancellation                  | A separate query inside a fixture executor observes committed `effect_started_at`. Cancellation before admission prevents invocation. Cancellation after unsafe admission records `unsafe_effect_in_flight`. Successful admitted work may finish during cancellation, and unknown unsafe work requires attention. |
| Acquisition, renewal and fencing            | Concurrent claimers produce one active attempt per task. Two independent worker processes claim distinct tasks. A long-running node survives lease renewals. Expired or reassigned claims cannot commit even when the original process survives and later resumes.                                                |
| Recovery, retries and exhaustion            | Independent processes exercise `SIGKILL` and `SIGSTOP`/`SIGCONT` during an admitted task. Completed upstream output survives. Two replacement workers contend over recovery after suspension. Separate tests assert persisted `next_attempt_at`, delayed eligibility and fail-on-exhaustion.                      |
| Completion, dependencies and events         | The success transaction records the attempt and task result and schedules ready dependents. Converging branches schedule their fan-in once in concurrent completion tests. Events and state commit with the same transaction.                                                                                     |
| Unsafe effects and operator resolution      | Crash/expiry after an admitted unsafe fixture effect persists `unknown_outcome` and `needs_attention`. Recovery never schedules a replacement for that unsafe attempt. Owner termination, attestations, duplicate requests and eligible safe resumes retain prior attempt records.                                |
| PostgreSQL interruption and shutdown        | A container test stops disposable PostgreSQL during a live worker loop, observes safe error events and completes shutdown. PostgreSQL restarts, and a fresh client and runtime verify earlier output and complete another run. Independent worker processes also exit cleanly on `SIGTERM`.                       |
| Input, output and state-machine enforcement | Engine tests cover normalized byte bounds, non-JSON values and cloning. Real PostgreSQL rejects invalid state transitions, mismatched event foreign keys, duplicate active attempts and updates to immutable history.                                                                                             |

[Execution tests](../../packages/execution/test/execution.test.ts) · [Recovery tests](../../packages/execution/test/recovery.test.ts) · [Process crash and suspension](../../apps/worker/test/worker-crash.test.ts) · [Independent claims](../../apps/worker/test/worker-process.test.ts) · [PostgreSQL outage](../../packages/execution/test/worker-db-outage.test.ts) · [Approval and resolution tests](../../packages/execution/test/approval-execution.test.ts) · [Schema tests](../../packages/database/test/execution-schema.test.ts) · [Engine validation tests](../../packages/engine/test/execution.test.ts)

## Lock ordering

Existing-run writers acquire the per-run advisory event lock before authorization and event-related
row locks. Claim takes a shared run lock and a task lock before inserting a new attempt. Admission,
completion and recovery lock the existing attempt before its task, with the event lock already
held. Heartbeat renewal touches only the current attempt, then commits. Budget and journal writes
take the event lock before the current-attempt and budget rows. Orphaned tool-budget reconciliation
takes affected event locks in sorted run order before updating reservations. Run creation inserts a
new run and its first events together, before the generated run ID is visible to another transaction.
This preserves per-run commit ordering for the event cursor while serializing event-producing
transactions in the same run.
[Execution store](../../packages/execution/src/store.ts) · [ADR 0018](../adr/0018-audit-05-platform-hardening.md)

## Verification

Commands use Node 24.23.0, pnpm 10.34.9 and, where required, the pinned PostgreSQL 18.7 Alpine image.

| Command                                                                   | Observed result                 |
| ------------------------------------------------------------------------- | ------------------------------- |
| `corepack pnpm --filter @resumable/engine test`                           | 61 tests across 5 files passed  |
| `corepack pnpm --filter @resumable/database test`                         | 43 tests across 5 files passed  |
| `corepack pnpm --filter @resumable/execution test test/execution.test.ts` | 17 tests passed                 |
| `corepack pnpm --filter @resumable/worker test test/worker-crash.test.ts` | 2 process recovery tests passed |
| `corepack pnpm --filter @resumable/execution typecheck`                   | Passed                          |
| `corepack pnpm --filter @resumable/worker typecheck`                      | Passed                          |

An earlier execution run passed the other 100 tests and exposed an incorrect attempt-order
expectation in the new fixture. Task detail lists the newest attempt first. The corrected fixture
asserts both attempt numbers and states. An earlier process run observed one failure during a
concurrent test run with a 1-second lease. The focused rerun uses a 2-second lease and a 3-second
task, preserving the need for live renewal and improving isolation from test-host scheduling noise.

## Evidence boundaries

PostgreSQL is the lease authority and fences durable writes. A paused process can leave an external
request in flight. Aborts are cooperative and cannot undo an already dispatched effect. Safe retries
remain at least once, and ambiguous unsafe effects require operator resolution. Process suspension
is a deterministic proxy for loss of event-loop progress. The outage test verifies a fresh pool
after PostgreSQL restarts. It leaves live mid-query reconnect and arbitrary network black holes
outside its evidence. Tests use disposable containers, fixture effects and independent local Node
processes. No paid provider requests are involved.
