# API Reference

- **Scope:** V1 HTTP API and worker-facing contracts
- **Verification:** [V1 gate and checkpoint](../stages/STAGE_17_RELEASE_CANDIDATE.md)
- **Base path:** `/api/v1`
- **Default local address:** `http://127.0.0.1:4000`
- **Database readiness:** PostgreSQL 18.7 through Kysely/pg

This document describes **implemented** behavior. Future endpoints are collected at the end and
explicitly marked as not implemented. If this document and the source disagree, source and tests in
`apps/api` win. The typed client is documented in [SDK_REFERENCE.md](SDK_REFERENCE.md); the terminal
client in [CLI_REFERENCE.md](CLI_REFERENCE.md). Both call these endpoints without adding capabilities.

## Versioning and URL structure

Nest is configured with:

- global prefix `api`
- URI versioning
- default version `1`

```text
/api/v1/health/live
/api/v1/health/ready
```

Controllers declare `health`; the prefix and version are applied by application configuration. A
future API version can be introduced through Nest versioning without renaming current routes.

## Request and response basics

| Property              | Implemented behavior                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------- |
| Protocol              | HTTP/1.1 over the Node.js Fastify server                                                                       |
| Request body          | Health endpoints accept no body and define no body schema.                                                     |
| Response content type | `application/json; charset=utf-8` for health and handled error responses.                                      |
| Request ID header     | `x-request-id` on every Fastify-handled response, including errors. Node parser failures cannot be correlated. |
| Authentication        | None.                                                                                                          |
| Authorization         | None.                                                                                                          |
| CORS                  | No CORS policy or `Access-Control-*` headers.                                                                  |
| Security headers      | None configured.                                                                                               |
| Rate limiting         | None.                                                                                                          |
| Compression           | Not explicitly configured.                                                                                     |
| Caching               | No explicit `Cache-Control` policy.                                                                            |
| Metrics/tracing       | None. Fastify/Pino logs only.                                                                                  |

Do not treat the current API as production-hardened. It binds to loopback by default
(`HOST=127.0.0.1`) and has no authentication or transport security.

## Configuration relevant to requests

`NODE_ENV` defaults to `production`; `.env.example` sets `development` for local work. The API
requires `DATABASE_URL` and validates pool settings. A valid but unreachable database does not
prevent startup; readiness reflects the failure.

| Variable                            | Default  | Effect                                  |
| ----------------------------------- | -------- | --------------------------------------- |
| `DATABASE_URL`                      | required | PostgreSQL connection URL               |
| `DATABASE_POOL_MAX`                 | `10`     | Pool size                               |
| `DATABASE_CONNECTION_TIMEOUT_MS`    | `5000`   | New connection timeout                  |
| `DATABASE_IDLE_TIMEOUT_MS`          | `30000`  | Idle client lifetime                    |
| `DATABASE_READINESS_TIMEOUT_MS`     | `2000`   | Bound for the dedicated readiness probe |
| `DATABASE_READINESS_MAX_CONCURRENT` | `1`      | Concurrent readiness probes admitted    |

See [Database reference](DATABASE_REFERENCE.md).

## Endpoints

### `GET /api/v1/health/live`

Liveness reports that the API process is running and can serve HTTP. It performs no dependency
check and never queries PostgreSQL.

**Request**

```http
GET /api/v1/health/live HTTP/1.1
Host: 127.0.0.1:4000
```

**Success response — `200 OK`**

```http
x-request-id: 1fff328f-7f5e-4369-a04f-4ebe2f1f4272
content-type: application/json; charset=utf-8
```

```json
{
  "status": "ok",
  "service": "resumable-api",
  "timestamp": "2026-12-07T17:47:33.904Z",
  "uptimeSeconds": 1
}
```

`timestamp` and `uptimeSeconds` are dynamic. Liveness remains 200 when PostgreSQL is down.

**curl**

```bash
curl -i http://127.0.0.1:4000/api/v1/health/live
```

