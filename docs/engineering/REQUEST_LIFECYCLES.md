# Request and Process Lifecycles

The Stage 15 audit records two additional lifecycle boundaries. Sensitive operator resolution checks
the current workspace role during its write transaction. Stream admission reserves a process and
workspace slot before its first database read, preserves Fastify headers when taking over the raw
response, and releases the slot on disconnect. During application shutdown the stream service closes
open streams ahead of Fastify listener disposal. See [Final Security Audit](FINAL_SECURITY_AUDIT.md).

This document traces what actually happens in the Stage 7 system: API startup/shutdown, worker
claim/execute/recovery lifecycles, durable admission, cancellation evidence, retries, unknown
outcomes, database startup/readiness/failure/recovery, migrations, and pool shutdown. It is based on
`apps/api/src`, `apps/worker/src`, `packages/database/src`, `packages/engine/src`,
`packages/execution/src`, and their tests.

## 1. Startup

### Entry points

| Entry point                     | Purpose                                                                |
| ------------------------------- | ---------------------------------------------------------------------- |
| `node dist/main.js`             | Compiled production process.                                           |
| `nest start --watch`            | Nest CLI development process using the `tsc` builder.                  |
| `createApplication()` in tests  | Builds the same application without `main.ts`, then listens on port 0. |
| `packages/database/dist/cli.js` | Manual migration `latest`, `status`, and `down` process.               |

Production and tests both call `createApplication()` from `src/bootstrap.ts`. Tests do not construct
a parallel application with different configuration.

Configuration is validated before the listener starts. `DATABASE_URL` and pool settings are required
and validated, but the `pg` pool opens connections lazily. A valid but unreachable database
therefore does not prevent startup.

```mermaid
flowchart TD
    A["main.ts / createApplication"] --> B["Fastify adapter + Nest AppModule"]
    B --> C["ConfigModule validates API + DATABASE_*"]
    C -->|invalid| D["Startup rejects; exit 1"]
    C -->|valid| E["DatabaseModule creates pg.Pool + Kysely<br/>no connection opened yet"]
    E --> F["HTTP listener on HOST:PORT"]
    F --> G["Readiness can later report 503 until probe succeeds"]
```

### Startup failure logging

`NestFactory` is given `SafeNestLogger`. Initialization errors are reduced to `errorName`/`errorCode`
metadata; no exception message, cause, or stack is serialized. `main.ts` catches the rejection and
logs only a stable classification before exiting 1. The same logger remains active for Nest lifecycle
messages, with credential-like string redaction.

### Startup sequence

```mermaid
sequenceDiagram
    autonumber
    participant Node as Node.js process
    participant Main as main.ts
    participant Boot as bootstrap.ts
    participant Nest as NestFactory
    participant Config as ConfigModule + Zod
    participant App as AppModule
    participant Fastify as Fastify adapter

    Node->>Main: load dist/main.js (ESM)
    Main->>Main: import 'reflect-metadata'
    Main->>Boot: createApplication()
    Boot->>Boot: import 'reflect-metadata'
    Boot->>Fastify: new FastifyAdapter({ logger, genReqId, requestIdHeader: false })
    Boot->>Nest: create(AppModule, adapter, { abortOnError: false })
    Nest->>Config: forRoot({ isGlobal, cache, validationSchema })
    Config->>Config: load optional .env, merge process.env
    Config->>Config: Zod parse/coerce/default
    alt invalid configuration
        Config-->>Nest: throw Config validation error
        Nest-->>Boot: rejected promise
        Boot-->>Main: rejected promise
        Main->>Main: log "Resumable API failed to start: ..."
        Main->>Node: process.exit(1)
    else valid configuration
        Config-->>Nest: validated environment
        Nest->>App: instantiate ConfigModule, HealthModule, filter
        App-->>Nest: graph ready
        Nest-->>Boot: NestFastifyApplication
        Boot->>Boot: configureApplication(app)
        Boot->>Fastify: set api prefix + URI v1
        Boot->>Fastify: apply LOG_LEVEL
        Boot->>Fastify: add onRequest x-request-id hook
        Boot->>Nest: enableShutdownHooks()
        Boot-->>Main: app
        Main->>Config: getOrThrow HOST, PORT
        Main->>Fastify: listen(port, host)
        Main->>Main: log listening address
    end
```

### Exact code call chain

```text
node dist/main.js
└── main.ts
    ├── import 'reflect-metadata'
    ├── bootstrap()
    │   ├── new Logger('Bootstrap')
    │   ├── createApplication()
    │   │   ├── createFastifyAdapter()
    │   │   │   └── new FastifyAdapter({
    │   │   │         logger: { level: 'info', serializers: { req } },
    │   │   │         genReqId: () => randomUUID(),
    │   │   │         requestIdHeader: false
    │   │   │       })
    │   │   ├── NestFactory.create(AppModule, adapter, { abortOnError: false })
    │   │   │   └── AppModule
    │   │   │       ├── ConfigModule.forRoot({ isGlobal, cache, validationSchema })
    │   │   │       ├── HealthModule
    │   │   │       │   ├── HealthController
    │   │   │       │   └── HealthService
    │   │   │       └── APP_FILTER -> AllExceptionsFilter
    │   │   └── configureApplication(app)
    │   │       ├── app.setGlobalPrefix('api')
    │   │       ├── app.enableVersioning({ type: URI, defaultVersion: '1' })
    │   │       ├── fastify.log.level = LOG_LEVEL
    │   │       ├── fastify.addHook('onRequest', ...)
    │   │       └── app.enableShutdownHooks()
    │   ├── app.get(ConfigService)
    │   ├── configService.getOrThrow('HOST')
    │   ├── configService.getOrThrow('PORT')
    │   ├── app.listen(port, host)
    │   └── logger.log('Resumable API listening on ...')
    └── catch -> logger.error(...); process.exit(1)
```

### Why `abortOnError: false` matters

