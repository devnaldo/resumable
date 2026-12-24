# ADR 0014: Audit 04 AI Runtime Hardening

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Audit 04

## Context

Audit 04 reviewed Stages 8–10 against the official OpenAI-compatible and Gemini contracts,
durable-agent boundaries, budget correctness, and recorded-output replay. The review confirmed the
core design, but found five material correctness/security gaps:

1. provider base URLs could use credential-bearing, non-loopback HTTP, query/fragment, or redirected
   URLs, and `fetch` followed redirects while carrying provider credentials;
2. malformed/inconsistent provider usage could undercount a total or overflow token columns;
3. consecutive Gemini tool responses were emitted as separate user turns, breaking parallel
   function-call round trips;
4. standalone `tool` workflow nodes bypassed the documented run `toolCallLimit`;
5. replay silently truncated recordings beyond 100 model/tool calls while still reporting success.

## Decisions

### 1. Provider URLs are validated and redirects are refused

Provider base URLs must be absolute `https` URLs, except loopback `http` for local development and
tests. They may not embed credentials or include a query/fragment. Both provider adapters and worker
environment validation enforce this. Provider requests use `redirect: 'error'`; a redirect is treated
as an ambiguous network outcome and the credential-bearing request is not followed. This prevents
unintended credential forwarding to another host and keeps a trusted operator misconfiguration from
silently sending keys over cleartext non-loopback HTTP.

### 2. Provider usage is validated and normalized

Adapter usage parsing clamps token counts to non-negative safe integers (maximum 2,000,000,000) and
forces `totalTokens >= inputTokens + outputTokens` while preserving larger provider totals. The
execution store revalidates usage before persistence. This prevents malformed usage from
undercounting budgets or overflowing integer columns.

### 3. Gemini parallel function responses share one user turn

Gemini expects the `functionResponse` parts for one model turn in a single user content. Consecutive
normalized tool messages are grouped into one user turn containing all function responses, preserving
function-call IDs. This fixes multi-tool agent round trips. Thought signatures remain a documented
provider limitation and are not claimed as preserved.

### 4. Standalone tool nodes consume the run tool-call budget

The run `toolCallLimit` now applies to agent tool calls and standalone `tool` workflow nodes. A
standalone tool task reserves one tool-call unit before executing its executor and finalizes the
reservation as `reconciled`, `released`, or `unknown`. Migration 0014 adds reservation
`source`/`task_id`/`attempt_id`; lease expiry releases a `node_tool` reservation before a retry, and
the worker recovery loop repairs orphaned reservations once an attempt is terminal. Migration 0014
preserves existing model/agent reservations by backfilling their source.

This closes the previous bypass rather than weakening the contract. Call counts count admitted
attempts; a retry after a crash consumes another attempt unit. The ledger does not claim a hard
monetary spending guarantee because provider usage can exceed admission estimates.

### 5. Replay reports transcript truncation

Replay checks collection cardinality before building the transcript. If model calls, tool calls,
checkpoints, or reservations exceed the bounded transcript caps, the replay status is
`missing_recordings` with `reason: 'transcript_truncated'`; it cannot report `succeeded` while
omitting recorded calls. The 1 MiB storage bound remains a hard rejection for a transcript that
cannot be stored safely.

## Consequences

### Positive

- Provider credentials cannot be forwarded through redirects or sent over non-loopback cleartext.
- Malformed usage cannot undercount totals or break integer persistence.
- Gemini parallel function calling has a correct normalized round trip.
- The documented run tool-call budget now covers standalone tool nodes as well as agents.
- Replay cannot silently claim completeness after truncation.
- Budget reservations retain source/attempt identity for audit and recovery.

### Negative and limiting

- Loopback HTTP is intentionally allowed for local development; requiring HTTPS everywhere would
  complicate deterministic local tests.
- Gemini 3 thought signatures are still not preserved; see the release backlog.
- Replay remains recorded-output reconstruction, not live graph re-execution.
- Flight-recorder history is a bounded snapshot without a cursor-based export API.
- No pricing-management API; pricing remains operator SQL.
- Provider billing can exceed admission estimates; no hard monetary spending guarantee is claimed.

## Verification

- Provider URL/redirect tests: 3 new scenarios.
- Gemini parallel function-response grouping test.
- Provider usage normalization test.
- Standalone tool-call budget and expiry-release tests.
- Agent model-admission crash and stale-checkpoint tests.
- Replay truncation test.
- Full gate: 38 files, 296 tests.
