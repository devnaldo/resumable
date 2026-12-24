# Stage 9 — Durable AI Agent Runtime

- **Date:** 2026-12-08
- **Status:** Implemented and verified; committed locally
- **Stage 8 commit:** `9b8e282 feat(llm): implement provider-agnostic durable model execution`
- **Next checkpoint:** Stage 10 — budgets, flight recorder, and replay
- **Audit 03 note:** Audit 03 was interrupted; its four findings were remediated. Final Audit 03
  acceptance is deferred to the release audit by owner decision and is not represented as
  independently completed.

## Objective

Run multi-step AI agents on the durable execution engine: checkpoint every model/tool call, resume
from the latest committed checkpoint after a crash, enforce an allowlisted tool registry, and never
repeat an unsafe unresolved effect.

## Implemented

### Agent package

`packages/agent` provides:

- `AgentNodeExecutor` — checkpointed model/tool loop for `agent` workflow nodes.
- `AgentToolRegistry` — typed allowlist with duplicate/name validation.
- `defaultAgentTools` — `calculator`, `transform_data`, `mock_lookup`, `simulated_side_effect`.
- JSON-schema-subset argument validation, optional output-schema validation, and byte limits.
- Deterministic test-only fault hooks: `afterModelCheckpoint` and `afterToolExecution`.
- Agent state/messages/iteration/counters/pending calls/response summaries.

No tool uses `eval`, arbitrary shell, arbitrary user code, unrestricted filesystem access, or a live
external service. The simulated side-effect tool is a deterministic reliability fixture.

### Agent schema and worker

The `agent` node config now accepts `provider`, `model`, `systemPrompt`, an allowlisted `tools` list,
`responseFormat`, and bounded limits. The worker registers `AgentNodeExecutor` alongside the LLM and
built-in executors. Agent tasks use effect safety `idempotent`; individual model/tool effects are
gated by the journal.

### Durable schema (migration 0011)

- `agent_executions` — one per run/task; identity/config/status/counters/termination/error/timestamps;
  terminal immutability and monotonic counters enforced by trigger.
- `agent_checkpoints` — append-only `(agent_execution_id, sequence)` state snapshots; update/delete/
  truncate rejected.
- `agent_tool_calls` — stable call key, tool/effect class, arguments, status, result/error,
  dispatching/completing attempt; identity/arguments immutable and terminal rows immutable.
- `execution_model_calls` gains an agent-execution foreign key and uses existing `agent_execution_id`
  and `iteration` columns.

### Durable loop

For every attempt:

1. Ensure/find the agent execution and load the latest checkpoint.
2. If a prior model call is unresolved, finish `unknown_outcome` without repeating it.
3. If a prior `non_idempotent`/`unknown` tool is unresolved, finish `unknown_outcome` without
   repeating it. Unresolved `pure`/`idempotent` tools may be retried.
4. Restore state and continue from the latest committed checkpoint.
5. Start a fenced model call; persist response/error and checkpoint atomically.
6. Start each requested tool call with a stable logical key; validate authorization and arguments;
   execute; persist result/error and checkpoint atomically.
7. Repeat until a final assistant answer, a limit, cancellation, or an unknown outcome.

`toolCallOffset` is persisted so call indices stay stable when completed calls are removed from the
pending list and an execution resumes.

### Limits and outcomes

| Limit                | Behavior                                                                         |
| -------------------- | -------------------------------------------------------------------------------- |
| `maxIterations`      | Agent `failed` / `AGENT_MAX_ITERATIONS`                                          |
| `maxModelCalls`      | Agent `failed` / `AGENT_MAX_MODEL_CALLS`                                         |
| `maxToolCalls`       | Agent `failed` / `AGENT_MAX_TOOL_CALLS`                                          |
| `maxDurationSeconds` | `failed` before a provider call; `unknown_outcome` if a model call was in flight |
| `maxContextBytes`    | `failed` before dispatch / `AGENT_CONTEXT_LIMIT`                                 |