Nest's default `abortOnError: true` handles initialization errors inside Nest's own exception zone and
can exit the process before `main.ts` can act. With `abortOnError: false`, a startup rejection travels
back through the reusable `createApplication()` factory. `main.ts` logs one concise failure message
and exits with code 1. Nest still writes the initialization stack to the server log; that stack is
not sent to HTTP clients.

### Startup failure contract

Actual invalid-configuration output recorded during Stage 1:

```text
Error: Config validation error: PORT: Invalid input: expected number, received NaN
Resumable API failed to start: Config validation error: PORT: Invalid input: expected number, received NaN
```

- Exit code: `1`.
- The invalid value (`not-a-port`) was not printed.
- The listener never bound a port.

## 2. Configuration lifecycle

### Inputs and precedence

```mermaid
flowchart LR
    ENV["Process environment<br/>(highest precedence)"] --> MERGE["ConfigModule merge"]
    DOTENV["Optional .env in process cwd"] --> MERGE
    MERGE --> ZOD["Zod environmentSchema"]
    ZOD -->|"valid"| CS["ConfigService<br/>typed values"]
    ZOD -->|"invalid"| FAIL["Reject startup<br/>exit 1"]
    CS --> LOG["configureApplication:<br/>LOG_LEVEL"]
    CS --> MAIN["main.ts:<br/>HOST, PORT"]
    CS --> FILTER["AllExceptionsFilter:<br/>NODE_ENV"]
```

`ConfigModule.forRoot()` is global, caches reads, and uses `validationSchema: environmentSchema`.
Process environment values override `.env` values. The API package scripts run with `apps/api` as
their working directory, so they load `apps/api/.env`. A manually launched `dist/main.js` uses its
own current working directory.

### Schema

| Variable                           | Schema                                   | Default      | Runtime effect                                              |
| ---------------------------------- | ---------------------------------------- | ------------ | ----------------------------------------------------------- |
| `NODE_ENV`                         | enum `development`, `test`, `production` | `production` | Controls 5xx message/title exposure and production cookies. |
| `CORS_ORIGINS`                     | exact http(s) origins                    | empty        | Empty disables CORS.                                        |
| `SESSION_TTL_HOURS`                | 1–720                                    | `168`        | Absolute browser session lifetime.                          |
| `AUTH_RATE_LIMIT_MAX`              | 1–1000                                   | `10`         | Failed login attempts per IP+email/window.                  |
| `AUTH_LOGIN_IP_RATE_LIMIT_MAX`     | 1–1000                                   | `30`         | Login attempts per IP/window, across emails.                |
| `AUTH_REGISTRATION_RATE_LIMIT_MAX` | 1–1000                                   | `30`         | Registrations per IP/window.                                |
| `AUTH_RATE_LIMIT_WINDOW_SECONDS`   | 1–86400                                  | `60`         | Fixed window.                                               |
| `HOST`                             | trimmed non-empty string                 | `127.0.0.1`  | Bind address.                                               |
| `PORT`                             | coerced integer, 1–65535                 | `4000`       | Listener port.                                              |
| `LOG_LEVEL`                        | enum `fatal` through `silent`            | `info`       | Fastify/Pino threshold, applied after validation.           |

Zod strips unknown keys and converts string environment values to runtime types. The schema is
exported as `environmentSchema`; `Environment` is inferred from it.

### Ordering detail

The Fastify logger is created with level `info` before configuration validation. After Nest
initializes `ConfigModule`, `configureApplication()` sets `fastify.log.level` to the validated
`LOG_LEVEL`. This means invalid configuration can still produce startup output at the initial level,
while valid configuration immediately applies the requested threshold.

### Safety default in the filter

The filter reads `NODE_ENV` through `ConfigService` and falls back to `'production'` if the value is
missing. The schema default is `production`; `.env.example` opts into development locally. If
configuration resolution is ever incomplete, 5xx details remain hidden.

## 3. HTTP request lifecycle

### Successful health request

```mermaid
sequenceDiagram
    autonumber
    participant Client
    participant Fastify
    participant Pino
    participant Nest as Nest router
    participant HC as HealthController
    participant HS as HealthService

    Client->>Fastify: GET /api/v1/health/live
    Fastify->>Fastify: assign req.id via genReqId() = randomUUID()
    Fastify->>Fastify: onRequest hook: reply.header('x-request-id', req.id)
    Fastify->>Pino: request log (reqId, method, pathname, host, remote address)
    Fastify->>Nest: matched route /api/health/live, version 1
    Nest->>HC: getLiveness()
    HC->>HS: getLiveness()
    HS-->>HC: { status, service, timestamp, uptimeSeconds }
    HC-->>Nest: plain object
    Nest-->>Fastify: JSON serialization
    Fastify-->>Client: 200, content-type application/json#59; charset=utf-8, x-request-id
    Fastify->>Pino: completion log (same reqId, status code)
```

### Routing and versioning

- Global prefix: `api`.
- Versioning: URI, default version `1`.
- Controller path: `health`.
- Handler paths: `live`, `ready`.

Nest logs the internal route mapping as `/api/health/live` with version `1`; the effective client URL
is `/api/v1/health/live`.

### Request logging

The Fastify request serializer logs:

```text
method
url (query string stripped)
host
remoteAddress (request.ip)
remotePort
```

Pino adds `reqId`. The serializer deliberately omits headers, cookies, bodies, and query strings.
Completion logs include the response status; 5xx error logs add the exception, status code, method,
and pathname.

### No body parsing requirement

The health handlers take no parameters and define no body schema. They do not read the request body.
There is no global validation pipe, authentication guard, interceptor, or middleware in Stage 1.

### Response construction

`HealthService` returns plain objects; Nest serializes them. No custom serializer, envelope, or
compression is applied to success responses. The only response header added by Resumable code is
`x-request-id`.

## 4. Error lifecycle

### Decision flow

