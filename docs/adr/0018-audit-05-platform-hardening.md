# ADR 0018: Audit 05 Platform Hardening

- **Status:** Accepted
- **Date:** 2026-12-09
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Audit 05
- **Baseline:** `33647f8` (Stages 11–13)

## Context

Audit 05 independently reviewed durable approvals, operator resolution, read-only GitHub PR
analysis, the SSE dashboard, and the React frontend. The review found material concurrency,
idempotency, recovery, and stale-state defects that were not covered by the original stage tests.
The most serious were:

- A duplicate approval idempotency key with a conflicting decision silently returned the old
  terminal decision.
- `resume_safe` marked exhausted unknown tasks ready without granting a new attempt, and re-armed
  only direct dependents. A multi-level chain became `needs_attention` again.
- Event appends acquired a per-run advisory lock after row locks, so concurrent workers could
  deadlock against foreign-key checks; PostgreSQL aborted the completion transaction and the task
  stayed `running` until lease recovery.
- Operator-resolution idempotency was checked before the run lock, and a reused key with a different
  action silently returned the old action.
- SSE revocation was coupled to heartbeat timing, did not distinguish session expiry from workspace
  revocation, and accepted cursor values beyond PostgreSQL `bigint`.
- GitHub response reads were not stream-bounded, pagination links with credentials were accepted,
  and repository dot segments needed tighter validation.
- Frontend selections and snapshots could survive workspace/run switches, and manual refresh blanked
  the page.

## Decisions

### 1. Conflicting idempotent decisions are errors

An approval decision key is scoped to an approval. Repeating the same terminal decision returns the
stored approval; reusing the key for the opposite decision returns `409`. Expiration remains a
non-decision terminal state and is returned as expired.

Operator resolutions are locked and validated the same way: a duplicate key returns the original
resolution only when action, task, and outcome match. A conflicting reuse is rejected.

### 2. Safe resume grants an explicit attempt and re-arms eligible descendants

`tasks.operator_attempt_allowance` (migration `0016`) records attempts granted by owner action.
Claim, retry, and lease-recovery checks compare `attempt_count` with
`max_attempts + operator_attempt_allowance`. Every safe resume or operator re-arm increments the
allowance; attempt history is never rewritten.

Operator attestation and safe resume also re-arm the cancelled descendant subgraph whose remaining
dependencies are succeeded or themselves re-armed. Tasks with an independent failed/cancelled
dependency remain cancelled. Re-armed tasks return to `pending` until their upstream succeeds, so
dependency order is preserved.

`resume_safe` still requires pure/idempotent effects, no dispatched model/tool calls, no terminal
agent execution, and no cancellation request.

### 3. Event lock ordering is advisory-lock first

Every transaction that appends run events acquires the per-run
`pg_advisory_xact_lock(hashtextextended(run_id, 51607))` **before** authorization, run/task/attempt
row locks, budget locks, or reservation locks. `appendEvent` reuses the same lock. This preserves
event cursor ordering while removing the cycle where one transaction held the advisory lock and
waited for a row lock held by a transaction waiting for the advisory lock.

Orphaned tool-reservation reconciliation now selects candidates without row locks, acquires the
affected run advisory locks in sorted order, and only then updates reservations.

### 4. SSE authorization is rechecked independently and precisely

A dedicated five-second timer revalidates authorization, with an in-flight guard to avoid unbounded
overlapping transactions. Session/API-key authentication failures emit `authentication_revoked`;
workspace membership/scope failures emit `authorization_revoked`; other database failures emit
`stream_unavailable`. The client logs out only for authentication failures and refreshes membership
for workspace revocation. Cursors are bounded to signed 64-bit values on both query and
`Last-Event-ID`, slow clients are still cut off, and disconnect cleanup clears all timers.

### 5. GitHub remains read-only and bounded

Only exact `.`/`..` repository segments are rejected; valid repositories such as `.github` remain
usable. Pagination links must match the configured origin, contain no credentials, and stay under
the PR files path. Response bodies are read through a bounded stream with a declared-length fast
path. Repository text remains untrusted data; no write-back, comments, approvals, merges, or tool
grants exist.

### 6. Frontend state is scoped to the current route

The workspace layout is keyed by workspace ID, so switching workspaces remounts page state. Query
hooks clear data only when dependencies change, not on manual refresh. Run snapshots, tasks, budget,
history, workflow version, replay details, approval detail, API-key secrets, and playground links
are checked against the current workspace/run before rendering. Pending async results are ignored
after navigation.

### 7. Database client errors are handled consistently

The pool error handler is also attached to each connected client, preventing an unhandled
`error` event when an in-use connection is terminated by a database outage. Container-backed test
files are serialized within execution, database, worker, and API packages to keep Testcontainers
load deterministic; every test still runs.

## Consequences

### Positive

- Approval and resolution retries are safe and conflicts are visible.
- Operator recovery can actually execute and complete deep dependent chains.
- Concurrent workers no longer deadlock on event ordering versus row locks.
- SSE reflects revocation accurately and cannot be crashed by oversized cursors.
- Repository names and response sizes are validated without weakening read-only guarantees.
- Workspace/run navigation cannot display another route's cached data.
- The full gate and browser flows are reproducible.

### Negative and limiting

- All event-producing transactions per run now serialize on the advisory lock before taking row
  locks; per-run write concurrency is lower, although runs remain independent.
- Operator safe resume grants one additional attempt per action and does not reset attempt history.
- A cancelled approval in an unrelated parallel branch cannot be re-approved; the run must be
  terminated or receive a new workflow run. This is documented in the release backlog.
- `needs_attention` remains a terminal run status, so ordinary cancellation returns it unchanged;
  owner termination is the explicit path.
- SSE still polls PostgreSQL per connection; no multi-process fan-out or load benchmark is claimed.
