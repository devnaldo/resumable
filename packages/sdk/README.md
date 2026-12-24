# @resumable/sdk

Framework-independent TypeScript client for the Resumable HTTP API. It uses only Node.js built-ins
(`fetch`, `AbortController`, Web Streams) and has no NestJS, React, or PostgreSQL dependency.

## Runtime and package exports

- Node.js **>= 20** with native `fetch`.
- ESM only (`"type": "module"`).
- Exports `.` with TypeScript declarations from `dist/index.d.ts`.
- Private workspace package; not published to npm.

## Quick start

```ts
import { createClient, workflow } from '@resumable/sdk';

const client = createClient({
  baseUrl: 'http://127.0.0.1:4000/api/v1',
  apiKey: process.env.RESUMABLE_API_KEY,
  workspaceId: process.env.RESUMABLE_WORKSPACE_ID,
});

const definition = workflow({ description: 'Two transforms' })
  .transform('prepare', { outputs: ['value'] })
  .transform('finish', {
    dependencies: ['prepare'],
    inputs: { value: '$nodes.prepare.outputs.value' },
    outputs: ['value'],
  })
  .build();

const validation = await client.validateWorkflow(definition);
if (!validation.valid) throw new Error(JSON.stringify(validation.issues));

const created = await client.createWorkflow({ name: 'sdk-demo' });
const published = await client.publishWorkflowVersion(created.id, definition);
const run = await client.startRun(created.id, {
  version: published.version.version,
  input: {},
  idempotencyKey: 'demo-run-1',
});

await client.streamRun(run.run.id, {
  onSnapshot: (snapshot) => console.log('run', snapshot.run.status),
  onEvent: (event) => console.log('event', event.type),
});
```

## Authentication and transport

- API-key auth: `Authorization: Bearer df_...`.
- `baseUrl` defaults to `http://127.0.0.1:4000/api/v1`.
- HTTPS is required for non-loopback hosts. Plain HTTP is allowed only for `127.0.0.1`,
  `localhost`, and `::1`.
- URLs with embedded credentials, query strings, or fragments are rejected.
- Redirects are rejected (`redirect: 'error'`), so credentials are never forwarded to another host.
- Responses are size-bounded (8 MiB default) and request bodies are JSON.
- Every error exposes the server `x-request-id`; successful calls expose `client.lastRequestId`.
- `timeoutMs` defaults to 30 seconds. Pass an `AbortSignal` to cancel a request.
- Mutations are never retried automatically. Retry an idempotent run start with the same
  `idempotencyKey`; approval decisions and operator resolutions also require stable idempotency keys.

## Capabilities

| Area                | Methods                                                                                                                                      |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Health / identity   | `healthLive`, `healthReady`, `me`                                                                                                            |
| Workflows           | `createWorkflow`, `getWorkflow`, `listWorkflows`, `validateWorkflow`, `publishWorkflowVersion`, `listWorkflowVersions`, `getWorkflowVersion` |
| Runs                | `startRun`, `listRuns`, `getRun`, `listTasks`, `getTask`, `listEvents`, `cancelRun`, `getHistory`, `getBudget`, `listBudgetReservations`     |
| Replays             | `listReplays`, `createReplay`, `getReplay`                                                                                                   |
| Approvals           | `listApprovals`, `getApproval`, `decideApproval`                                                                                             |
| Operator resolution | `listResolutions`, `submitResolution`                                                                                                        |
| Live execution      | `streamRun` with durable cursor, bounded reconnect, snapshot/event callbacks                                                                 |

Workspace management and API-key creation are browser-session-only in the Resumable API. An API key
can read its workspace through `me()`, but cannot list workspaces or create API keys.

## SSE behavior

`streamRun` uses `fetch` streaming, not a browser `EventSource`, so it works in Node and sends the
bearer header. It:

- sends `after` and `Last-Event-ID`;
- deduplicates execution IDs and reconnects from the last delivered execution event;
- replaces state from snapshots, whose database cursor can be ahead of delivered events;
- reconnects with bounded exponential delay for transport interruptions, read inactivity and HTTP
  5xx/429 failures;
- bounds each SSE frame to 16 MiB by default and reconnects after 45 seconds without stream data;
- stops reconnecting on `authentication_revoked` or `authorization_revoked`;
- stops by default when the run reaches a terminal state (`stopOnTerminal`).

```ts
const result = await client.streamRun(runId, {
  after: '0',
  reconnect: { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 8000 },
  onSnapshot: (snapshot) => console.log(snapshot.run.status),
  onEvent: (event) => console.log(event.id, event.type),
});
console.log(result.lastEventId, result.reason);
```

## Errors

`ResumableApiError` carries `status`, `code`, `requestId`, `method`, `path`, and a safe parsed body.
Other classes include `ResumableConfigurationError`, `ResumableTimeoutError`, `ResumableAbortError`,
`ResumableNetworkError`, `ResumableProtocolError`, `ResumableStreamAuthorizationError`, and
`ResumableStreamError`. No error includes the API key.

## Workflow helpers

`workflow()`, `defineWorkflow()`, `transformNode()`, `llmNode()`, `toolNode()`, `agentNode()`, and
`approvalNode()` build the same declarative DAG JSON accepted by the API. They do not execute
JavaScript, eval code, or define arbitrary remote tools. Validation remains authoritative on the
server.