```mermaid
flowchart TD
    E["Exception reaches AllExceptionsFilter.catch"] --> S{"HttpException?"}
    S -->|"yes"| HS["statusCode = exception.getStatus()"]
    S -->|"no"| H500["statusCode = 500"]
    HS --> P["pathname = request.url without query"]
    H500 --> P
    P --> D{"HttpException?"}
    D -->|"yes"| DESCRIBE["describeHttpException:<br/>string response -> status title + message<br/>object response -> error/message if usable"]
    D -->|"no"| PLAIN["error = status title<br/>message = exception.message or Unknown error"]
    DESCRIBE --> SAN{"5xx and NODE_ENV != development?"}
    PLAIN --> SAN
    SAN -->|"yes"| GENERIC["error = standard status title<br/>message = 'An unexpected error occurred.'"]
    SAN -->|"no"| KEEP["keep computed title/message"]
    GENERIC --> LOG{"5xx?"}
    KEEP --> LOG
    LOG -->|"yes"| ERRLOG["request.log.error({ err, statusCode, method, url: pathname })"]
    LOG -->|"no"| SENT
    ERRLOG --> SENT{"reply.sent or raw.headersSent?"}
    SENT -->|"yes"| STOP["return without a second response"]
    SENT -->|"no"| Q{"message is string and URL had a query?"}
    Q -->|"yes"| STRIP["replace request.url with pathname in message"]
    Q -->|"no"| BODY
    STRIP --> BODY["build envelope"]
    BODY --> REPLY["httpAdapter.reply(reply, body, statusCode)"]
```

### Call chain

```text
handler throws
└── Nest exception layer
    └── AllExceptionsFilter.catch(exception, host)
        ├── httpAdapterHost.httpAdapter
        ├── host.switchToHttp().getRequest<FastifyRequest>()
        ├── host.switchToHttp().getResponse<FastifyReply>()
        ├── statusCode = HttpException ? getStatus() : 500
        ├── pathname = request.url.split('?')[0] || request.url
        ├── hideInternalDetails = NODE_ENV !== 'development'
        ├── describeHttpException(...) or plain-error branch
        ├── if 5xx && hideInternalDetails -> generic title/message
        ├── if 5xx -> request.log.error(...)  // before the sent check
        ├── if reply.sent || reply.raw.headersSent -> return
        ├── if message is string and URL had query -> rewrite URL to pathname
        ├── build { statusCode, error, message, path, method, requestId, timestamp }
        └── httpAdapter.reply(reply, body, statusCode)
```

### Error classes and observable behavior

| Input                                    | Status | `error`                    | `message` (non-development)      |
| ---------------------------------------- | ------ | -------------------------- | -------------------------------- |
| Unknown route                            | `404`  | `Not Found`                | `Cannot GET <pathname>`          |
| Plain `Error`                            | `500`  | `Internal Server Error`    | `An unexpected error occurred.`  |
| `InternalServerErrorException('secret')` | `500`  | `Internal Server Error`    | `An unexpected error occurred.`  |
| Future 4xx `HttpException`               | 4xx    | Nest response/status title | Nest response message, preserved |
| Future 4xx with string response          | 4xx    | Standard status phrase     | The string response              |
| Future 4xx with `message: string[]`      | 4xx    | Nest response/status title | The string array, preserved      |

In development, the 5xx sanitization branch is skipped, so exception messages are exposed. Stack
traces are never placed in the HTTP body.

### Query-string handling

Three separate mechanisms prevent query-string reflection:

1. `path` is built from `request.url.split('?')[0]`.
2. The 404 message is rewritten from the full `request.url` to the pathname.
3. The Fastify request serializer logs only the pathname.

The 404 test sends `?token=SECRET-QUERY-TOKEN` and asserts the token is absent from the serialized
response body. A live smoke check verified it is absent from logs.

### Post-send failures

The filter logs 5xx errors **before** checking `reply.sent`/`reply.raw.headersSent`. If a response has
already started, it returns without attempting a second response, but the failure is still visible in
the logs. This matters for streaming or partially written responses, where a silent error would
otherwise leave a corrupted response with no diagnostic.

### What the filter does not do

- It does not add caching, CORS, or security headers.
- It does not log request bodies, cookies, authorization headers, or arbitrary headers.
- It does not map domain-specific error codes; no domain errors exist yet.
- It does not handle low-level server failures that occur outside Nest's exception pipeline.

## 4b. Authentication and workspace request lifecycle (Stage 3)

```mermaid
sequenceDiagram
    participant Client
    participant Fastify
    participant AuthGuard
    participant Cookie as CookieService
    participant Auth as AuthService
    participant DB as PostgreSQL
    participant WS as WorkspaceGuard
    participant Service as Domain service

    Client->>Fastify: POST /api/v1/workspaces/:id/workflows
    Fastify->>AuthGuard: request + cookies/auth header
    alt Authorization: Bearer
        AuthGuard->>Auth: authenticateApiKey(token)
        Auth->>DB: key_prefix lookup + hash compare + current membership
    else session cookie
        AuthGuard->>Auth: authenticateSession(token)
        Auth->>DB: token_hash + expiry/revocation + user
        AuthGuard->>Cookie: read CSRF cookie
        AuthGuard->>AuthGuard: verify x-csrf-token and session CSRF hash
    end
    AuthGuard-->>Fastify: attach principal
    Fastify->>WS: workspace membership/role check
    WS->>DB: membership (session) or key workspace binding
    WS-->>Fastify: attach workspace role
    Fastify->>Service: authorized operation
    Service->>DB: workspace-filtered query/transaction
```

### Registration and login

- `POST /auth/register` validates the body, consumes the registration IP bucket, hashes the password
  with Argon2id, inserts the user and a session in one transaction, then sets session/CSRF cookies.
  A concurrent duplicate email is rejected by the unique constraint and mapped to `409`.
- `POST /auth/login` consumes a per-IP bucket and an IP+email account bucket, verifies the password (or a dummy hash for an
  unknown user), creates a new session, and sets cookies. Invalid credentials always return the same
  `401` message. A successful login resets only its login bucket.