### `GET /api/v1/health/ready`

Readiness uses a dedicated one-shot `pg.Client`, not the application Kysely pool. It is admission
limited, bounded by connection/statement/query deadlines, and forcibly disposes its socket on
timeout. It executes `SELECT 1` and never exposes driver errors.

- HTTP `200` when the query succeeds.
- HTTP `503` when PostgreSQL is unavailable, times out, or the check fails for any reason.
- Liveness and readiness are independent.

**Request**

```http
GET /api/v1/health/ready HTTP/1.1
Host: 127.0.0.1:4000
```

**Success response — `200 OK`**

```json
{
  "status": "ready",
  "service": "resumable-api",
  "timestamp": "2026-12-07T17:47:33.892Z",
  "uptimeSeconds": 1,
  "checks": [{ "name": "database", "status": "up", "latencyMs": 33 }]
}
```

**Failure response — `503 Service Unavailable`**

```json
{
  "status": "not_ready",
  "service": "resumable-api",
  "timestamp": "2026-12-07T17:47:35.602Z",
  "uptimeSeconds": 3,
  "checks": [{ "name": "database", "status": "down", "latencyMs": 5 }]
}
```

The failure body contains no connection string, SQL, stack trace, or driver error.

| Field                | Type                       | Meaning                             |
| -------------------- | -------------------------- | ----------------------------------- |
| `status`             | `"ready"` or `"not_ready"` | Aggregate readiness.                |
| `service`            | string                     | Always `"resumable-api"` currently. |
| `timestamp`          | string                     | ISO-8601 timestamp.                 |
| `uptimeSeconds`      | number                     | Whole seconds since process start.  |
| `checks`             | array                      | Real dependency checks.             |
| `checks[].name`      | `"database"`               | Dependency name.                    |
| `checks[].status`    | `"up"` or `"down"`         | Dependency result.                  |
| `checks[].latencyMs` | number                     | Check duration in milliseconds.     |

**curl**

```bash
curl -i http://127.0.0.1:4000/api/v1/health/ready
```

## Authentication and workspaces (Stage 3)

Stage 3 adds the identity and tenancy boundary. Browser clients use an HTTP-only session cookie and
an `x-csrf-token` header for mutations. Programmatic clients use `Authorization: Bearer <api-key>`.
API-key requests do not require CSRF.

### Auth endpoints

