# ADR 0013: Durable Budgets, Flight Recorder, and Recorded-Output Replay

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 10

## Context

Stage 9 persists model/tool calls and checkpoints, but it does not bound provider spend or expose a
coherent execution history. Operators need exact, concurrency-safe run budgets, a readable record of
what happened, and a replay that uses the original model/tool outputs without issuing new requests
or repeating side effects. Replay must not be presented as deterministic re-execution of a live LLM.

## Decisions

### 1. Run budgets use integer monetary units and atomic reservations

Migration 0012 adds `run_budgets` (one per run), `run_budget_reservations`, and versioned
`model_pricing`. Run limits are optional non-negative integers:

- `token_limit` (tokens);
- `cost_limit_micros` (`bigint` integer micro-units; never floating point);
- `model_call_limit` and `tool_call_limit`.

Every run created through the execution store gets a budget row; migration 0012 backfills existing
runs as unlimited. Reserving locks the run's budget row `FOR UPDATE`, checks the limit, inserts a
`reserved` reservation, and increments the budget counters in the same transaction. Concurrent
model calls for one run therefore serialize and cannot both consume the last unit.

Model-call admission reserves the estimated input + output tokens and, when pricing is available,
an integer estimated cost. Agent tool-call admission reserves one tool-call unit. A reservation
failure occurs before the provider/tool is invoked.

### 2. Pricing is explicit, versioned operator configuration

`model_pricing` stores `(provider, model, version, input_micros_per_million_tokens,
output_micros_per_million_tokens, active)`. Only one row per provider/model may be active. Resumable
does **not** encode current provider prices; an operator inserts and activates versions. A run with a
monetary limit but no active pricing rejects the model call as `BUDGET_PRICING_UNAVAILABLE` before
provider invocation. The reservation stores the exact pricing row id used for its estimate, so later
price activation does not rewrite history.

Cost arithmetic uses `bigint` and rounds each input/output component up to the next micro-unit. It is
an estimate derived from provider usage and configured prices, not a provider invoice or billed
amount.

### 3. Estimate, provider usage, and reconciliation are distinct

The token estimate is a byte-based conservative admission guard, not a provider tokenizer. A
completed successful call is reconciled from provider-reported usage when `usage.reported` is true;
otherwise the reserved estimate is used. The reservation records `usageSource`
(`provider`/`estimate`/`none`) and `costSource` (`pricing_estimate`/`unknown`/`none`). A provider
billed total is not available and is not fabricated.

Reservation terminal states:

- `reconciled` — successful call; actual usage/cost (provider usage or conservative estimate) added
  to used counters and the reservation released from reserved.
- `released` — definitive non-execution/failure; reserved tokens/cost returned; the call count remains
  consumed because the attempt was made.
- `unknown` — ambiguous provider outcome, crash, or lease expiry; the reserved estimate is moved to
  used conservatively because a charge may have occurred.

Reconciliation is idempotent: only a `reserved` reservation can transition, so duplicate completion
cannot double count. Lease expiry and unresolved-call recovery mark the reservation `unknown`.

### 4. Agent and LLM admission share the same run budget

`LlmNodeExecutor` and `AgentNodeExecutor` pass a conservative token estimate to the fenced journal.
Budget rejection is a definitive failure (`BUDGET_*`, agent `AGENT_BUDGET_*`) because no provider call
was made. Agent configuration limits (`maxModelCalls`, `maxToolCalls`, etc.) remain separate from
per-run budgets; both must pass. Tool calls in the deterministic agent registry and standalone `tool` workflow nodes consume the
run tool-call budget. Audit 04 closed the earlier standalone-tool bypass and added source/attempt
identity plus expiry/orphan recovery.

### 5. Flight recorder is a bounded, authenticated read model

`GET .../runs/:id/history` aggregates the run, tasks, attempts, model calls, agent executions,
checkpoints, tool calls, events, budget, and reservations plus a chronological timeline. It requires
`runs:read` and is workspace-scoped. Limits are bounded (1–200 per collection; events up to 500).
Requests/responses/tool arguments/results/checkpoints are treated as sensitive: common
credential-bearing keys are replaced with `[REDACTED]`, strings/collections/depth are bounded, and
each item is marked `sensitive: true`. This is a safe inspection view, not a complete archival export
and not a substitute for field-level semantic redaction of business data.

`GET .../runs/:id/budget` and `/budget/reservations` expose exact limits, counters, and the ledger.
Cost values are returned as decimal strings to preserve integer `bigint` precision.

### 6. Replay is recorded-output reconstruction, not live re-execution

