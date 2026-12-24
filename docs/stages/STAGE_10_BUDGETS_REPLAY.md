# Stage 10 — Budgets, Flight Recorder, and Replay

- **Date:** 2026-12-08
- **Status:** Implemented and verified; committed locally
- **Stage 9 commit:** `6fabd34 feat(agent): implement checkpointed multi-step agent execution`
- **Next checkpoint:** Release audit and owner review
- **Audit 03 note:** Audit 03 was interrupted; its four findings were remediated. Final Audit 03
  acceptance is deferred to the release audit by owner decision and is not represented as
  independently completed.

## Objective

Add concurrency-safe run budgets with exact monetary units, a bounded authenticated flight recorder,
and recorded-output replay that never invokes a provider or tool or repeats a side effect.

## Implemented

### Durable budgets (migration 0012)

- `run_budgets` — one row per run; optional token, cost-micros, model-call, and tool-call limits;
  reserved/used counters; call counters.
- `run_budget_reservations` — append-only ledger with `reserved`/`reconciled`/`released`/`unknown`
  states, estimates, actual usage/cost, usage/cost source, and the exact pricing row used.
- `model_pricing` — versioned provider/model prices in integer micros per million tokens with a
  single active version per provider/model.
- Migration backfills existing runs as unlimited budgets.

### Atomic admission and reconciliation

- `ExecutionStore.startModelCall` locks the run budget, checks call/token/cost limits, inserts the
  model call, inserts the reservation, and updates counters in one transaction.
- `ExecutionStore.startAgentToolCall` does the same for the tool-call limit.
- LLM and agent executors pass a conservative byte-based token estimate before provider invocation.
- Provider-reported usage reconciles actual tokens; missing usage falls back to the estimate.
- Cost is computed from the recorded pricing version in integer micros; no billed total is invented.
- Definitive failures release reservations; ambiguous outcomes, lease expiry, and crash recovery
  conservatively move the reserved estimate to used.
- Duplicate reconciliation is idempotent.

### Budget API and run input

- Run creation accepts an optional `budget` object.
- `GET .../runs/:runId/budget` returns limits/counters with bigint cost values as decimal strings.
- `GET .../runs/:runId/budget/reservations` returns the bounded ledger.

### Flight recorder

- `GET .../runs/:runId/history?limit=` aggregates run, tasks, attempts, model calls, agent
  executions, checkpoints, tool calls, events, budget, reservations, and a chronological timeline.
- Requires `runs:read`, is workspace-scoped, and bounds every collection (1–200; events up to 500).
- Redacts common credential-bearing keys and bounds strings/arrays/objects/depth. Requests,
  responses, tool data, checkpoints, and task outputs are marked sensitive.
- `GET .../runs/:runId/history` and budget/reservation reads are covered by workspace isolation tests.

### Recorded-output replay (migration 0013)

- `execution_replays` stores immutable replay records with source run id, exact workflow version id,
  mode `recorded_output`, bounded transcript, divergence detail, SHA-256 digest, creator, and status.
- `POST .../runs/:runId/replays` requires `runs:write`; only terminal runs are eligible.
- `GET .../runs/:runId/replays` lists records; `GET .../replays/:replayId` returns the transcript.
- Replay reads recorded model/tool/checkpoint data only. It creates no executor, provider, or tool,
  and does not mutate source history.
- Missing dispatches/unknown calls/missing responses yield `missing_recordings`. Recorded task output
  or agent final-output disagreement yields `diverged` with detail. Otherwise status is `succeeded`.
- Transcripts are redacted/bounded and capped at 1 MiB; replay rows are immutable.

## Tests

| Suite     |  Files |   Tests |
| --------- | -----: | ------: |
| Engine    |      4 |      60 |
| Database  |      5 |      42 |
| LLM       |      3 |      12 |
| Agent     |      1 |       7 |
| Execution |      8 |      79 |
| Worker    |      3 |       6 |
| API       |     14 |      80 |
| **Total** | **38** | **286** |

Stage 10 coverage:

- atomic concurrent budget reservation and non-overspend;
- token exhaustion before provider invocation;
- monetary budget requiring active pricing;
- exact provider-usage reconciliation and integer micros cost;
- duplicate reconciliation idempotence;
- definitive reservation release;
- unknown provider charge consuming a conservative estimate;
- crash/lease-expiry reservation recovery;
- agent per-run model/tool call budget enforcement;
- successful replay, missing recordings, output divergence, agent tool-result transcript;
- replay with no new provider/tool invocation and unchanged source history;
- bounded/redacted flight-recorder history;
- workspace isolation for history, replay detail, and replay creation;
- immutable budget reservations and replay records.

## Guarantees

- Concurrent model calls cannot overspend the same run budget through a race.
- Monetary accounting uses exact integer micros and a recorded pricing version.
- Provider usage is distinguished from the admission estimate and from an unavailable billed amount.
- Ambiguous/crashed charges are consumed conservatively, not treated as free.
- Duplicate reconciliation cannot double count.
- Flight-recorder history is authenticated, workspace-scoped, bounded, and key-redacted.
- Recorded-output replay makes no provider/tool request and does not repeat side effects.
- Replay references the exact immutable workflow version and reports missing/divergent data.
- Source execution history and replay records are immutable.

## Not claimed

- Provider invoices or actual billed amounts.
- Tokenizer-accurate estimates or provider-specific context-window accounting.
- Pricing management through HTTP; pricing is operator-configured in PostgreSQL.
- Live re-execution or deterministic reproduction of live LLM behavior.
- Replay of running/partial runs or transcripts over 1 MiB.
- Semantic redaction of every business secret inside prompt/result text.
- Call-count retries count each admitted attempt; they are not deduplicated across attempts.
- Frontend, CLI, SDK, approvals, GitHub integration, external tools, or operator resolution.

## Audit 04 follow-up

Audit 04 found and fixed five material issues: provider URL/redirect credential safety, malformed
usage normalization, Gemini parallel tool-response grouping, the standalone tool-call budget bypass,
and silent replay truncation. See [Audit 04](AUDIT_04_AI_RUNTIME.md) and ADR 0014.

## Commands

```bash
corepack pnpm --filter @resumable/execution test
corepack pnpm --filter @resumable/database test
corepack pnpm --filter @resumable/api test
corepack pnpm format
corepack pnpm verify
docker compose config --quiet
```