- Session tokens are 256-bit opaque values; only SHA-256 digests are stored.

### Cookie-authenticated mutations and CSRF

For `POST`/`PATCH`/`DELETE`, `AuthGuard` requires `x-csrf-token` to match the CSRF cookie and the
session's stored CSRF digest. The session cookie is HTTP-only; the CSRF cookie is intentionally
readable by the browser. API-key requests use `Authorization: Bearer` and skip CSRF.

### Expiration, revocation, and logout

`authenticateSession` selects only sessions with `revoked_at IS NULL` and `expires_at > now()`.
`POST /auth/logout` marks the current session revoked and clears both cookies. Expired/revoked
session rows remain until a future cleanup policy.

### Workspace authorization

`WorkspaceGuard` resolves membership (session) or the API key's workspace binding and current
creator membership (API key). It attaches the role and enforces `owner` metadata where required.
Membership mutations lock the workspace row inside a transaction. A PostgreSQL trigger rejects
last-owner removal/demotion as a database backstop.

### API keys

API-key authentication uses a public prefix lookup plus a timing-safe SHA-256 comparison. A valid key
is workspace-bound, resolves the creator's current membership role, and exposes explicit scopes.
Revocation is immediate. Key management itself requires an owner browser session.

### CORS and cookies

`@fastify/cookie` is registered on the shared Fastify instance. CORS is registered only when the
validated `CORS_ORIGINS` allowlist is non-empty; credentials are enabled only for those exact
origins. In production, cookies use the `__Host-` prefix, `Secure`, `Path=/`, `SameSite=Lax`, and no
`Domain`.

### Workflow definition and version lifecycle (Stage 4)

```mermaid
sequenceDiagram
    participant Client
    participant AuthGuard
    participant WorkspaceGuard
    participant ScopesGuard
    participant Controller
    participant Engine as @resumable/engine
    participant Service as WorkflowsService
    participant DB as PostgreSQL

    Client->>AuthGuard: POST .../workflows/:id/versions
    AuthGuard->>WorkspaceGuard: session/API-key principal
    WorkspaceGuard->>ScopesGuard: workspace role
    ScopesGuard->>Controller: workflows:write present or session
    Controller->>Engine: validate + serialize/size limit
    Engine-->>Controller: normalized definition + graph
    Controller->>Service: createVersion
    Service->>DB: BEGIN#59; lock workflow row
    Service->>DB: max(version)+1 insert#59; update workflow#59; COMMIT
    Service-->>Client: version + graph metadata
```

- Definition validation is framework-independent and runs before persistence.
- Invalid graphs/configs/references return `400` with safe field-path messages; no user values are
  echoed.
- `POST /versions` locks the workflow row (`FOR UPDATE`), so concurrent requests receive unique
  sequential version numbers. The unique constraint is a backstop.
- `GET /versions` omits definitions; `GET /versions/:version` returns the exact immutable definition.
- Immutability is enforced by a PostgreSQL trigger; there is no update/delete API.
- Cross-workspace access is denied before the service; every query also filters by workspace ID.

## 4c. Durable run lifecycle (Stage 5)

```mermaid
sequenceDiagram
    participant Client
    participant Runs as RunsController
    participant Store as ExecutionStore
    participant DB as PostgreSQL
    participant Runner as TaskRunner

    Client->>Runs: POST workflow runs
    Runs->>Store: createRun(authorize, version, input, idempotency)
    Store->>DB: BEGIN#59; authorize#59; resolve version#59; validate input
    Store->>DB: insert run + tasks + dependencies + events#59; COMMIT
    Runner->>Store: claimTask(worker, lease)
    Store->>DB: lock run FOR SHARE#59; lock ready task SKIP LOCKED
    Store->>DB: insert fenced attempt#59; mark task running#59; COMMIT
    Runner->>Runner: execute built-in with no open transaction
    Runner->>Store: completeSuccess/Failure(claim)
    Store->>DB: lock run#59; verify attempt/fence/lease
    Store->>DB: update attempt/task, schedule dependents, events, finalize#59; COMMIT
```

### Run creation and idempotency

Run creation authorizes inside the transaction, resolves the requested/latest immutable version,
validates runtime input, materializes tasks and dependency edges in topological order, marks roots
ready, and writes events atomically. A unique `(workspace_id, idempotency_key)` plus request hash
returns the original run for identical retries and conflicts on changed input.

### Claim and scheduling

Claiming locks the run `FOR SHARE` and a ready task with `FOR UPDATE SKIP LOCKED`, inserts a
fenced attempt, and commits before execution. Completion/failure locks the run `FOR UPDATE`, verifies
attempt/fence/lease/task ownership, updates state and events in one transaction, schedules newly
satisfied dependents, and finalizes the run. Lock order is run → task → attempt.

### Failure, cancellation, unknown outcomes

- Task failure marks the run failed and cancels non-terminal tasks.
- Cancellation marks the run `cancel_requested`, cancels queued work, allows an in-flight attempt to
  finish, and finalizes `cancelled` when no active tasks remain.
- An unknown external outcome marks the task `unknown_outcome` and the run `needs_attention`; it is
  never automatically retried.

### Admission and cancellation evidence (Audit 03)

```mermaid
sequenceDiagram
    participant W as Worker
    participant DB as PostgreSQL
    participant C as Cancellation
    W->>DB: claim commit
    W->>DB: recordEffectSafety (run SHARE, fence, effect_started_at, effect_admitted)#59; COMMIT
    W->>W: executor starts only after commit
    C->>DB: run FOR UPDATE#59; cancel_requested + unsafe_effect_in_flight events
    W->>DB: success/failure/unknown with fence + live lease
```

- If cancellation commits before admission, admission sees a non-`running` run and refuses; no
  external effect starts.
- If admission commits first, cancellation preserves `effect_started_at` evidence and records
  unsafe in-flight events. Completion records the result; crash/lease expiry moves unsafe effects to
  `unknown_outcome`/`needs_attention`.
