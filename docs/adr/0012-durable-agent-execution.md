# ADR 0012: Durable, Checkpointed Agent Execution

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 9

## Context

Resumable can execute a single LLM node durably, but an agent is a conversation plus repeated model
and tool calls. A crash must not lose the conversation, repeat an already-completed model request,
or silently repeat an unsafe external effect. The complete loop cannot be hidden inside one opaque
task, and provider-generated tool requests must never grant themselves permission.

The existing execution model already provides workspace/run/task/attempt identities, fenced leases,
durable admission, retries, crash recovery, and model-call records. Stage 9 builds the agent runtime
on those primitives rather than creating a second execution system.

## Decisions

### 1. Agent execution is a durable journal of model calls, tool calls, and checkpoints

One `agent_executions` row is created per run/task. It stores agent name, provider, model, bounded
configuration, status, iteration/model/tool counters, termination reason, error, and timestamps.
Run/task/workspace foreign keys keep it inside the existing execution boundary.

`agent_checkpoints` is append-only. Each row has a unique `(agent_execution_id, sequence)` identity,
a kind (`model_response`, `model_error`, `tool_result`, `tool_unknown`, `agent_terminated`, `final`),
and the bounded normalized agent state. Database triggers reject updates, deletes, and truncation.

`agent_tool_calls` stores each requested tool call with a stable call key, tool name, effect-safety
class, arguments, status (`dispatched`/`succeeded`/`failed`/`unknown`), result, error, dispatching
attempt, completing attempt, and timestamps. Identity/arguments are immutable; terminal rows are
immutable. Model calls reuse `execution_model_calls` with `agent_execution_id` and `iteration`.

Model-call completion and tool-call completion each insert their checkpoint in the same database
transaction as the terminal call update and append-only events. A crash can therefore leave either
a dispatched call without a checkpoint, or a terminal call with its checkpoint — never a terminal
call whose checkpoint was silently lost.

### 2. Task-level effect safety is `idempotent`, backed by effect-level gating

An agent task may invoke a non-idempotent tool, so calling the agent itself `non_idempotent` would
make every worker crash an automatic unknown outcome and prevent safe checkpoint resume. Instead the
agent task is `idempotent`, and the journal is the authority for individual effects:

- a dispatched model call without a recorded response makes the agent outcome unknown; the request is
  not repeated;
- a dispatched `non_idempotent` or `unknown` tool call makes the agent outcome unknown; the tool is
  not repeated;
- a dispatched `pure` or `idempotent` tool call may be executed again because its effect class permits
  it;
- a committed checkpoint means the conversation advances from that point rather than restarting.

This preserves safe continuation of read-only work while refusing to duplicate an unsafe external
effect. The existing task lease/fence still protects completion writes.

### 3. Agent model calls and tool calls have distinct stable identities

Model-call keys are scoped to the logical agent execution, iteration, and task attempt. Tool-call
keys are scoped to logical agent execution, model iteration, original call index, and the provider
tool-call id. `toolCallOffset` is persisted in agent state so the original index remains stable after
a checkpoint resume, even though completed calls are removed from the pending list.

Provider tool-call ids are preserved when available. Deterministic generated ids are used only when
a provider does not supply one. Tool names and arguments are data; they never grant permissions.

### 4. The agent loop resumes from the latest committed checkpoint

On every attempt the executor loads the latest checkpoint state and the execution counters. It then:

1. rejects a previously terminal execution unless it can return its persisted final output;
2. converts an unresolved model call or unsafe unresolved tool call to `unknown_outcome`;
3. restores messages, iteration, counters, pending tool calls, and pending-call offset;
4. completes pending safe tool calls, or requests the next model response;
5. checkpoints every model response/error and tool result before advancing;
6. finishes with a final checkpoint and output mapping.

A run cancellation observed before admission prevents execution. Once admission commits, the
in-flight attempt may finish; task success is retained and the run finalizes as `cancelled`.

### 5. Tools are an allowlisted, typed registry with no ambient authority

`@resumable/agent` ships deterministic demonstration tools:

- `calculator` — bounded arithmetic parser; no `eval`;
- `transform_data` — select/rename top-level JSON fields;
- `mock_lookup` — deterministic lookup, no network;
- `simulated_side_effect` — deterministic non-idempotent effect for reliability tests.

