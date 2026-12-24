# Stage 8 — LLM Provider Integration

- **Date:** 2026-12-08
- **Status:** Implemented and verified; committed locally
- **Stage 7 commit:** `e742e44 feat(execution): implement fenced leases, retries and crash recovery`
- **Next checkpoint:** Stage 9 — durable AI agent runtime
- **Audit 03 note:** Audit 03 was interrupted; its four findings were remediated. Final Audit 03
  acceptance is deferred to the release audit by owner decision and is not represented as
  independently completed.

## Objective

Add a framework-independent, provider-agnostic LLM package, durable model-call evidence, safe
bring-your-own-key worker configuration, and deterministic tests without paid provider requests.

## Implemented

### Provider package

`packages/llm` provides:

- `LlmProvider` contract, provider registry, normalized messages/tools/tool calls/response formats,
  usage, finish reasons, request IDs, latency, and normalized errors.
- OpenAI-compatible adapter using the documented Chat Completions endpoint, bearer auth,
  `max_completion_tokens` by default, tools/tool choice, structured output, usage, and provider error
  mapping.
- Gemini adapter using `generateContent`, `x-goog-api-key`, `systemInstruction`, function
  declarations, `responseJsonSchema`, function-call IDs, usage metadata, and `responseId`.
- Deterministic mock provider with text, JSON, tool-call, usage, and error modes.
- Bounded request/response reading, AbortSignal/timeout handling, size/depth/tool-argument limits,
  credential-free errors, and explicit retry/ambiguity classification.
- `LlmNodeExecutor` for existing `llm` workflow nodes.

### Durable LLM execution

- The worker replaces the simulated LLM node executor with the provider-backed executor; all other
  built-in executors remain available.
- The LLM executor is `non_idempotent`. It uses the existing fenced effect admission before any
  provider request.
- Migration `0010_create_execution_model_calls` stores dispatched/succeeded/failed/unknown calls with
  workspace/run/task/attempt identity, provider/model, request, response, provider request id, token
  usage, latency, and safe error.
- `model_call_started` / `model_call_finished` events provide chronological evidence.
- A stale attempt or unresolved dispatched call cannot silently complete. Lease expiry/cancellation
  marks dispatched calls unknown; unsafe task outcomes become `needs_attention`.
- Definitive provider errors (auth, invalid request, not found, transient rate limits) may fail or
  retry safely; ambiguous outcomes (timeout, network, abort after dispatch, 5xx, malformed/oversized
  response) become unknown outcomes and are not automatically retried.

### Credentials

Worker-only environment configuration:

- `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MAX_TOKENS_FIELD`
- `GEMINI_API_KEY`, `GEMINI_BASE_URL`
- `LLM_REQUEST_TIMEOUT_MS`, request/response/output/tool limits

Provider names are logged; keys, auth headers, raw provider bodies, and credentials are never stored
or logged. The simulated provider is always registered. No paid provider request is made by tests.

### Workflow configuration

`llm` node config now accepts a provider name, system prompt, max output tokens, and structured
response format (`text`, `json_object`, or `json_schema`). Existing `provider: simulated` workflows
continue to use the built-in deterministic executor when run through the API's default runtime; the
worker uses the provider-backed executor.

## Tests

| Suite     |  Files |   Tests |
| --------- | -----: | ------: |
| Engine    |      4 |      59 |
| Database  |      5 |      40 |
| LLM       |      3 |      12 |
| Execution |      5 |      49 |
| Worker    |      3 |       6 |
| API       |     14 |      78 |
| **Total** | **34** | **244** |

Stage 8 coverage includes OpenAI/Gemini request/response normalization, tools, structured output,
usage/request IDs, auth/rate-limit/quota/server errors, malformed and oversized bodies, timeout,
abort, request limits, mock/registry behavior, durable admission, model-call persistence, definitive
failure vs ambiguous unknown outcome, provider-not-configured, structured mapping, and recovery of
a dispatched call after lease expiry.

## Commands

```bash
corepack pnpm --filter @resumable/llm test
corepack pnpm --filter @resumable/execution test
corepack pnpm --filter @resumable/worker test
corepack pnpm format
corepack pnpm verify
corepack pnpm audit --prod
docker compose config --quiet
```

## Guarantees

Verified:

- provider-agnostic typed contracts and deterministic adapters;
- provider keys never persisted in execution records or logs;
- fenced model-call admission before provider invocation;
- durable provider request/response/usage/latency/request-id evidence;
- definitive failures do not become unknown charges; ambiguous outcomes are not blindly retried;
- unconfigured providers fail safely without a provider call;
- dispatched calls become unknown after lease expiry;
- bounded request/response/tool/context sizes;
- structured output and tool-call normalization;
- no paid provider requests in automated tests.

Not claimed:

- exactly-once provider effects or provider-side idempotency;
- deterministic live LLM behavior;
- complete Gemini thought-signature preservation;
- model pricing/budget enforcement (Stage 10);
- live provider integration testing.

## Problems and resolutions

1. **Provider retries can duplicate charges.** Official APIs document no idempotency key for Chat
   Completions or `generateContent`. Timeout/network/5xx outcomes are treated as ambiguous and not
   retried automatically.
2. **OpenAI field drift.** `max_tokens` is deprecated for current models; the adapter defaults to
   `max_completion_tokens` and exposes a compatibility override.
3. **Gemini schema field drift.** Standard JSON Schema uses `responseJsonSchema`; the adapter uses
   that field rather than the older OpenAPI-style `responseSchema`.
4. **Provider errors contain secrets.** Adapters build safe messages and store only normalized
   kind/status/code/retry metadata.
5. **Long provider responses can exceed JSONB storage.** Request/response bodies are bounded before
   and during reads and revalidated before persistence.
6. **A provider call can outlive the lease.** A stale attempt cannot complete; dispatched calls are
   retained as unknown evidence and require attention.

## Limitations

- No live paid provider calls were made.
- No provider idempotency; ambiguous charge reconciliation is operator work.
- Gemini thought signatures and some provider-opaque content are not preserved.
- Byte limits approximate context limits; provider/model token windows remain authoritative.
- Model pricing and budgets are Stage 10.
- Recorded-output replay and the flight-recorder APIs are Stage 10.