- Admission, claim, completion, cancellation, and recovery share the run → attempt → task lock order.

### Stage 5 boundary (historical)

Stage 5 had no separate worker process, heartbeat, lease recovery, or retry scheduling. Stage 6/7
workers now use the same claim/execute/complete path.

### Lease recovery, retries, and unknown outcomes (Stage 7)

```mermaid
sequenceDiagram
    participant Worker as Replacement worker
    participant Store as ExecutionStore
    participant DB as PostgreSQL

    Worker->>Store: recoverExpiredAttempts(batch)
    Store->>DB: select running attempts with lease <= clock_timestamp()
    Store->>DB: lock run FOR UPDATE, attempt/task
    Store->>DB: mark attempt expired#59; retry_wait (budget) or fail/cancel
    Store->>DB: append attempt_expired/task_retry_scheduled/run events
    Worker->>Store: claimTask
    Store->>DB: claim retry_wait when next_attempt_at due
    Worker->>Store: completeSuccess (fence/lease checked)
```

- Retryable failures persist task `retry_wait`, attempt count, and `next_attempt_at`
  (`clock_timestamp()` + exponential backoff + bounded jitter). Permanent/exhausted failures cancel
  non-terminal tasks and fail the run.
- Completion/failure is accepted only from the current attempt/fence/worker with a live lease.
  Expired or superseded workers cannot overwrite replacement results.
- Unknown outcomes become task `unknown_outcome` and run `needs_attention`; recovery does not retry.
- Workers periodically run bounded recovery and run reconciliation alongside task slots.
- Cancellation stops queued work; recovery during cancellation finalizes `cancelled` without a retry.
  Admission that wins the cancellation race is preserved and may require `needs_attention`.
- Exactly-once external effects are not claimed. The executor context carries effect safety and an
  idempotency key for future providers.
- Database outage evidence covers live worker-loop survival, a stopped worker, PostgreSQL restart,
  and a fresh client on the new mapped port; live mid-query reconnection is not proven.

## 4d. Durable LLM model-call lifecycle (Stage 8)

```mermaid
sequenceDiagram
    participant Worker
    participant Runner as TaskRunner
    participant Store as ExecutionStore
    participant LLM as LlmNodeExecutor
    participant Provider

    Worker->>Store: claim task
    Runner->>Store: recordEffectSafety (fenced admission)
    Runner->>LLM: execute(node, inputs, journal)
    LLM->>Store: start model call (attempt/fence/lease/admission)
    Store-->>LLM: dispatched record + model_call_started event
    LLM->>Provider: complete(request, signal)
    alt provider success
        Provider-->>LLM: normalized response
        LLM->>Store: finish succeeded (response/usage/latency/request id)
        LLM-->>Runner: success/output mapping
    else definitive provider error
        Provider-->>LLM: auth/invalid/rate-limit error
        LLM->>Store: finish failed
        LLM-->>Runner: failure (retryable or terminal)
    else ambiguous transport/5xx/timeout
        Provider-->>LLM: no definitive outcome
        LLM->>Store: finish unknown
        LLM-->>Runner: unknown_outcome
    end
    Runner->>Store: fenced task completion
```

- Provider credentials live only in worker environment memory. Requests/responses/events contain no
  authorization headers or keys.
- A dispatched call is durable evidence before the provider request. If the response cannot be
  persisted, or the attempt lease expires/cancellation closes the attempt, the call is marked
  `unknown` and unsafe task outcomes require attention.
- Ambiguous chargeable outcomes are never automatically retried. Definitive auth/invalid-request
  failures may fail immediately; transient rate limits may retry under the persisted retry policy.

## 4e. Durable agent lifecycle (Stage 9)

```mermaid
sequenceDiagram
    participant Worker
    participant Runner as TaskRunner
    participant Store as ExecutionStore
    participant Agent as AgentNodeExecutor
    participant Provider
    participant Tool

    Worker->>Store: claim task
    Runner->>Store: fenced effect admission (idempotent)
    Runner->>Agent: execute(node, inputs, agentJournal)
    Agent->>Store: ensure execution + latest checkpoint
    alt unresolved model or unsafe tool
        Agent->>Store: finish unknown_outcome
        Agent-->>Runner: unknown_outcome
    else resumable
        loop until final answer or limit
            Agent->>Store: start model call (fenced)
            Agent->>Provider: complete(messages, tools)
            Provider-->>Agent: response / normalized error
            Agent->>Store: complete model call + checkpoint
            alt tool calls
                Agent->>Store: start tool call (stable key)
                Agent->>Tool: execute validated arguments
                Tool-->>Agent: result
                Agent->>Store: complete tool call + checkpoint
            else final answer
                Agent->>Store: finish succeeded + final checkpoint
                Agent-->>Runner: success
            end
        end
    end
    Runner->>Store: fenced task completion
```

- One `agent_executions` row owns the conversation, status, counters, and termination reason.
  Checkpoints are append-only and sequence-ordered; terminal executions are immutable.
- A model response/error and its checkpoint commit in one transaction. A tool result/error and its
  checkpoint commit in one transaction. Events are appended in the same transactions.
- On resume, the agent reconstructs state from the latest checkpoint. A dispatched model call or
  `non_idempotent`/`unknown` tool call without a terminal result becomes `unknown_outcome`; it is
  never repeated. Safe (`pure`/`idempotent`) tools may be retried under stable call identities.
- Tool calls are authorized by the workflow's allowlist and validated against declared schemas.
  Model output cannot add tools. Invalid/unauthorized calls are recorded and returned to the model.
- Limit failures end the agent as `failed` (`AGENT_MAX_*`, `AGENT_CONTEXT_LIMIT`). A duration expiry
  during a provider call aborts it and becomes `unknown_outcome` because the charge is uncertain.
- Run cancellation after admission allows the in-flight agent to finish durably; the run finalizes
  as `cancelled`. A stale worker cannot complete a reassigned attempt.