| Method | Path                    | Auth                 | Behavior                                                                                       |
| ------ | ----------------------- | -------------------- | ---------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/auth/register` | public, rate-limited | Body `{ email, password, displayName }`. Creates user + session. `201`; duplicate email `409`. |
| `POST` | `/api/v1/auth/login`    | public, rate-limited | Body `{ email, password }`. `200`; invalid credentials `401` with a generic message.           |
| `POST` | `/api/v1/auth/logout`   | session/API key      | Requires CSRF for a session. Revokes the session and clears cookies. `204`.                    |
| `GET`  | `/api/v1/auth/me`       | session/API key      | Returns `{ authType, user, workspaces }`; an API key sees only its own workspace.              |

Registration/login set `resumable_session` + `resumable_csrf` cookies in development/test and
`__Host-resumable_session` + `__Host-resumable_csrf` in production. The session cookie is `HttpOnly`,
`Secure` in production, `SameSite=Lax`, `Path=/`, and has no `Domain`.

`register` returns `{ user, csrfToken, expiresAt }`; the session token is only in the cookie. Login
returns the same shape. Passwords must be 12–128 characters. Emails are normalized to lowercase.

### Workspace endpoints

| Method   | Path                                                 | Auth          | Behavior                                                                |
| -------- | ---------------------------------------------------- | ------------- | ----------------------------------------------------------------------- |
| `POST`   | `/api/v1/workspaces`                                 | session       | Body `{ name }`; creates workspace + owner membership. `201`.           |
| `GET`    | `/api/v1/workspaces`                                 | session       | Lists caller memberships.                                               |
| `GET`    | `/api/v1/workspaces/:workspaceId`                    | member        | Workspace details including caller role.                                |
| `GET`    | `/api/v1/workspaces/:workspaceId/members`            | member        | Member list.                                                            |
| `POST`   | `/api/v1/workspaces/:workspaceId/members`            | owner         | Body `{ email, role? }`; adds an existing user. `201`; duplicate `409`. |
| `PATCH`  | `/api/v1/workspaces/:workspaceId/members/:userId`    | owner         | Body `{ role }`; changes role. Last-owner demotion `409`.               |
| `DELETE` | `/api/v1/workspaces/:workspaceId/members/:userId`    | owner         | Removes a member. Last-owner removal `409`.                             |
| `POST`   | `/api/v1/workspaces/:workspaceId/api-keys`           | owner session | Body `{ name, scopes }`; returns metadata plus the secret once.         |
| `GET`    | `/api/v1/workspaces/:workspaceId/api-keys`           | owner session | Lists metadata; never returns secrets or hashes.                        |
| `DELETE` | `/api/v1/workspaces/:workspaceId/api-keys/:apiKeyId` | owner session | Revokes a key. `204`.                                                   |

Roles are `owner` and `member`. Workspace membership mutations lock the workspace row and run in a
transaction. Cross-workspace access returns `403` even when identifiers are known.

### API-key format and scopes

API-key secrets use `df_<prefix>.<256-bit-secret>`. Only a SHA-256 digest is stored. The public
prefix supports lookup; the secret is shown only in the creation response. Supported scopes are
`workflows:read` and `workflows:write` (used by Stage 4 workflow endpoints). API-key management
requires an owner browser session, so a workflow-scoped key cannot mint another key.

### CSRF

Cookie-authenticated unsafe methods (`POST`, `PATCH`, `DELETE`) require:

```http
x-csrf-token: <value from the resumable_csrf cookie or login response>
```

The header must match the CSRF cookie and the session's stored CSRF digest. Missing or mismatched
tokens return `403`.

### Rate limiting

Login attempts are limited per IP plus hashed email. Successful logins reset the login bucket.
Registration uses a separate IP bucket that is not reset on success. Exceeding a bucket returns `429`.
The limiter is in-memory and process-local; a reverse-proxy or multi-instance deployment needs a
shared store and trusted-proxy configuration later.

### CORS

CORS is disabled when `CORS_ORIGINS` is empty. When configured, origins must be exact `http`/`https`
origins; wildcard and path-bearing origins are rejected at startup. Credentials are enabled only for
the explicit allowlist.

## Workflow definitions (Stage 4)

All workflow routes require authentication and workspace membership or an API-key workspace binding.
Browser sessions bypass API-key scopes; API keys need `workflows:read` or `workflows:write`.
Workspace members may author workflows; owner-only operations are membership/API-key management.

| Method | Path                                                                      | Scope             | Behavior                                                                                                      |
| ------ | ------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/workspaces/:workspaceId/workflows`                               | `workflows:write` | Body `{ name, description? }`; creates metadata. `201`; duplicate name `409`.                                 |
| `GET`  | `/api/v1/workspaces/:workspaceId/workflows`                               | `workflows:read`  | Lists metadata with `versionCount` and `latestVersion`.                                                       |
| `GET`  | `/api/v1/workspaces/:workspaceId/workflows/:workflowId`                   | `workflows:read`  | Workflow metadata.                                                                                            |
| `POST` | `/api/v1/workspaces/:workspaceId/workflows/:workflowId/versions`          | `workflows:write` | Body `{ definition }`; validates, hashes, and persists an immutable version. `201`; invalid definition `400`. |
| `GET`  | `/api/v1/workspaces/:workspaceId/workflows/:workflowId/versions`          | `workflows:read`  | Version metadata only; definitions are omitted.                                                               |
| `GET`  | `/api/v1/workspaces/:workspaceId/workflows/:workflowId/versions/:version` | `workflows:read`  | Exact version including its immutable definition.                                                             |
| `POST` | `/api/v1/workspaces/:workspaceId/workflows/definitions/validate`          | `workflows:read`  | Returns `{ valid: true, graph }` or `{ valid: false, issues }` without persisting.                            |