Invalid/unauthorized tool calls are recorded as failed tool calls and returned to the model. An
ambiguous tool or provider outcome ends the agent `unknown_outcome`, the task `unknown_outcome`, and
the run `needs_attention`; no unsafe retry occurs. A run cancellation after admission allows the
in-flight agent to complete durably and finalizes the run as `cancelled`.

## Database invariants

- Agent executions cannot leave a terminal state, change identity/config, or decrease counters.
- Checkpoints are strictly append-only and sequence-unique.
- Tool-call identity, arguments, and terminal results are immutable.
- All agent/tool/checkpoint rows are bound to workspace, run, task, and (where applicable) attempt.
- Migration `0011_create_agent_tables` rolls back cleanly before 0010/0009.

## Tests

| Suite     |  Files |   Tests |
| --------- | -----: | ------: |
| Engine    |      4 |      60 |
| Database  |      5 |      41 |
| LLM       |      3 |      12 |
| Agent     |      1 |       7 |
| Execution |      6 |      63 |
| Worker    |      3 |       6 |
| API       |     14 |      78 |
| **Total** | **36** | **267** |

Agent execution coverage:

- single-step agent and checkpoint history;
- multiple tool calls in one model turn;
- repeated tool use across iterations;
- invalid arguments and unauthorized tools;
- tool-output schema violations;
- iteration, model-call, tool-call, duration, and context limits;
- crash after a committed model checkpoint with resume and no repeated model call;
- crash after safe-tool execution with retry under the same logical identity;
- crash after unsafe-tool execution with no repeat and `unknown_outcome`;
- run cancellation after admission;
- stale worker rejection after lease reassignment;
- model-call unknown evidence on duration expiry;
- append-only checkpoint/tool-call database constraints.

## Problems found and fixed

1. **A successful `void` tool-call completion was treated as failure.** The executor used
   `.catch(() => undefined)` and then tested the resolved value, so every successful tool checkpoint
   looked missing and the agent became `unknown_outcome`. Changed the completion path to map success
   to `true` and failure to `false`.
2. **Pending tool calls were indexed while the list was being shortened.** A two-call model turn
   skipped the second call. Replaced the batch loop with a one-call-at-a-time pending queue and added
   a persisted `toolCallOffset` so original call indices survive resume.
3. **The cancellation test pre-admitted the attempt.** A second admission by `TaskRunner` correctly
   failed. Replaced the test with a gated provider so the run is cancelled after real admission while
   the model call is in flight.
4. **Structured response format could be requested without tools being respected.** Final output
   mapping now uses the same format policy as the request: structured format only when the agent has
   no tools.
5. **The worker-process test could miss a fast shutdown exit.** The assertion helper attached its
   `exit` listener after `SIGTERM`, so a worker that exited before the attachment appeared to time
   out and returned `null`. Exit promises are now created at spawn time; three repeated worker-suite
   runs passed.

## Guarantees

- Model and tool calls have durable dispatched/terminal records tied to fenced attempts.
- Every completed model/tool call has a same-transaction checkpoint.
- A crash resumes from the latest committed checkpoint, not the start of the conversation.
- Unresolved model calls and unsafe tool calls are never automatically repeated.
- Unsafe outcomes require operator attention rather than silent retry.
- Tool names are allowlisted by workflow configuration; model output cannot grant permissions.
- Arguments/outputs are bounded and schema-validated where declared.
- Agent limits prevent unbounded loops/calls/duration/context.
- Terminal agent/checkpoint/tool-call evidence is immutable.
- Tests use deterministic providers/tools and real PostgreSQL; no paid provider request is made.

## Not claimed

- Exactly-once provider or external-tool effects.
- Deterministic live LLM behavior.
- Token or monetary budgets (Stage 10).
- Public agent inspection/replay APIs (Stage 10).
- Real external tool integrations, approvals, frontend, CLI, or SDK.
- Gemini thought-signature preservation.
- Infinite/large conversation storage; state is bounded JSONB.

## Commands

```bash
corepack pnpm --filter @resumable/agent test
corepack pnpm --filter @resumable/execution test
corepack pnpm --filter @resumable/database test
corepack pnpm --filter @resumable/worker test
corepack pnpm format
corepack pnpm verify
docker compose config --quiet
```