## 4f. Budget and flight-recorder lifecycle (Stage 10)

```mermaid
sequenceDiagram
    participant Run as Run creation
    participant E as Executor
    participant S as ExecutionStore
    participant B as run_budgets
    participant R as reservation
    participant P as Provider/Tool
    participant H as History API

    Run->>B: insert limits with the run
    E->>S: start model/tool call + estimate
    S->>B: lock row FOR UPDATE
    alt limit/pricing rejection
        S-->>E: budget_exhausted / pricing_unavailable
    else admitted
        S->>R: insert reserved
        S->>B: reserved += estimate, call count += 1
        E->>P: invoke
        alt success
            E->>S: finish + provider usage
            S->>R: reconciled
            S->>B: reserved -= estimate, used += actual
        else definitive failure
            E->>S: finish failed
            S->>R: released
        else unknown/crash/lease expiry
            E->>S: finish unknown or recovery
            S->>R: unknown
            S->>B: reserved -> used conservatively
        end
    end
    H->>S: read history/budget/reservations
```

- A run-budget row is inserted atomically with the run; existing runs were backfilled as unlimited.
- Model/tool admission locks one budget row, so concurrent calls for that run serialize. Standalone
  `tool` workflow nodes reserve one tool-call unit just like agent tool calls.
- The token estimate is a byte heuristic; provider usage replaces it when reported. Cost uses the
  exact pricing row in integer micros; no billed total is invented.
- Reservations are append-only and terminal-immutable. Duplicate reconciliation is a no-op.
- Flight-recorder history is authenticated, workspace-scoped, bounded, and key-redacted.

## 4g. Recorded-output replay lifecycle (Stage 10)

```mermaid
sequenceDiagram
    participant Client
    participant API as Runs API
    participant DB as PostgreSQL
    participant Replay as Replay service

    Client->>API: POST runs/:id/replays
    API->>API: authenticate + runs:write + workspace
    Replay->>DB: read run + exact workflow version
    alt run not terminal
        Replay-->>API: 409
    else terminal
        Replay->>DB: read model/tool calls, checkpoints, budget
        alt missing/unknown/dispatched recording
            Replay->>DB: insert replay missing_recordings
        else recorded output disagrees
            Replay->>DB: insert replay diverged + detail
        else complete and consistent
            Replay->>DB: insert replay succeeded + digest
        end
    end
    API-->>Client: replay summary
```

- Replay constructs no provider/tool executor. It only reads recorded data and inserts an immutable
  replay record, so it cannot issue a new request or repeat an external effect.
- It stores the exact source run id and workflow version id, a bounded transcript, and a SHA-256
  digest. Source runs, calls, tasks, events, and budgets are never modified.
- `missing_recordings` and `diverged` are reported explicitly; replay never substitutes a fresh
  provider/tool result.
- Replay is recorded-output reconstruction, not live re-execution or deterministic LLM reproduction.

## 4h. Human approval and operator-resolution lifecycle (Stage 11)

```mermaid
sequenceDiagram
    participant W as Worker
    participant T as TaskRunner
    participant S as ExecutionStore
    participant A as Approval API
    participant O as Owner/Approver

    W->>T: claim human_approval task
    T->>S: requestApprovalAndWait(context, expiry)
    S->>S: insert pending approval + event
    S->>S: attempt succeeded, task waiting_approval, clear attempt
    T-->>W: accepted#59; worker released
    O->>A: approve/reject + reason + idempotency key
    A->>S: lock run/approval/task, terminal decision + event
    alt approved
        S->>S: task succeeded, schedule dependents, finalize run
    else rejected/expired
        S->>S: task failed, cancel downstream, run failed
    end
    O->>S: owner operator resolution (terminate/attest/resume-safe)
```

- A waiting approval holds no worker slot, lease, or transaction.
- Decisions are transactional and idempotent; the same key with a different decision returns 409. Expiry is processed by worker recovery and approval reads.
- Cancellation cancels pending approvals and waiting tasks.
- Unknown-outcome operator attestations are append-only and clearly distinct from provider confirmation;
  unsafe unknown effects cannot be auto-resumed.
- Operator resolution locks the run before validating a duplicate key. Safe resume/attestation grants
  `operator_attempt_allowance` and re-arms eligible cancelled descendants to `pending` before
  dependency scheduling continues.
- Every event-producing transaction acquires the per-run advisory event lock before authorization,
  row locks, budget locks, or reservation locks, preserving commit order without deadlocks.

## 4i. SSE execution stream lifecycle (Stage 13)

```mermaid
sequenceDiagram
    participant Browser
    participant API as Stream API
    participant DB as PostgreSQL

    Browser->>API: GET /runs/:id/stream?after= / Last-Event-ID
    API->>DB: read run/tasks/budget/approvals + max event id
    API-->>Browser: snapshot event
    loop every 500ms
        API->>DB: execution_events id > cursor
        API-->>Browser: execution events with id
        API->>DB: fresh snapshot after batch
        API-->>Browser: snapshot event
    end
    API-->>Browser: heartbeat every 15s
    Browser->>API: reconnect with durable cursor
```

- A separate 5-second recheck (one in flight) emits `authentication_revoked` for session/API-key
  loss, `authorization_revoked` for membership/scope loss, and `stream_unavailable` for other
  failures; the client reacts differently to each.
- Connections are bounded; slow clients are disconnected rather than buffered without bound.
- Cursors and `Last-Event-ID` are bounded to PostgreSQL signed `bigint`.
- Durable PostgreSQL events are the source of truth; no LISTEN/NOTIFY or in-memory event bus is used.

## 4j. SDK/CLI and reverse-proxy lifecycle (Stage 14)

The SDK sends API-key requests to the configured API root and implements the same workspace-scoped
contracts as the web client. The CLI is a thin command layer over the SDK. In the packaged stack,
nginx serves the SPA and proxies `/api/` to the API with buffering/caching disabled and long SSE
timeouts. PostgreSQL, the API, and the worker are internal-only; only the web port is published on
loopback by default. See [DISTRIBUTION_ARCHITECTURE.md](DISTRIBUTION_ARCHITECTURE.md) for the CLI →
SDK → API → PostgreSQL → worker, container, proxy, auth, SSE, and install diagrams.

