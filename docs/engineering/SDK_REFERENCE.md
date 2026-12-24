# SDK Reference

- **Package:** `packages/sdk` (`@resumable/sdk`, private workspace package)
- **Runtime:** Node.js >= 20, native fetch, ESM, TypeScript declarations
- **Dependencies:** none at runtime
- **Public entry:** `packages/sdk/src/index.ts` → `dist/index.js` / `dist/index.d.ts`
- **Examples:** `examples/sdk`

## Client

```ts
const client = createClient({
  baseUrl: 'https://resumable.example/api/v1',
  apiKey: process.env.RESUMABLE_API_KEY,
  workspaceId: 'workspace-uuid',
  timeoutMs: 30_000,
});
```

`baseUrl` defaults to `http://127.0.0.1:4000/api/v1`. A URL without a path gets `/api/v1` appended.
Non-loopback HTTP, URL credentials, query strings, and fragments are rejected. `withWorkspace()`
returns a new client with the same transport configuration.

## Methods

| Method                                                                                     | HTTP contract                            |
| ------------------------------------------------------------------------------------------ | ---------------------------------------- |
| `healthLive`, `healthReady`                                                                | `GET /health/live`, `/health/ready`      |
| `me`                                                                                       | `GET /auth/me`                           |
| `createWorkflow`, `getWorkflow`, `listWorkflows`                                           | workspace workflow metadata              |
| `validateWorkflow`, `publishWorkflowVersion`, `listWorkflowVersions`, `getWorkflowVersion` | immutable definitions                    |
| `startRun`, `listRuns`, `getRun`                                                           | run creation/listing/detail              |
| `listTasks`, `getTask`                                                                     | task and attempt inspection              |
| `listEvents`                                                                               | durable event cursor (`after` exclusive) |
| `cancelRun`                                                                                | cancellation request                     |
| `getHistory`, `getBudget`, `listBudgetReservations`                                        | flight recorder and budgets              |
| `listReplays`, `createReplay`, `getReplay`                                                 | recorded-output replay                   |
| `listApprovals`, `getApproval`, `decideApproval`                                           | human decisions                          |
| `listResolutions`, `submitResolution`                                                      | owner operator resolution                |
| `streamRun`                                                                                | SSE snapshot/execution stream            |

## Contracts

All timestamps are ISO strings; IDs are UUID strings except durable event IDs, which are decimal
strings that may exceed `Number.MAX_SAFE_INTEGER`. Cost fields are strings in integer micro-units.
Response shapes are defined in `packages/sdk/src/types.ts` and mirror the API/execution types.

## Errors and request IDs

- `ResumableApiError`: status, API code, request ID, method, path, safe parsed envelope.
- `ResumableConfigurationError`: invalid base URL/key/timeout/response limit.
- `ResumableTimeoutError`, `ResumableAbortError`, `ResumableNetworkError`, `ResumableProtocolError`.
- `ResumableStreamAuthorizationError`: authentication/authorization revocation; do not reconnect.
- `ResumableStreamError`: bounded stream failure with last cursor.

`client.lastRequestId` contains the latest `x-request-id`. API errors also expose `requestId`.

## Retry and streaming policy

- No automatic retries for JSON requests, including mutations.
- Idempotent retries are caller-controlled using the API's `idempotencyKey` semantics.
- SSE reconnects for transport interruptions, read inactivity or HTTP 5xx/429 responses with
  bounded exponential delay. The default idle timeout is 45 seconds.
- SSE sends `after` and `Last-Event-ID` using the last execution event delivered. Snapshot cursors
  reflect the database high-water mark, which may be ahead while the stream catches up.
- Each SSE frame has a default 16 MiB limit. HTTP error bodies use the JSON response size limit
  and the connection deadline. Terminal snapshots stop the stream by default.
- `AbortSignal` cancels requests/streams; Ctrl+C maps to exit 130 in the CLI.

## Workflow helpers

`workflow()`, `defineWorkflow()`, `transformNode()`, `llmNode()`, `toolNode()`, `agentNode()`, and
`approvalNode()` produce declarative JSON. They never execute code or register remote tools. The API
validates the final definition.

## Tests

`packages/sdk/test` covers URL/transport policy, bearer auth, request IDs, error envelopes,
timeouts/abort, oversized bodies, redirect refusal, no mutation retry, workflow helpers, SSE cursor
reconnection, duplicate suppression, terminal stop, auth revocation, and exhausted reconnects.
`apps/api/test/sdk-cli.integration.test.ts` exercises the SDK and CLI against the real Nest API and
PostgreSQL.