Migration 0013 adds immutable `execution_replays`. A replay record references the exact source run
and immutable workflow version, mode `recorded_output`, a bounded transcript of recorded model/tool
inputs and outputs plus checkpoints/reservations, a SHA-256 digest, and a status:

- `succeeded` — recordings are complete and reconstructed task outputs/agent final outputs agree.
- `missing_recordings` — a model/tool call is still dispatched, unknown, or lacks required output.
- `diverged` — recordings disagree with stored task outputs or an agent final checkpoint; the
  divergence detail is reported rather than substituting a fresh result.
- `failed` — replay could not be produced (for example, an oversized transcript).

Replay reads PostgreSQL only. It never constructs an executor, provider, or tool, so it cannot issue
a new request or repeat an external effect. It does not mutate the source run, tasks, calls, events,
or budget. Replay records themselves are immutable. Only terminal runs are eligible. This is not
deterministic reproduction of live LLM behavior; it is faithful reconstruction of recorded outputs.

## Lifecycle

```mermaid
sequenceDiagram
    participant E as Executor
    participant S as ExecutionStore
    participant B as run_budgets
    participant R as reservation
    participant P as Provider

    E->>S: startModelCall(estimate)
    S->>B: SELECT ... FOR UPDATE
    alt insufficient limit / no pricing
        S-->>E: budget_exhausted / pricing_unavailable (no call)
    else admitted
        S->>R: insert reserved
        S->>B: reserved += estimate#59; model_calls += 1
        S-->>E: started
        E->>P: complete(...)
        alt success with provider usage
            E->>S: finishModelCall(status, usage)
            S->>R: reconciled (actual usage/cost)
            S->>B: reserved -= estimate#59; used += actual
        else definitive failure
            E->>S: finishModelCall(failed)
            S->>R: released (reserved returned)
        else unknown/lease expiry
            E->>S: finishModelCall(unknown) / recovery
            S->>R: unknown (estimate moved to used)
        end
    end
```

## Consequences

### Positive

- Concurrent calls cannot overspend a run budget through atomic row locking.
- Monetary values are exact integers with a recorded pricing version.
- Ambiguous/crash outcomes consume a conservative estimate rather than looking free.
- Duplicate completion is idempotent.
- Flight-recorder APIs reconstruct model/tool/checkpoint/attempt/budget history with redaction.
- Recorded-output replay issues no provider/tool calls and reports missing/divergent recordings.
- Original execution and replay records are immutable and workspace-scoped.

### Negative and limiting

- No pricing-management HTTP API; an operator must insert/activate `model_pricing` rows.
- Token estimates are byte heuristics, not tokenizer-accurate; cost is pricing-derived, not billed.
- Run token counters use PostgreSQL `integer`; extremely large lifetime token budgets are not
  supported by this schema.
- Flight-recorder payloads are bounded/truncated and key-redacted, not a full sensitive-data export.
- Replay is a reconstruction of task/agent outputs, not a graph re-execution, and rejects incomplete
  recordings. Transcripts over 1 MiB are rejected.
- Divergence detection is limited to recorded task outputs and agent final checkpoints.
- Call counts count admitted attempts; a crash retry consumes another attempt unit.

## Rejected alternatives

- Floating-point money: rounding is unacceptable for authoritative accounting.
- Lock-free check-then-reserve: concurrent calls can overspend.
- Encoding current provider prices: fabricated and immediately stale; pricing is operator config.
- Treating unknown charges as zero: hides a possible charge and allows overspend.
- Reusing source attempt ids in replay: would imply live re-execution and could repeat effects.
- Rewriting source history for replay: violates immutability and auditability.
- Calling replay “deterministic LLM reproduction”: false and unsafe to claim.

## Audit 04 remediation

Provider base URLs and redirects were hardened, provider usage was normalized, Gemini parallel
tool responses were grouped, standalone tool nodes were brought under the run tool-call budget, and
replay truncation now reports `missing_recordings`. See ADR 0014.

## Verification

- Budget: atomic concurrent admission, token exhaustion, monetary pricing requirement, exact
  provider-usage reconciliation, duplicate reconciliation, definitive release, unknown charge, and
  crash recovery.
- Agent: per-run model-call and tool-call budget enforcement.
- Replay: successful reconstruction, missing recordings, output divergence, agent tool-result
  transcript, no provider/tool invocation, source immutability, and workspace isolation.
- Flight recorder: bounded/redacted history, budget ledger, and workspace isolation.
- Full Stage 10 gate: 38 files, 286 tests. No paid provider request was made.