## 5. Shutdown lifecycle

### Signal flow

```mermaid
sequenceDiagram
    autonumber
    participant OS
    participant Nest
    participant Fastify
    participant Hooks as Shutdown hooks
    participant Process

    OS->>Nest: SIGTERM or SIGINT
    Nest->>Fastify: close HTTP server
    Fastify-->>Nest: socket no longer accepts new connections
    Nest->>Hooks: run OnApplicationShutdown hooks
    Hooks-->>Nest: complete
    Nest->>Process: re-raise termination signal
    Process-->>OS: exit code 143 for SIGTERM
```

`app.enableShutdownHooks()` is called in the shared `configureApplication()` path, so production and
tests use the same setting.

### Verified behavior

- A real integration test starts the app, serves a request, calls `app.close()`, and verifies the
  ephemeral socket no longer accepts connections.
- A test-only `OnApplicationShutdown` provider verifies Nest executes shutdown hooks during close.
- A separately launched compiled process received `SIGTERM`, released port 4000, and exited in 14 ms
  with code 143. Code 143 is the conventional result of Nest re-raising the termination signal after
  closing; it is not a crash.

### Current guarantees and non-guarantees

| Guarantee                                                        | Status                                  |
| ---------------------------------------------------------------- | --------------------------------------- |
| HTTP server stops accepting connections on `app.close()`/signal. | Verified                                |
| `OnApplicationShutdown` hooks run.                               | Verified                                |
| Port is released after signal.                                   | Verified                                |
| In-flight request drain deadline.                                | Not implemented                         |
| Forced connection close after a deadline.                        | Not implemented                         |
| Worker task recovery or checkpoint resumption.                   | Not applicable; no worker/engine exists |

Because the current surface is two fast health handlers, prompt closure is sufficient. Revisit
draining when requests can be long-running.

## 6. Test application lifecycle

`test/helpers/start-test-application.ts` is intentionally thin:

```text
startTestApplication(module?)
├── createApplication(module ?? AppModule)
├── app.listen(0, '127.0.0.1')
├── baseUrl = await app.getUrl()
└── return { app, baseUrl }
```

Properties that matter:

- **Ephemeral port:** `listen(0, ...)` lets the OS choose a free loopback port, avoiding collisions
  with port 4000 or CI jobs.
- **Same bootstrap:** tests exercise prefix, versioning, config, request IDs, logging, filter, and
  shutdown hooks rather than a test-only construction.
- **Explicit teardown:** every HTTP suite closes its app in `afterAll` (guarded against startup
  failure); the production-module isolation test closes its temporary app in `finally`.
- **Test-only modules:** `FailureTestModule` and `LifecycleTestModule` import `AppModule` and add
  controllers/providers. They live under `test/`, which `tsconfig.build.json` excludes.

## 7. Database lifecycle (implemented Stage 2)

### Startup and pool creation

`DatabaseModule.forRoot()` is global. It builds a validated `DatabaseConfig` from `ConfigService`,
then `createDatabase()` creates a `pg.Pool` and `Kysely<Database>`. No connection is opened until the
first query.

### Readiness

```mermaid
sequenceDiagram
    participant Client
    participant API as HealthController
    participant Service as HealthService
    participant Indicator as DatabaseHealthIndicator
    participant Probe as DatabaseReadinessProbe
    participant PG as PostgreSQL

    Client->>API: GET /api/v1/health/ready
    API->>Service: getReadiness()
    Service->>Indicator: check()
    Indicator->>Probe: check(timeout)
    alt admission available
        Probe->>PG: dedicated pg.Client connect + SELECT 1
        alt success
            PG-->>Probe: 1
            Probe-->>Indicator: resolved
            Indicator-->>Service: database up + latency
            Service-->>API: status ready
            API-->>Client: 200
        else unavailable, timeout, or stall
            Probe-->>Indicator: rejected
            Indicator-->>Service: database down + latency
            Service-->>API: status not_ready
            API-->>Client: 503 with safe checks
        end
    else probe already active
        Probe-->>Indicator: ReadinessAdmissionError
        Indicator-->>Service: database down
        API-->>Client: 503 with safe checks
    end
```

The dedicated one-shot `pg.Client` uses `connectionTimeoutMillis`, `statement_timeout`, a hard outer
deadline, and forced socket disposal. `DATABASE_READINESS_MAX_CONCURRENT` (default 1) rejects
overlapping probes instead of queueing them. The application Kysely pool is not used, so readiness
cannot exhaust or wait on business connections. A failure logs a generic warning and returns a safe
check result.

### Failure and recovery

- Dedicated probe failures are surfaced as readiness 503; liveness remains 200.
- The application pool has its own idle-error handler; readiness cannot leak a checked-out client.
- Each readiness request creates and disposes its own client; a timed-out probe closes the socket.
- The regression suite covers silent peers, post-handshake stalls, admission, pool saturation,
  recovery, and in-flight probe shutdown.
- After PostgreSQL restarted, readiness recovered from 503 to 200 without restarting the API.

### Shutdown

```text
SIGTERM/SIGINT
→ Nest shutdown hooks
→ DatabaseLifecycleService cancels and closes readiness before HTTP drain
→ Fastify HTTP server drains requests and closes
→ DatabaseLifecycleService closes application pool
→ optional 5s process deadline is a last-resort bound
```

Nest runs readiness cancellation in `BeforeApplicationShutdown` and pool closure in
`OnApplicationShutdown`. The pool remains available while active HTTP requests drain.

`main.ts` arms a 5-second unref'd process deadline on SIGTERM/SIGINT. Normal shutdown completes
well before it; the deadline prevents an indefinitely hung close. It is not a substitute for
socket/connection cleanup.