`POST /versions` returns `{ version: { id, workflowId, version, definitionHash, createdBy, createdAt }, graph }`.
Versions are numbered per workflow starting at 1. Concurrent creation serializes on the workflow row;
unique `(workflow_id, version)` is the database backstop. Published versions cannot be updated or
deleted through the API or direct SQL; changes require a new version.

Graph metadata includes `nodeCount`, `edgeCount`, deterministic `topologicalOrder`, `roots`,
`terminals`, `adjacency`, and `dependents`. A definition is limited to 65,536 serialized bytes, 100 nodes, and 32 JSON nesting levels; unknown
keys, reserved `__proto__` keys, cycles, self-dependencies, unknown dependencies, bad node configs,
and invalid/upstream-violating input references are rejected.

Example definition: `examples/workflows/branching-approval.json`.

## Durable runs (Stage 5)

Run endpoints are workspace-scoped and require authentication. Browser sessions bypass API-key
scopes; API keys need `runs:read` or `runs:write`. Authorization is rechecked inside run
creation/cancellation transactions.

| Method | Path                                                               | Scope        | Behavior                                                                                                                            |
| ------ | ------------------------------------------------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/workspaces/:workspaceId/workflows/:workflowId/runs`       | `runs:write` | Body `{ version?, input?, budget?, idempotencyKey? }`; creates/materializes a run. `201` created, `200` identical idempotent retry. |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs`                             | `runs:read`  | Bounded metadata list (`limit` 1–100, `offset`); omits `input`/`output`/`error`.                                                    |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId`                      | `runs:read`  | Run status/input/output/error/version.                                                                                              |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/tasks`                | `runs:read`  | Task states/outputs/errors/effect-safety classification.                                                                            |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/tasks/:taskId`        | `runs:read`  | Task plus attempt history/fence tokens.                                                                                             |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/events?after=&limit=` | `runs:read`  | Keyset append-only event history.                                                                                                   |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/budget`               | `runs:read`  | Limits, reserved/used counters, call counts; exact cost strings.                                                                    |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/budget/reservations`  | `runs:read`  | Bounded durable reservation ledger (`limit` 1–200).                                                                                 |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/history?limit=`       | `runs:read`  | Bounded flight-recorder read model (run/tasks/attempts/calls/agents/checkpoints/events/budget).                                     |
| `POST` | `/api/v1/workspaces/:workspaceId/runs/:runId/replays`              | `runs:write` | Creates an immutable recorded-output replay for a terminal run.                                                                     |
| `GET`  | `/api/v1/workspaces/:workspaceId/runs/:runId/replays`              | `runs:read`  | Lists replay records.                                                                                                               |
| `GET`  | `/api/v1/workspaces/:workspaceId/replays/:replayId`                | `runs:read`  | Returns one replay record and bounded transcript.                                                                                   |
| `POST` | `/api/v1/workspaces/:workspaceId/runs/:runId/cancel`               | `runs:write` | Requests cancellation.                                                                                                              |

Run statuses: `pending`, `running`, `succeeded`, `failed`, `cancel_requested`, `cancelled`, `needs_attention`.
Task statuses: `pending`, `ready`, `running`, `retry_wait`, `succeeded`, `failed`, `cancelled`, `unknown_outcome`.
Attempt states: `running`, `succeeded`, `failed`, `expired`, `cancelled`, `unknown_outcome`.

`llm` workflow node config accepts `provider` (default `simulated`), `model`, `prompt`, optional
`systemPrompt`, `temperature`, `maxOutputTokens`, and `responseFormat` (`text`, `json_object`, or
`json_schema`). The worker resolves provider names against its local adapter registry. There is no
HTTP endpoint that writes or reads provider credentials.

`agent` workflow node config accepts `agent`, optional `instructions`/`systemPrompt`, `provider`
(default `simulated`), `model`, an allowlisted `tools` array (default none), optional
`responseFormat`, and bounded `maxIterations`/`maxModelCalls`/`maxToolCalls`/
`maxDurationSeconds`/`maxContextBytes`. Agent tools are the local deterministic set shipped in
`@resumable/agent`; model output cannot add tools. Model/tool/checkpoint evidence is exposed through
the flight-recorder history endpoint.

### Run budgets

`budget` is an optional run-creation object with non-negative integer fields:
`tokenLimit`, `costLimitMicros` (integer micro-units), `modelCallLimit`, and `toolCallLimit`.
The budget is inserted atomically with the run. Model calls and tool calls (agent or standalone
`tool` workflow nodes) reserve under a run-budget row lock before invoking a provider/tool. A limit rejection is a definitive failure with
`BUDGET_EXHAUSTED`, `BUDGET_MODEL_CALL_LIMIT`/`BUDGET_TOOL_CALL_LIMIT`, or
`BUDGET_PRICING_UNAVAILABLE` for a monetary budget without active `model_pricing`. Provider-reported
usage reconciles token counts. Cost is an integer-micro estimate. Incomplete priceable usage retains
the reserved cost; accounting saturation is recorded in the execution journal.
Reservations record `source` (`model`, `agent_tool`, `node_tool`) and are `reserved`, `reconciled`,
`released`, or `unknown`; uncertain outcomes consume the reserved estimate conservatively.

### Human approvals and operator resolution

An approval waits with task status `waiting_approval`; the attempt is released and no worker slot or
lease remains held. Owners and members may approve through a session; API keys require
`approvals:write` (and `approvals:read` for inspection). Decision bodies require `decision`,
`reason`, and `idempotencyKey`. Reusing the key returns the existing terminal approval only for the
same decision; a different decision with that key returns HTTP 409. Expiry/cancellation transition
the task and run explicitly. Decisions/expiry/cancellation are serialized on the run row, and the
approval history is append-only.

Operator resolution requires a current workspace owner. An API key also needs `runs:resolve`.
Writes check the owner role within their transaction. Actions are
`terminate`, `confirm_failure`, `attest_task_outcome` (unknown task + outcome + evidence), and
`resume_safe` (only pure/idempotent unknown tasks with no unresolved dispatched calls and no terminal
agent execution). Each submission requires a reason and idempotency key and is append-only. A reused
key returns the original resolution only when action/task/outcome match; conflicting reuse is 409.
Safe resume/attestation re-arm eligible cancelled descendants and grant an explicit
`operator_attempt_allowance`, so an exhausted task can execute again without rewriting its attempt
history. Operator-attested outcomes are not provider-confirmed; charges are not silently released.

### SSE execution stream

`GET .../runs/:runId/stream` sends `text/event-stream`. It emits an initial `snapshot` (run, tasks,
budget, approvals, lastEventId), then durable `execution` events with stable IDs, fresh snapshots
after event batches, and heartbeats. API-key clients need `approvals:read` for approval snapshot
details. Execution history may still include approval-related events and task outputs under
`runs:read`. Reconnect with `after` or `Last-Event-ID` set to the last delivered event ID. The
snapshot's high-water mark describes database state. Cursors fit PostgreSQL `bigint`. Admission is
limited to 100 streams per API process and 20 per workspace, including streams opening their first
snapshot. Backpressured or disconnected clients release their slots. A five-second recheck emits
`authentication_revoked` for session/API-key loss, `authorization_revoked` for membership/scope loss,
and `stream_unavailable` for other failures. Polling is used over PostgreSQL execution events; there
is no unbounded in-memory queue.

### Flight recorder and replay

The history endpoint is authenticated, workspace-scoped, and bounded. It treats prompts, responses,
tool data, checkpoints, and task outputs as sensitive, redacts common credential-bearing keys, and
marks payloads `sensitive: true`. It is not a full archival export.

Recorded-output replay requires a terminal run and the exact immutable workflow version. It reads
recorded model/tool/checkpoint data only; it constructs no provider/tool executor and does not mutate
source history. Replay status is `succeeded`, `missing_recordings`, `diverged`, or `failed`. It is
reconstruction, not live re-execution, and does not claim deterministic LLM reproduction.

`input` is validated against the immutable workflow version's input definitions before canonical
hashing. The submitted and normalized payloads (including defaults) must be at most 65,536 bytes and
contain only PostgreSQL-compatible JSON text. Same idempotency key + same request returns the
original run; a different request hash returns `409`.

Before an executor runs, the task attempt receives a durable, fenced admission. Cancellation that
wins before admission prevents the effect from starting; admission that wins is preserved. An
admitted in-flight pure/idempotent attempt may finish durably. Admitted `non_idempotent`/`unknown`
effects that fail, crash, or lose their lease become `unknown_outcome`/`needs_attention` instead of
being retried. Cancellation records `run_cancel_requested` and `unsafe_effect_in_flight` events; every
admitted attempt records `effect_admitted`. `needs_attention` is terminal and requires operator
intervention (resolution tooling is deferred).

Agent executions additionally emit `agent_started`, `agent_checkpoint`, `agent_tool_call_started`,
`agent_tool_call_finished`, and `agent_finished`; model calls emit `model_call_started` and
`model_call_finished`. Unresolved model calls or unsafe tool calls become `unknown_outcome` and are
not automatically repeated.

Runtime outputs must be JSONB-compatible: NUL/lone surrogates, non-finite numbers,
bigint/functions/symbols/undefined, accessors, non-plain objects, excessive depth/size, and unsafe
exponent expansion are rejected. Accepted outputs are cloned before persistence. See
[ADR 0010](../adr/0010-executor-admission-and-data-boundaries.md).

## Error contract

Unknown routes and unexpected errors use one JSON envelope:

```json
{
  "statusCode": 404,
  "code": "HTTP_404",
  "error": "Not Found",
  "message": "Cannot GET /api/v1/unknown",
  "path": "/api/v1/unknown",
  "method": "GET",
  "requestId": "3c319e92-2033-4bd3-a847-588789c5bb69",
  "timestamp": "2026-12-07T17:42:45.607Z"
}
```

- HTTP status codes are preserved for `HttpException`.
- Unknown exceptions become HTTP 500 with `code: "INTERNAL_ERROR"`.
- Outside `NODE_ENV=development`, every 5xx response uses a generic message and standard title. The
  default when `NODE_ENV` is omitted is `production`.
- Stack traces, internal paths, and exception messages are not returned.
- Query strings are excluded from `path`, the 404 message, and request logs.
- Fastify parser errors (malformed JSON, unsupported media type) are normalized through the Nest
  filter. Malformed URL targets use Fastify's `frameworkErrors` hook and return the same envelope.
- Node HTTP parser-level failures occur before a request ID exists and cannot be correlated by
  application code.

Readiness 503 is a normal health response with a safe `checks` body; it is not passed through the
exception filter.

## Request IDs and observability

- Fastify generates a UUID v4 for every request with `randomUUID()`.
- `requestIdHeader: false`; client-supplied IDs are ignored.
- `x-request-id` is returned on every Fastify-handled response. Node HTTP parser-level failures occur before a request ID exists.
- Error bodies include the same ID as `requestId`.
- Fastify/Pino request, completion, and 5xx error logs include the same ID as `reqId`.
- Query strings are stripped from request logs and filter logs.
- Request bodies, cookies, authorization headers, and arbitrary headers are not logged.
- `LOG_LEVEL` controls Fastify/Pino, not Nest lifecycle logs.

## Database failure behavior

- API startup requires valid configuration but not a reachable database.
- The `pg` pool is lazy; the HTTP listener can start while PostgreSQL is down.
- Readiness returns 503 until a bounded `SELECT 1` succeeds again.
- Each probe is independent; recovery after PostgreSQL restart was verified.
- API shutdown closes the pool through `OnApplicationShutdown`.
- No migrations run at startup.

## curl cookbook

```bash
# Liveness
curl -i http://127.0.0.1:4000/api/v1/health/live

