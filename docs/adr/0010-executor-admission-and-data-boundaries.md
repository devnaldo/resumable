# ADR 0010: Executor Admission, Cancellation Evidence, and Runtime Data Boundaries

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Audit 03 remediation (Stage 7; final Audit 03 acceptance deferred to release audit)

## Context

Audit 03 was interrupted after reporting four defects:

1. An executor could start without a durable, fenced admission recorded before external execution.
2. Cancellation did not preserve evidence that an external effect might already have started.
3. A 68,015-byte normalized run input was accepted despite a 65,536-byte limit because the original
   check ran before workflow defaults were applied.
4. Runtime outputs containing values PostgreSQL JSONB cannot store (for example a NUL character)
   passed validation and could fail at persistence time.

The working tree also contained partial Audit 03 changes: migration 0009, admission/effect-safety
runtime work, cancellation evidence, and adversarial tests. Those changes were preserved, reviewed,
completed, and verified rather than reset.

## Decisions

### 1. Admission is a durable, fenced transaction before execution

Before invoking an executor, `TaskRunner` calls `ExecutionStore.recordEffectSafety`. In one short
transaction it:

- locks the run `FOR SHARE` and requires status `running`;
- locks the current attempt with the claim's attempt ID, fence token, worker ID, running state,
  live `clock_timestamp()` lease, and task current-attempt pointer;
- locks the task and requires it to be running with the same current attempt;
- writes the authoritative `task_attempts.effect_safety`;
- sets `task_attempts.effect_started_at` and mirrors the class on `tasks.effect_safety` for summaries;
- extends the lease and appends an append-only `effect_admitted` event.

Only after that transaction commits may the executor be invoked. `effect_started_at` means
"authorized to start", not "the external provider definitely received the request". It is the
durable uncertainty boundary.

### 2. Cancellation and admission have one linearization point

Both admission and cancellation lock the run row:

- Cancellation takes `FOR UPDATE`; admission takes `FOR SHARE`.
- If cancellation commits first, admission sees a non-`running` status and refuses. No effect starts.
- If admission commits first, the attempt is durably admitted. Cancellation must not erase that fact.

Cancellation leaves admitted running attempts in place. On the first transition to
`cancel_requested`, it snapshots admitted `non_idempotent`/`unknown` attempts and appends:

- `run_cancel_requested` with `unsafeInFlight`;
- one `unsafe_effect_in_flight` event per admitted unsafe attempt.

A subsequent success is recorded and the run finalizes `cancelled`. A failure becomes
`unknown_outcome`/`needs_attention`; a crash or lease expiry does the same for unsafe effects. A
queued task cancelled before admission has no external effect and no admission event.

### 3. Effect safety is persisted, not inferred at recovery time

The executor registry requires an explicit `pure`, `idempotent`, `non_idempotent`, or `unknown`
classification. The classification is persisted on the task before execution. Recovery does not
retry `non_idempotent`/`unknown` effects after lease expiry; it records `unknown_outcome` and
`needs_attention`. Ambiguous failures preserve the original failure code and add `unknownOutcome:
true`, so the operator sees why reconciliation is required.

### 4. Payload budgets apply after normalization

Workflow input defaults are part of the normalized runtime input. Validation now checks both the
submitted object and the normalized object against 65,536 bytes. JSONB expansion (exponent-form
numbers) is bounded separately. The API rejects an oversized/nonportable input before hashing or
starting a run, and the transactional store rechecks the same boundary.

### 5. Accepted outputs must be JSONB-compatible

Validation rejects values that `JSON.stringify` can emit but PostgreSQL JSONB cannot store:

- NUL (`U+0000`) in keys or values;
- lone surrogates / invalid Unicode text;
- non-finite numbers, bigint, functions, symbols, and `undefined`;
- accessors, non-plain objects, sparse arrays, reserved `__proto__` keys;
- excessive depth, node count, byte size, or exponent expansion beyond PostgreSQL's decimal text.

Accepted outputs are cloned with `structuredClone` before persistence so a retained mutable object
cannot change after validation.

### 6. Database invariants are enforced, not only application-checked

