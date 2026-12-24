# ADR 0011: Provider-Agnostic LLM Execution

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 8

## Context

Resumable needs real model execution without coupling the execution engine to a provider SDK.
Credentials must remain local and out-of-band, automated tests must not make paid requests, every
model call must be attributable to a fenced attempt, and ambiguous provider outcomes must not be
blindly retried.

Official contracts were checked on 2026-12-08: OpenAI Chat Completions
(<https://platform.openai.com/docs/api-reference/chat/create>,
<https://platform.openai.com/docs/guides/structured-outputs>,
<https://platform.openai.com/docs/guides/error-codes>) and Gemini `generateContent`
(<https://ai.google.dev/api/generate-content>,
<https://ai.google.dev/gemini-api/docs/function-calling?generate-content=true>,
<https://ai.google.dev/gemini-api/docs/structured-output?generate-content=true>). No paid
completion was made during implementation.

## Decisions

### 1. One normalized provider contract, HTTP adapters, no SDK dependency

`packages/llm` owns typed messages, tools, tool calls, response formats, usage, finish reasons,
provider errors, and providers. `LlmProvider.complete` accepts an `AbortSignal` and returns a
normalized `LlmResponse`. Adapters use Node's built-in `fetch` with bounded response reading.

- **OpenAI-compatible:** `POST {baseUrl}/chat/completions`, `Authorization: Bearer`, `max_completion_tokens`
  by default (override for compatible servers), `tools`, `tool_choice`, `response_format`,
  normalized usage/request id/tool calls. `max_completion_tokens` is the current documented field;
  `max_tokens` is a compatibility option.
- **Gemini:** `POST {baseUrl}/models/{model}:generateContent`, `x-goog-api-key`,
  `contents`/`systemInstruction`, function declarations, `generationConfig.responseJsonSchema`,
  function-call IDs, usage metadata, `responseId`.
- **Mock:** deterministic text/JSON/tool/error behavior for tests and demos; no network.

Provider-specific failures are normalized into `LlmProviderError` with `kind`, `statusCode`,
`providerCode`, `retryable`, `ambiguous`, `retryAfterMs`, and `requestId`. Messages and stored errors
never include credentials or raw auth headers.

### 2. Credentials stay in worker environment memory

The API process does not receive provider keys. The worker reads `OPENAI_API_KEY` and/or
`GEMINI_API_KEY` from its local environment, constructs adapters, and exposes only provider names in
startup logs. Keys are never written to model-call records, events, task errors, replay data, or logs.
The simulated provider is always available.

### 3. Durable model-call records and fenced admission

Migration 0010 creates `execution_model_calls` linked to workspace/run/task/attempt with a stable
`call_key`, provider/model, dispatched/succeeded/failed/unknown status, request, response, provider
request id, token usage, latency, safe error, and creation/finish timestamps. Terminal rows and
identity/request fields are immutable; deletes are rejected.

Before a provider request, the LLM executor requires the existing task effect admission and calls
the journal's `start`. The execution store locks the current fenced attempt, requires a live lease
and admission, inserts the dispatched row, and appends `model_call_started`. It returns false if the
attempt is stale or a call with that identity already exists; the provider is not called.

After the provider returns, the executor calls `finish`, which verifies the attempt/fence/worker and
updates the dispatched row exactly once, then appends `model_call_finished`. If the response/error
cannot be persisted, the task becomes an unknown outcome rather than silently succeeding.

Recovery closes dispatched calls as `unknown` when an attempt expires or is cancelled by a failing
sibling. A completion with an unresolved dispatched call is rejected.

### 4. Effect safety and definitive-versus-ambiguous failure

The LLM node executor is `non_idempotent`. Provider authentication, invalid request, not-found, and
transient rate-limit responses are definitive (`ambiguous: false`): no provider work is assumed, so
the task may fail or retry. Transport failure, timeout, abort after dispatch, malformed/oversized
response, 5xx, and provider outcomes without a durable response are ambiguous: the task becomes
`unknown_outcome`/`needs_attention`. No automatic retry is performed for an ambiguous chargeable
call. A definitive 429 may be retried under the existing persisted retry policy; quota/billing 429s
are non-retryable.

This is intentionally more conservative than provider SDKs that retry 500/503 automatically.

### 5. Bounded requests, responses, and context

Provider/request limits are explicit: 120,000 bytes for request and response storage, 100 messages,
32 tools, 65,536 bytes per tool argument payload, and 200,000 output tokens. The LLM executor
validates normalized requests/responses before journaling. Provider adapters reject oversized bodies
before/while reading. Byte limits are not token counts; actual context windows remain model-specific
and provider errors are surfaced rather than guessed.

Structured output support passes JSON Schema to the provider (OpenAI `response_format.json_schema`,
Gemini `responseJsonSchema`). The executor maps structured JSON to declared node outputs and fails
conservatively if the response is incomplete, filtered, refused, or unmappable.

### 6. Tool-call normalization

Tool definitions and normalized tool calls are provider-independent. OpenAI argument JSON strings are
parsed and validated; Gemini object arguments and function-call IDs are preserved. Stage 9 uses this
contract for the durable agent loop; Stage 8 only executes single LLM nodes.

## Lifecycle

```mermaid
sequenceDiagram
    participant T as TaskRunner
    participant S as ExecutionStore
    participant L as LlmNodeExecutor
    participant P as Provider
    T->>S: recordEffectSafety (fenced admission)
    T->>L: execute(node, inputs, journal)
    L->>S: start model call (fenced, live lease, effect admitted)
    alt start rejected
        L-->>T: definitive failure#59; no provider call
    else admitted
        L->>P: complete(request, signal)
        P-->>L: normalized response or LlmProviderError
        L->>S: finish model call (succeeded/failed/unknown)
        L-->>T: success / definitive failure / unknown outcome
    end
    T->>S: fenced task completion
```

## Consequences

### Positive

- Provider-independent engine and worker integration.
- Durable request/response/usage/latency/attempt evidence before and after calls.
- Credentials stay out of records and logs.
- Ambiguous chargeable outcomes are not retried automatically.
- Deterministic tests use real local HTTP servers and a mock provider; no paid access required.
- OpenAI-compatible and Gemini adapters follow documented request/response fields.

### Negative and limiting

- No provider SDK means provider-specific additive fields must be adapted manually.
- No provider idempotency key exists for Chat Completions or Gemini `generateContent`; ambiguous
  calls require operator reconciliation.
- Gemini tool calling with thought signatures is not fully preserved in the normalized message
  contract; use compatible models or add provider-opaque parts in a future checkpoint.
- Token counts come from provider usage; no local tokenizer approximation is authoritative.
- Model pricing and budgets are deferred to Stage 10.
- Live provider calls are not part of automated tests and were not made.

## Rejected alternatives

- Provider SDKs in the core: unnecessary dependency and lifecycle coupling.
- Storing provider keys in task/run records: credential leakage.
- Treating HTTP 5xx as safe retry: the provider may have accepted and billed the request.
- Retrying timeouts: a client timeout does not cancel provider-side generation.
- Assuming `max_tokens` works for every OpenAI model: current API uses
  `max_completion_tokens`; compatibility is explicit configuration.
- Using Gemini `responseSchema` with lowercase JSON Schema: current standard JSON Schema field is
  `responseJsonSchema`.
- Storing raw provider headers/error bodies: secret and data leakage.

## Verification

- 12 LLM package tests: OpenAI/Gemini success, tools, structured output, usage, request IDs,
  authentication/rate-limit/server errors, quota limits, malformed/oversized bodies, timeout, abort,
  request limits, mock/registry.
- 49 execution tests including durable LLM admission, model-call persistence, definitive failure,
  ambiguous timeout, provider-not-configured, structured mapping, and dispatched-call recovery.
- Full Stage 8 gate: 34 files, 244 tests.