# Readiness
curl -i http://127.0.0.1:4000/api/v1/health/ready

# Unknown route: query string is not reflected
curl -i 'http://127.0.0.1:4000/api/v1/unknown?token=SECRET-QUERY-TOKEN'

# Client request ID is ignored
curl -i -H 'x-request-id: client-supplied-id' \
  http://127.0.0.1:4000/api/v1/health/live
```

## Future API surfaces — not implemented

| Capability                     | Possible surface (illustrative only)    | Status                          |
| ------------------------------ | --------------------------------------- | ------------------------------- |
| Workflow definition management | Workspace workflow/version endpoints    | Implemented (Stage 4)           |
| Run creation and inspection    | Workspace run/task/event endpoints      | Implemented (Stage 5)           |
| Agent/model execution history  | Flight-recorder read API                | Implemented (Stage 10)          |
| Budgets and cost ledger        | Run budget/usage API                    | Implemented (Stage 10)          |
| Recorded-output replay         | Replay creation/inspection API          | Implemented (Stage 10)          |
| Pricing management             | Undecided; no pricing routes            | Deferred (operator SQL)         |
| Human approvals                | Undecided; no approval routes exist     | Later                           |
| Metrics / observability export | Undecided; no `/metrics` route exists   | Deferred                        |
| CORS preflight                 | No `OPTIONS` policy configured          | Deferred until a browser client |
| API version 2                  | Same versioning mechanism, no v2 routes | Future; unscheduled             |

## Related documents

- [Database reference](DATABASE_REFERENCE.md)
- [Request lifecycles](REQUEST_LIFECYCLES.md)
- [Development journey](DEVELOPMENT_JOURNEY.md)
- [Testing reference](TESTING_REFERENCE.md)
- [ADR 0002: HTTP API Runtime Foundation](../adr/0002-api-runtime-foundation.md)
- [ADR 0003: PostgreSQL and Kysely Database Foundation](../adr/0003-postgresql-kysely.md)
- [ADR 0004: Audit 01 Remediation](../adr/0004-audit-01-remediation.md)
- [ADR 0005: Authentication and Workspaces](../adr/0005-authentication-workspaces.md)
- [ADR 0006: Workflow Definitions and DAG Validation](../adr/0006-workflow-definitions-dag-validation.md)
- [ADR 0007: Durable Execution State Machines](../adr/0007-durable-execution-state-machines.md)
- [Stage 2 checkpoint](../stages/STAGE_02_POSTGRESQL_KYSELY.md)
- [Stage 3 checkpoint](../stages/STAGE_03_AUTH_WORKSPACES.md)
- [Stage 4 checkpoint](../stages/STAGE_04_WORKFLOW_DEFINITIONS.md)
- [Stage 5 checkpoint](../stages/STAGE_05_DURABLE_EXECUTION.md)
- [Stage 6 checkpoint](../stages/STAGE_06_DISTRIBUTED_WORKERS.md)
- [Stage 7 checkpoint](../stages/STAGE_07_LEASES_RECOVERY.md)
- [ADR 0010: Executor Admission and Data Boundaries](../adr/0010-executor-admission-and-data-boundaries.md)
- [ADR 0011: Provider-Agnostic LLM Execution](../adr/0011-provider-agnostic-llm-execution.md)
- [Stage 8 checkpoint](../stages/STAGE_08_LLM_PROVIDERS.md)
- [ADR 0012: Durable Agent Execution](../adr/0012-durable-agent-execution.md)
- [Stage 9 checkpoint](../stages/STAGE_09_AGENTS.md)
- [ADR 0013: Budgets, Flight Recorder, and Replay](../adr/0013-budgets-flight-recorder-replay.md)
- [Stage 10 checkpoint](../stages/STAGE_10_BUDGETS_REPLAY.md)
- [ADR 0014: Audit 04 AI Runtime Hardening](../adr/0014-audit-04-ai-runtime-hardening.md)
- [ADR 0015: Human Approvals, Operator Resolution, and GitHub](../adr/0015-human-approvals-operator-resolution-github.md)
- [Stage 11 checkpoint](../stages/STAGE_11_APPROVALS_GITHUB.md)
- [ADR 0016: React Frontend Architecture](../adr/0016-react-frontend-architecture.md)
- [Stage 12 checkpoint](../stages/STAGE_12_FRONTEND.md)
- [ADR 0017: Live Execution Dashboard and SSE](../adr/0017-live-execution-dashboard-sse.md)
- [Stage 13 checkpoint](../stages/STAGE_13_DASHBOARD.md)
- [ADR 0018: Audit 05 Platform Hardening](../adr/0018-audit-05-platform-hardening.md)
- [ADR 0019: TypeScript SDK, CLI, and Self-Hosted Distribution](../adr/0019-cli-sdk-self-hosting.md)
- [Stage 14 checkpoint](../stages/STAGE_14_DISTRIBUTION.md)
- [SDK reference](SDK_REFERENCE.md)
- [CLI reference](CLI_REFERENCE.md)
- [Audit 05 checkpoint](../stages/AUDIT_05_APPROVALS_GITHUB_FRONTEND.md)
- [Audit 04 checkpoint](../stages/AUDIT_04_AI_RUNTIME.md)
- [Release-audit backlog](RELEASE_AUDIT_BACKLOG.md)
- [Source: bootstrap](../../apps/api/src/bootstrap.ts)
- [Source: database module](../../apps/api/src/database/database.module.ts)

## Audit 02 boundary clarifications

- A bearer header selects API-key authentication without falling back to cookies. Bearer logout
  returns 204 without changing a browser session. Cookie mutations still require session-bound
  CSRF. Removing issuer membership permanently revokes its workspace keys.
- Login and registration may return 429 from a full process-local rate limiter or Argon2 budget.
  Duplicate registration still returns 409.
- Workflow preview and publication apply compact and JSONB storage budgets to the same normalized
  definition. Invalid Unicode or storage overflow reports a safe validation result at preview
  and HTTP 400 at publication. Successful validation establishes structural scheduling
  prerequisites, including ancestry and declared output names.

### Audit 03 run API boundaries

Run list results contain metadata. Run details still include input, output, and error for an
authorized workspace reader. Explicit null input is invalid; omitting input uses the empty object
before application of workflow defaults. The 65,536-byte compact budget applies to both supplied
and normalized input. Validation also bounds depth and PostgreSQL JSON representation and keeps
unknown input key names out of responses. Task summaries include `effectSafety`. Event types include
`effect_admitted` and `unsafe_effect_in_flight`; see ADR 0010 for the admission/cancellation
linearization point.

## Visual workflow drafts (Operation 02)

Under `/api/v1/workspaces/:workspaceId/workflows/:workflowId`, authenticated workspace
members with a browser session can `GET /draft`, `PUT /draft`, and `POST /draft/publish`.
Draft reads and saves return `{ draft, head }`. A save submits `definition`, `layout`,
`sourceVersion`, and `expectedRevision` (zero when absent). A publish submits
`expectedRevision` and `expectedHead`, returning the existing version and graph result.
Revision and head conflicts return HTTP 409. A repeated publication of the same saved revision
returns its prior version. Published version detail may include a separate `layout` object.