The workflow node names the allowed tools. The executor passes only those tools to the provider and
rejects any other model-requested name. Arguments are validated against a JSON-schema subset,
bounded by byte limits, and tool success results may declare an output schema. There is no shell,
arbitrary user code, unrestricted filesystem, or network-capable demo tool. Invalid arguments,
unauthorized tools, and schema-invalid outputs are recorded as failed tool calls and fed back to the
model without executing the tool.

### 6. Agent limits are explicit and persisted

The `agent` node schema enforces:

- `maxIterations` (1–64);
- `maxModelCalls` (1–64);
- `maxToolCalls` (0–64);
- `maxDurationSeconds` (1–3600);
- `maxContextBytes` (1,024–120,000);
- tool count (up to 32), model name, provider, prompts, and structured output format.

Exceeding a static limit ends the agent as `failed` with a specific termination reason. A duration
expiry during a model call aborts the request and produces `unknown_outcome`, because a provider may
have accepted the request; the dispatched model call is marked `unknown`. The agent never silently
loops forever or grows an unbounded context.

### 7. Database transitions and API boundaries remain conservative

`agent_executions` may transition only from `running` to `succeeded`, `failed`, `cancelled`, or
`unknown_outcome`; terminal rows are immutable and counters cannot decrease. Checkpoints are
append-only. Tool-call rows transition only from `dispatched` to a terminal status. Cross-workspace
foreign keys prevent state from crossing tenant boundaries.

Stage 9 adds no public agent-inspection HTTP endpoint. Durable records are available to the Stage 10
flight recorder and replay work. Unknown agent outcomes are terminal until an operator-resolution
flow is approved.

## Lifecycle

```mermaid
sequenceDiagram
    participant R as TaskRunner
    participant S as ExecutionStore
    participant A as AgentNodeExecutor
    participant P as Provider
    participant T as Tool

    R->>S: fenced effect admission (agent = idempotent)
    A->>S: ensureExecution + latest checkpoint
    alt unresolved model call or unsafe tool
        A->>S: finish unknown_outcome
        A-->>R: unknown_outcome
    else resumable
        loop until final answer or limit
            A->>S: startModelCall (fenced)
            A->>P: complete(messages, tools)
            P-->>A: response / normalized error
            A->>S: completeModelCall + checkpoint (same transaction)
            alt tool calls requested
                A->>S: startToolCall (stable key)
                A->>T: execute(validated args)
                T-->>A: result
                A->>S: completeToolCall + checkpoint (same transaction)
            else final answer
                A->>S: finishExecution + final checkpoint
                A-->>R: success
            end
        end
    end
    R->>S: fenced task completion
```

## Consequences

### Positive

- Conversation progress survives worker crashes; completed model calls are not repeated.
- Unsafe unresolved tool effects are never automatically repeated.
- Tool permissions and argument boundaries are explicit.
- Every model/tool call has durable evidence and a checkpoint on completion.
- Limits prevent unbounded loops, calls, duration, and context growth.
- Agent state stays inside existing workspace/run/task/attempt fencing.

### Negative and limiting

- Agent state is stored as bounded JSONB; very large conversations require summarization or a future
  external state store.
- Byte limits are not token counts; provider/model context windows remain authoritative.
- The demo tool set is intentionally local and deterministic; real external integrations are future
  work.
- Unknown outcomes require operator reconciliation; there is no resolution API yet.
- Stage 10 still needs token/monetary budgets and replay.
- A duration abort during a provider call is conservatively an unknown charge.

## Rejected alternatives

- One opaque agent task: cannot resume mid-conversation or prove which effects occurred.
- Marking the whole agent `non_idempotent`: every crash would become unknown, preventing safe
  checkpoint continuation.
- Retrying every unresolved tool: unsafe external effects could be duplicated.
- Trusting model-provided tool names as authorization: model output cannot grant permissions.
- Arbitrary shell/eval tools: unacceptable execution and security surface.
- In-memory conversation state: lost on crash.
- Restarting from the first user message after a crash: repeats model cost and tool effects.

## Verification

- Agent package: 7 deterministic tool/registry/schema tests.
- Execution: 63 tests, including 14 agent scenarios (single-step, multi-tool, invalid/unauthorized
  tools, repeated iterations, iteration/model/tool/duration/context limits, model crash resume, safe
  tool crash retry, unsafe tool no-repeat, cancellation after admission, stale worker rejection,
  output-schema violation).
- Database: 41 tests, including agent checkpoint/tool-call immutability and migration rollback.
- Full Stage 9 gate: 36 files, 267 tests. No paid provider request was made.