Migration `0009_harden_execution_invariants` adds:

- `task_attempts.effect_started_at` and `task_attempts.effect_safety` with immutable admission evidence; the attempt class is authoritative for recovery;
- conservative backfill of legacy running attempts as `unknown` admitted effects;
- `tasks_attempt_count_within_limit`;
- an event `(attempt_id, task_id, run_id, workspace_id)` foreign key and attempt-requires-task check;
- a ready/retry index ordered by `(next_attempt_at, created_at, id)`;
- triggers enforcing run/task transition legality, terminal immutability, immutable identity/input,
  monotonic attempt counts, and immutable attempt identity/admission.

Application checks remain, but an accidental direct write cannot reopen terminal state or rewrite
admission history.

### 7. Collection responses omit heavy run payloads

`GET /runs` returns run metadata without `input`, `output`, or `error`. Detail endpoints retain the
full authorized record. This keeps list responses bounded and avoids leaking large payloads through
collection APIs.

## Race diagrams

```mermaid
sequenceDiagram
    participant W as Worker
    participant DB as PostgreSQL
    participant C as Cancel request
    W->>DB: BEGIN#59; lock run FOR SHARE
    C->>DB: BEGIN#59; lock run FOR UPDATE (waits)
    W->>DB: fence attempt + persist effect safety + effect_started_at + event#59; COMMIT
    C->>DB: run cancel_requested#59; snapshot unsafe in-flight#59; COMMIT
    W->>DB: executor runs#59; completion writes result
```

```mermaid
stateDiagram-v2
  [*] --> claimed
  claimed --> admitted: recordEffectSafety commits
  claimed --> cancelled: cancellation wins, admission refused
  admitted --> succeeded: executor result
  admitted --> unknown_outcome: failure/crash/lease expiry (unsafe)
  admitted --> cancelled: cancellation after admission (pure/idempotent)
  unknown_outcome --> [*]: needs_attention
```

## Consequences

### Positive

- A crash after admission is distinguishable from a crash before any external work.
- Cancellation cannot silently erase a potentially irreversible effect.
- Non-idempotent/unknown effects are not blindly retried.
- Normalized inputs and outputs satisfy the actual PostgreSQL boundary.
- Terminal state, identity, and admission history are protected by database triggers.
- Tests can observe durable admission and cancellation evidence.

### Negative and limiting

- One extra transaction and one extra event per task execution.
- Admission is conservative: shutdown after admission but before dispatch can still require
  operator attention for unsafe effects.
- Cancellation after admission cannot undo an external effect.
- PostgreSQL JSONB compatibility is validated for JSON values; external providers may still have
  their own constraints.
- Live mid-query database reconnection is not proven; the verified outage test covers live worker
  survival, a stopped worker, PostgreSQL restart, and a fresh client on the new mapped port.
- Event-loop-blocking executors can delay heartbeats; fencing protects database writes but external
  effects may duplicate.

## Rejected alternatives

- Record admission after the executor starts: a crash in between loses the uncertainty boundary.
- Treat every claimed attempt as admitted: cancellation could not prevent a new effect.
- Cancel admitted unsafe attempts as `cancelled`: this hides possible external effects.
- Validate only the submitted input: defaults can push the normalized payload over the limit.
- Rely on `JSON.stringify` or a PostgreSQL cast as validation: both fail late and can strand a
  running attempt.
- Persist the executor's mutable output object by reference: it can change after validation.
- Enforce state machines only in TypeScript: direct SQL could reopen terminal state or rewrite
  admission evidence.

## Verification

- Exact 68,015-byte normalized input regression.
- NUL/lone-surrogate/JSONB insertion regressions (`22P05`, `22P02`).
- Admission-before-executor observation and `effect_admitted` event assertion.
- Cancellation-before-admission refusal and post-admission evidence tests.
- Unsafe sibling/lease-expiry/cancellation unknown-outcome tests.
- Migration 0009 trigger/FK/backfill tests.
- Full gate: 30 files, 223 tests; formatting, lint, build, typecheck, audits, Compose config, book
  and link validation.