### HTTP framework errors

Nest's `APP_FILTER` handles routed exceptions and mapped parser errors. Fastify `frameworkErrors`
handles malformed URL targets before Nest's request hooks; it sets `x-request-id`, strips the query,
and returns the same safe envelope. Node HTTP parser failures occur before a request ID exists and
are explicitly out of correlation scope.

### Safety default in the filter

The filter reads `NODE_ENV` through `ConfigService` and falls back to `'production'`. The schema
default is also `production`; `.env.example` opts into `development` locally. If configuration is
incomplete, 5xx details are hidden.

### Manual migration lifecycle

```mermaid
flowchart LR
    CLI["database CLI"] --> BUILD["build package"]
    BUILD --> ENV["validate DATABASE_URL"]
    ENV --> POOL["create dedicated pool"]
    POOL --> MIG["Kysely Migrator<br/>advisory lock + transaction"]
    MIG --> STATE["kysely_migration"]
    MIG --> CLOSE["pool.end() in finally"]
```

Migration commands are `migrate:latest`, `migrate:status`, and `migrate:down`. API startup never
runs them.

## Related documents

- [API reference](API_REFERENCE.md)
- [Database reference](DATABASE_REFERENCE.md)
- [Development journey](DEVELOPMENT_JOURNEY.md)
- [Testing reference](TESTING_REFERENCE.md)
- [ADR 0002: HTTP API Runtime Foundation](../adr/0002-api-runtime-foundation.md)
- [ADR 0003: PostgreSQL and Kysely Database Foundation](../adr/0003-postgresql-kysely.md)
- [ADR 0004: Audit 01 Remediation](../adr/0004-audit-01-remediation.md)
- [ADR 0005: Authentication and Workspaces](../adr/0005-authentication-workspaces.md)
- [Stage 2 checkpoint](../stages/STAGE_02_POSTGRESQL_KYSELY.md)
- [Stage 3 checkpoint](../stages/STAGE_03_AUTH_WORKSPACES.md)
- [ADR 0006: Workflow Definitions and DAG Validation](../adr/0006-workflow-definitions-dag-validation.md)
- [Stage 4 checkpoint](../stages/STAGE_04_WORKFLOW_DEFINITIONS.md)
- [ADR 0008: Distributed Workers and PostgreSQL Queue](../adr/0008-distributed-workers-postgres-queue.md)
- [Stage 5 checkpoint](../stages/STAGE_05_DURABLE_EXECUTION.md)
- [ADR 0009: Leases, Fencing, Retries, and Recovery](../adr/0009-leases-fencing-retries-recovery.md)
- [ADR 0010: Executor Admission and Data Boundaries](../adr/0010-executor-admission-and-data-boundaries.md)
- [ADR 0011: Provider-Agnostic LLM Execution](../adr/0011-provider-agnostic-llm-execution.md)
- [Stage 8 checkpoint](../stages/STAGE_08_LLM_PROVIDERS.md)
- [ADR 0012: Durable Agent Execution](../adr/0012-durable-agent-execution.md)
- [Stage 9 checkpoint](../stages/STAGE_09_AGENTS.md)
- [ADR 0013: Budgets, Flight Recorder, and Replay](../adr/0013-budgets-flight-recorder-replay.md)
- [Stage 10 checkpoint](../stages/STAGE_10_BUDGETS_REPLAY.md)
- [ADR 0014: Audit 04 AI Runtime Hardening](../adr/0014-audit-04-ai-runtime-hardening.md)
- [ADR 0015: Human Approvals, Operator Resolution, and GitHub](../adr/0015-human-approvals-operator-resolution-github.md)
- [ADR 0018: Audit 05 Platform Hardening](../adr/0018-audit-05-platform-hardening.md)
- [ADR 0019: TypeScript SDK, CLI, and Self-Hosted Distribution](../adr/0019-cli-sdk-self-hosting.md)
- [Stage 14 checkpoint](../stages/STAGE_14_DISTRIBUTION.md)
- [Distribution architecture](DISTRIBUTION_ARCHITECTURE.md)
- [Audit 05 checkpoint](../stages/AUDIT_05_APPROVALS_GITHUB_FRONTEND.md)
- [Stage 11 checkpoint](../stages/STAGE_11_APPROVALS_GITHUB.md)
- [ADR 0017: Live Execution Dashboard and SSE](../adr/0017-live-execution-dashboard-sse.md)
- [Stage 13 checkpoint](../stages/STAGE_13_DASHBOARD.md)
- [Audit 04 checkpoint](../stages/AUDIT_04_AI_RUNTIME.md)
- [Release-audit backlog](RELEASE_AUDIT_BACKLOG.md)
- [Stage 6 checkpoint](../stages/STAGE_06_DISTRIBUTED_WORKERS.md)
- [Stage 7 checkpoint](../stages/STAGE_07_LEASES_RECOVERY.md)

## Audit 02 transaction ordering

Auth lookups qualify the last-use update on active credentials. A workspace write rechecks the
session while holding transaction locks. Owner operations lock the workspace for modification
before checking its current owner. Workflow writes lock the workspace in shared mode, then check
the current membership and lock the active credential. Publication takes an exclusive workflow
lock before allocating the version number. Shared workspace locks let unrelated workflows
advance together while serializing against membership and key management. Reads admitted by the
guards can finish while another request revokes authorization.

## Draft save and publication

A workspace session saves a bounded document using its observed draft revision. The API rechecks
authorization in the write transaction and locks the workflow before comparing revisions.
Publication verifies the expected published head and draft revision, applies the existing
authoritative definition validation, and atomically stores the new version and independent
layout. Retrying a completed draft revision resolves its existing publication.

## Agent final output after tool use

Tool-capable agent requests keep existing provider response-format negotiation during the loop.
After a terminal model response, the executor maps declared outputs using the configured
response format and validates them before the final checkpoint. On re-entry to a completed
agent, validated persisted outputs can be returned without another model or tool dispatch.
