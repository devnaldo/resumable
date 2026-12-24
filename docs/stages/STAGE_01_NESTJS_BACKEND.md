# Stage 1 — NestJS Backend Foundation

- **Date:** 2026-12-06
- **Status:** Implemented, independently reviewed, and verified
- **Review:** Independent internal review completed on 2026-12-07; material findings fixed.
  External Codex review has not been performed.
- **Owner:** Kartik Mohan
- **Next checkpoint:** Database integration (PostgreSQL, Kysely, migrations, and database readiness)

## Objective

Create the first executable Resumable process: a minimal, maintainable, and tested NestJS HTTP API
that can later support database integration, authentication, workflow management, and distributed
execution.

## Scope

### In scope

- Node.js, pnpm, TypeScript 6, NestJS 12, Fastify, ESM/NodeNext, and Vitest compatibility checks.
- NestJS application scaffold under `apps/api`.
- Root module, health module, controller, and service.
- Strict application-level TypeScript configuration and decorator metadata.
- Zod-based environment validation.
- Versioned `/api/v1` HTTP namespace.
- Liveness and readiness endpoints.
- Request IDs, structured Fastify logging, and HTTP error handling.
- Graceful shutdown.
- Vitest unit and real-application HTTP integration tests.
- Development and compiled production server smoke tests.
- ADR, status, stage, README, and engineering book updates.

### Out of scope

- PostgreSQL, Kysely, migrations, Docker Compose, and Testcontainers.
- Authentication, authorization, CORS policy, and security headers.
- Workflow definitions, persistence, endpoints, workers, execution engine, checkpoints, leases, and
  recovery.
- AI providers, agent runtime, budgets, replay, approvals, frontend, CLI, SDK, and CI.
- Commits and pushes.

## Compatibility verification

Exact versions and peer dependencies were checked with `npm view` before installation.

| Component          | Selected version | Verified compatibility notes                                                      |
| ------------------ | ---------------- | --------------------------------------------------------------------------------- |
| Node.js            | `24.23.0`        | Installed through nvm; NestJS requires Node >= 20                                 |
| pnpm               | `10.34.9`        | Through Corepack; workspace install succeeded                                     |
| TypeScript         | `6.0.3`          | Within Nest CLI's `~6.0.2` dependency and typescript-eslint's `<6.1.0` peer range |
| NestJS core/common | `12.6.3`         | ESM packages; RxJS 7 and reflect-metadata peers satisfied                         |
| Fastify adapter    | `12.6.3`         | Peer accepts NestJS 12; dependency pins `fastify@5.12.8` exactly                  |
| Fastify            | `5.12.8`         | Pinned directly to match the adapter's dependency                                 |
| @nestjs/config     | `12.1.1`         | Peer accepts NestJS 11 or 12; supports Standard Schema via `validationSchema`     |
| Zod                | `4.6.7`          | Implements Standard Schema; accepted by `@nestjs/config`                          |
| Nest CLI           | `12.0.15`        | ESM; TypeScript compiler builder; optional webpack/SWC peers not required         |
| Vitest             | `5.1.2`          | Requires Vite; Node 24 supported                                                  |
| Vite               | `8.4.1`          | Satisfies Vitest 5's peer range; required direct peer dependency                  |
| unplugin-swc       | `2.0.0`          | Peer `@swc/core`; infers decorator options from `tsconfig.json`                   |
| @swc/core          | `1.16.30`        | Prebuilt native binding worked despite pnpm ignoring its install script           |
| @types/node        | `24.19.4`        | Node 24 type definitions                                                          |

Compatibility findings:

1. NestJS 12 packages are ESM-only. The API uses `"type": "module"`, NodeNext resolution, and `.js`
   relative import specifiers.
2. `@nestjs/config@12` exposes an asynchronous `forRoot()`. NestJS 12's module scanner resolves
   promise-valued module imports, so `imports: [ConfigModule.forRoot(...)]` works. Application
   startup exercises this path; invalid configuration rejection was verified separately.
3. Vitest's default esbuild transform does not emit `design:paramtypes`. `unplugin-swc` with
   `@swc/core` does, and the actual HTTP tests prove Nest resolves `HealthService` through
   constructor injection.
4. `tsx` was not used for development because its esbuild transform has the same metadata
   limitation. The Nest CLI's `tsc` builder is used for development and production builds.
5. pnpm reported that `@swc/core`'s install script was ignored. The prebuilt platform package was
   still available, and SWC transformed the test suite successfully. No custom build approval was
   added.

## Delivered files

```text
apps/api/
├── .env.example
├── nest-cli.json
├── package.json
├── tsconfig.build.json
├── tsconfig.json
├── vitest.config.ts
├── src/
│   ├── app.module.ts
│   ├── bootstrap.ts
│   ├── main.ts
│   ├── common/filters/all-exceptions.filter.ts
│   ├── config/environment.ts
│   └── health/
│       ├── health.controller.ts
│       ├── health.module.ts
│       └── health.service.ts
└── test/
    ├── configuration.test.ts
    ├── errors.http.test.ts
    ├── health.http.test.ts
    ├── health.service.test.ts
    ├── lifecycle.test.ts
    ├── setup.ts
    └── helpers/start-test-application.ts
```

Root changes:

- `package.json`: added `test` and included tests in `verify`.
- `pnpm-lock.yaml`: added the API dependency graph.
- `README.md`, `PROJECT_STATUS.md`, and `docs/architecture/README.md`: Stage 1 status and usage.
- `docs/adr/0002-api-runtime-foundation.md`: runtime architecture decision.
- `docs/stages/STAGE_01_NESTJS_BACKEND.md`: this checkpoint record.
- `docs/book/RESUMABLE_BOOK.json`: Stage 1 engineering book entries.

## Significant responsibilities

| File                                          | Responsibility                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `src/main.ts`                                 | Executable entry point; imports reflect-metadata, starts the listener, exits 1 on failure         |
| `src/bootstrap.ts`                            | Reusable application construction, Fastify adapter, prefix/versioning, logging, shutdown          |
| `src/app.module.ts`                           | Root module; config module, health module, and global exception filter provider                   |
| `src/config/environment.ts`                   | Zod schema and inferred `Environment` type for the four supported variables                       |
| `src/health/health.module.ts`                 | Groups health controller and service                                                              |
| `src/health/health.controller.ts`             | HTTP routing for `/api/v1/health/live` and `/api/v1/health/ready`                                 |
| `src/health/health.service.ts`                | Liveness/readiness response construction with no artificial dependency checks                     |
| `src/common/filters/all-exceptions.filter.ts` | Consistent safe error envelope, status preservation, request-ID correlation, server-error logging |
| `test/helpers/start-test-application.ts`      | Starts the real application on an ephemeral loopback port                                         |
| `test/setup.ts`                               | Loads `reflect-metadata` before decorated test modules are evaluated                              |
| `vitest.config.ts`                            | SWC transform, Node environment, test environment variables, timeouts                             |

## Application startup flow

1. `node dist/main.js` loads `reflect-metadata`.
2. `main.ts` calls `createApplication()` in `bootstrap.ts`.
3. `createApplication()` constructs a Fastify adapter with:
   - `genReqId: () => randomUUID()`
   - `requestIdHeader: false`
   - a Pino logger initially at `info`
4. `NestFactory.create()` initializes `AppModule` with `abortOnError: false`.
5. `ConfigModule.forRoot()` loads the optional `.env` file in the working directory, merges process
   environment values, validates the result with the Zod Standard Schema, and throws on invalid
   configuration.
6. Nest instantiates the health module, controller, service, and global exception filter.
7. `configureApplication()` sets the `api` global prefix, enables URI versioning with default
   version `1`, applies the validated `LOG_LEVEL` to Fastify, installs the request-ID response hook,
   and enables shutdown hooks.
8. `main.ts` reads validated `HOST` and `PORT`, calls `app.listen(port, host)`, and logs the startup
   address.
9. If startup rejects, the catch block logs a concise field-specific error and exits with code 1.

## HTTP request lifecycle

1. Node accepts the connection; Fastify assigns a server-generated UUID request ID.
2. Fastify's `onRequest` hook writes the ID to the `x-request-id` response header.
3. Fastify logs the incoming request with `reqId`, method, URL, host, and remote address. It does not
   log headers, cookies, or bodies by default.
4. Fastify parses the request body when present. Health endpoints have no body.
5. Nest route matching selects the versioned controller method.
6. Nest resolves `HealthController` and injects `HealthService` using emitted constructor metadata.
7. The controller calls the service and returns a plain object.
8. Nest serializes the object as `application/json; charset=utf-8`.
9. If a handler throws, Nest passes the exception to `AllExceptionsFilter`.
10. The filter preserves the HTTP status, builds the error envelope, logs only 5xx errors, and sends
    one response. It returns early if a response was already started.
11. Fastify logs request completion with the same `reqId` and response status.
12. On `SIGTERM` or `SIGINT`, Nest closes the Fastify server and runs application shutdown hooks.

## Configuration

`ConfigModule.forRoot()` is global and uses `validationSchema: environmentSchema`.

| Variable    | Schema                                    | Default                                           |
| ----------- | ----------------------------------------- | ------------------------------------------------- |
| `NODE_ENV`  | enum: `development`, `test`, `production` | `production` (Audit 01; originally `development`) |
| `HOST`      | trimmed non-empty string                  | `127.0.0.1`                                       |
| `PORT`      | coerced integer, 1–65535                  | `4000`                                            |
| `LOG_LEVEL` | enum: `fatal` through `silent`            | `info`                                            |

Precedence: process environment variables override `.env` values. The API package scripts run with
`apps/api` as the working directory, so they load `apps/api/.env`. No `.env` file is committed; only
`.env.example` with safe local defaults exists.

Loopback remains the local default. Container deployments must explicitly set `HOST=0.0.0.0`.

Validation failures identify the field and redact the value. Example actual startup failure:

```text
Error: Config validation error: PORT: Invalid input: expected number, received NaN
Resumable API failed to start: Config validation error: PORT: Invalid input: expected number, received NaN
```

Exit code: `1`. The invalid value `not-a-port` was not printed.

## HTTP endpoints

### Live

```http
GET /api/v1/health/live
```

Actual response from the compiled production server:

```http
HTTP/1.1 200 OK
x-request-id: c9fec947-cff0-4dfe-ad2f-0f527faa220c
content-type: application/json; charset=utf-8
content-length: 109
```

```json
{
  "status": "ok",
  "service": "resumable-api",
  "timestamp": "2026-12-06T10:30:07.205Z",
  "uptimeSeconds": 1
}
```

### Ready

```http
GET /api/v1/health/ready
```

Actual response from the compiled production server:

```http
HTTP/1.1 200 OK
x-request-id: 8e9687ec-a08f-4883-8308-7c23cfa117c7
content-type: application/json; charset=utf-8
content-length: 112
```

```json
{
  "status": "ready",
  "service": "resumable-api",
  "timestamp": "2026-12-06T10:30:07.221Z",
  "uptimeSeconds": 1,
  "checks": []
}
```

Readiness deliberately returns an empty checks array. Database, queue, and worker checks do not
exist yet. A future required dependency must return HTTP 503 when unavailable.

### Unknown route

Actual response:

```http
HTTP/1.1 404 Not Found
x-request-id: 44f1f6b5-2553-4120-b0c2-855144a5b6d4
content-type: application/json; charset=utf-8
```

```json
{
  "statusCode": 404,
  "error": "Not Found",
  "message": "Cannot GET /api/v1/does-not-exist",
  "path": "/api/v1/does-not-exist",
  "method": "GET",
  "requestId": "44f1f6b5-2553-4120-b0c2-855144a5b6d4",
  "timestamp": "2026-12-06T10:30:07.235Z"
}
```

### Unexpected failure

A test-only controller throws `Error('sensitive internal detail: unreachable database')`. The test
environment is treated as production-safe (only `NODE_ENV=development` exposes internal exception
messages).

```http
HTTP/1.1 500 Internal Server Error
```

```json
{
  "statusCode": 500,
  "error": "Internal Server Error",
  "message": "An unexpected error occurred.",
  "path": "/api/v1/test-only/error",
  "method": "GET",
  "requestId": "<generated UUID>",
  "timestamp": "<ISO timestamp>"
}
```

The response contains no stack, internal path, or original error text. The test-only controller is
defined only in `test/`, is excluded from the production TypeScript build, and a separate test
confirmed that the production module returns 404 for that path.

## Request IDs and structured logging

- Fastify generates a UUID v4 per request with `randomUUID()`.
- `requestIdHeader: false` means a client-supplied `x-request-id` is ignored. This was verified
  against the running development server and in tests.
- The response header and error body contain the same ID.
- Fastify request, completion, and 5xx error logs contain the same `reqId`.
- Fastify owns HTTP request logging, preventing duplicate Nest request logs.
- Nest still writes lifecycle logs in its conventional format.
- `LOG_LEVEL` controls Fastify/Pino. With `LOG_LEVEL=error`, both incoming-request and pino
  "Server listening" logs were suppressed, while Nest lifecycle logs remained.

## Error handling

- Nest HTTP exceptions preserve their status code.
- Unknown routes return 404 through the same envelope.
- Unexpected errors return 500.
- Error responses contain status, title, message, path, method, request ID, and timestamp.
- 5xx errors are logged with the exception object and request URL; request bodies, headers, cookies,
  and credentials are not logged.
- The filter checks `reply.sent` and `reply.raw.headersSent` before sending.
- No custom handling was added for body-parser errors or successful responses.

## Application lifecycle

`app.enableShutdownHooks()` is called in the shared configuration used by production and tests.

- A real integration test starts the application, serves a request, calls `app.close()`, and verifies
  the socket no longer accepts connections.
- A test-only `OnApplicationShutdown` provider verified that Nest executes shutdown hooks.
- A separate compiled production process received `SIGTERM`, released port 4000, and exited in
  14 ms with code 143. Code 143 is the conventional result of Nest re-raising the termination
  signal after closing the application; it is not a crash.
- No distributed workflow task recovery is claimed. No worker or execution state exists.

## Tests

Vitest runs five files with 17 tests: 17 passed, 0 failed, 0 skipped.

| File                     | Tests | Coverage                                                                                    |
| ------------------------ | ----- | ------------------------------------------------------------------------------------------- |
| `health.service.test.ts` | 2     | Liveness metadata and readiness without invented dependencies                               |
| `configuration.test.ts`  | 5     | Defaults, coercion, invalid values, value redaction, real ConfigModule rejection            |
| `health.http.test.ts`    | 4     | Live/ready HTTP responses, status, content type, request-ID generation/ignoring             |
| `errors.http.test.ts`    | 4     | 404 envelope/query redaction, safe 500, safe 5xx HttpException, production module isolation |
| `lifecycle.test.ts`      | 2     | Socket closure and `OnApplicationShutdown` execution                                        |

Tests use real NestJS and Fastify applications on ephemeral loopback ports. They do not mock
dependency injection or the HTTP layer.

## Commands executed

```bash
# Toolchain
bash -lc 'source ~/.nvm/nvm.sh; nvm use 24.23.0; node --version; corepack pnpm --version'

# Compatibility inspection
npm view @nestjs/core@12.6.3 version type engines peerDependencies peerDependenciesMeta --json
npm view @nestjs/common@12.6.3 version type peerDependencies --json
npm view @nestjs/platform-fastify@12.6.3 version type peerDependencies --json
npm view @nestjs/config@12.1.1 version type peerDependencies --json
npm view @nestjs/cli@12.0.15 version type engines peerDependencies peerDependenciesMeta --json
npm view fastify@5.12.8 version type --json
npm view vitest@5.1.2 version engines peerDependencies --json
npm view vite@8.4.1 version engines peerDependencies --json
npm view unplugin-swc@2.0.0 version peerDependencies --json
npm view zod@4.6.7 version type --json
npm view typescript@6.0.3 version engines --json
npm view @types/node@24.19.4 version peerDependencies --json

# Installation
corepack pnpm install
corepack pnpm --filter @resumable/api remove @nestjs/testing

# Quality and build
corepack pnpm --filter @resumable/api typecheck
corepack pnpm --filter @resumable/api build
corepack pnpm format:check
corepack pnpm format
corepack pnpm lint
corepack pnpm --filter @resumable/api test

# Development smoke test
corepack pnpm --filter @resumable/api dev
curl http://127.0.0.1:4000/api/v1/health/live
curl http://127.0.0.1:4000/api/v1/health/ready
curl http://127.0.0.1:4000/api/v1/unknown
curl -H 'x-request-id: client-supplied-id' http://127.0.0.1:4000/api/v1/health/live
kill -TERM -<process-group>

# Production smoke test
cd apps/api
NODE_ENV=production HOST=127.0.0.1 PORT=4000 LOG_LEVEL=info node dist/main.js
curl http://127.0.0.1:4000/api/v1/health/live
curl http://127.0.0.1:4000/api/v1/health/ready
curl http://127.0.0.1:4000/api/v1/does-not-exist
kill -TERM <node-pid>

# Invalid configuration
NODE_ENV=production HOST=127.0.0.1 PORT=not-a-port LOG_LEVEL=info node dist/main.js

# Log-level behavior
NODE_ENV=production HOST=127.0.0.1 PORT=4000 LOG_LEVEL=error node dist/main.js

# Final reproducibility and book validation
corepack pnpm install --frozen-lockfile
corepack pnpm verify
node -e "JSON.parse(require('node:fs').readFileSync('docs/book/RESUMABLE_BOOK.json', 'utf8'))"
```

## Verification results

| Check                             | Result                                                |
| --------------------------------- | ----------------------------------------------------- |
| Dependency versions and peers     | Verified before installation                          |
| Fresh install                     | Passed; 200 packages added                            |
| Unused `@nestjs/testing` removed  | Passed; lockfile updated                              |
| Type check                        | Passed                                                |
| Production build                  | Passed                                                |
| Prettier check (first run)        | Failed on five newly created files; fixed by `format` |
| Prettier check (after formatting) | Passed                                                |
| ESLint                            | Passed with no findings                               |
| Vitest                            | 5 files passed; 17 tests passed; 0 failed; 0 skipped  |
| Development server                | Started, served live/ready/404, ignored supplied ID   |
| Production server                 | Started, served live/ready/404                        |
| Invalid configuration             | Exit 1; `PORT` identified; invalid value not echoed   |
| Direct SIGTERM                    | 14 ms; exit 143; port 4000 released                   |
| Request logs                      | `reqId` matched response header and error body        |
| Dependency audit                  | Full workspace and production audit clean             |
| `LOG_LEVEL=error`                 | Fastify request and info logs suppressed              |
| Frozen-lockfile install           | Passed                                                |
| Root `verify`                     | Passed after documentation updates                    |
| Engineering book JSON             | Parsed and structurally validated                     |
| Leftover background servers       | None; port 4000 free after smoke tests                |

## Independent Stage 1 review

A delegated, read-only review subagent inspected the implementation on 2026-12-07. It found no
blocker. Material findings and fixes:

1. **High: 5xx `HttpException` messages bypassed sanitization.** Any future
   `InternalServerErrorException` or other 5xx `HttpException` could have returned an upstream
   connection string or internal error text in production. The filter now replaces all 5xx
   messages and titles outside development, regardless of exception class. A regression test throws
   an `InternalServerErrorException` containing a PostgreSQL connection string.
2. **Medium: query strings were reflected in error bodies and request logs.** The filter now uses
   only the pathname for `path` and log `url`, rewrites Nest's default 404 message, and the Fastify
   request serializer strips query strings. A real HTTP test verifies that a secret query token is
   absent from the response body, and a live smoke check verified it is absent from logs.
3. **Low: 5xx failures after headers were sent were not logged.** The filter now computes the
   status and logs 5xx errors before the early return that prevents a second response.
4. **Low: string-based `HttpException` used the class name as the error title.** Standard Node HTTP
   status phrases are now used as the fallback title.
5. **Low: `reflect-metadata` was imported only by `main.ts` and test setup.** `bootstrap.ts` also
   imports it so any harness that reuses `createApplication()` loads metadata before decorated
   modules are evaluated.
6. **Low: test teardown could mask a startup failure.** HTTP suites now guard `afterAll` before
   closing an application.
7. **Low: dev-only `minimatch` advisory via `@nestjs/cli`.** A scoped pnpm override pins
   `@nestjs/cli>minimatch` to patched `11.0.10`; the full workspace audit is now clean.

Remaining accepted low-risk items:

- Shutdown has no explicit drain deadline or forced-connection close. The current health-only
  surface closes promptly; this should be revisited when long-running requests exist.

Post-fix result: 5 test files, 17 tests passed, 0 failed, 0 skipped.

## Problems encountered and resolutions

1. **TypeScript 6 strict index-signature errors.** The exception filter accessed `error` and
   `message` on `Record<string, unknown>` with dot notation, producing `TS4111` under
   `noPropertyAccessFromIndexSignature`. Resolved with bracket access and local variables.
2. **Prettier check failed on five new files.** The files were formatted with the repository
   Prettier configuration; the subsequent check passed. No formatting rule was weakened.
3. **Nest aborted in its own exception zone before the main catch.** Nest's default
   `abortOnError: true` logged and exited during initialization. `createApplication()` now passes
   `abortOnError: false`, so startup errors reject through the reusable application factory and
   `main.ts` logs a concise failure before exiting 1. Nest still logs the initialization stack to
   the server log, which is not sent to clients.
4. **pnpm ignored `@swc/core`'s install script.** The package's prebuilt native binding still
   loaded, and the Vitest suite successfully transformed decorators and metadata. No global
   configuration or build-script approval was added.
5. **Vitest could not rely on the default transform.** SWC was selected and verified through actual
   Nest dependency injection in HTTP tests. A custom transformer was not needed.
6. **Development smoke shutdown used a process group.** The pnpm/Nest CLI wrapper exited with 143
   because the group received SIGTERM. A separate direct-node compiled process confirmed the
   application itself releases its socket promptly; exit code 143 reflects signal re-raising.
7. **`@nestjs/testing` was initially installed but unused.** Tests use real `NestFactory`
   application instances, so the dependency was removed to keep the package minimal.
8. **`LOG_LEVEL` does not control Nest lifecycle logs.** Fastify/Pino request and error logging is
   controlled, and this split is documented rather than hidden.

## Deviations from the approved plan

- `@nestjs/testing` was approved as part of the initial dependency list but removed after the tests
  were implemented using real `NestFactory` applications. Keeping it would have added an unused
  dependency.
- `NestFactory.create(..., { abortOnError: false })` was added so startup failures reject through
  the reusable factory instead of Nest exiting inside its own exception zone. This does not change
  the approved architecture or public behavior; it makes failure handling testable and explicit.
- `createFastifyAdapter`, `configureApplication`, and `createApplication` live together in
  `src/bootstrap.ts` instead of separate files. This keeps the small foundation cohesive and avoids
  premature file splitting.

No other material deviation from the approved plan occurred.

## Security considerations

- `HOST` defaults to loopback. Container deployments must opt into `0.0.0.0`.
- Client-supplied request IDs are ignored; server-generated UUIDs prevent correlation spoofing.
- Production-safe error responses omit stack traces, internal paths, and exception messages for all
  5xx responses outside development.
- Request bodies, cookies, authorization headers, and arbitrary headers are not logged.
- Request method and pathname are logged; query strings are stripped from logs and error responses.
- Environment validation errors identify fields without echoing rejected values.
- `.env` is gitignored; `.env.example` contains no secrets.
- No authentication, authorization, CORS, TLS termination, rate limiting, or security headers exist
  yet. The API must not be treated as production-hardened.

## Deferred items

- PostgreSQL, Kysely, migrations, database readiness, and Testcontainers.
- Authentication, authorization, CORS, and security headers.
- Workflow definitions, endpoints, persistence, workers, execution, and recovery.
- AI providers, agent runtime, budgets, replay, and approvals.
- Frontend, CLI, SDK, examples, Docker Compose, CI, and observability export.

## Known limitations

- The API has no business endpoints or persistent state.
- Readiness is intentionally empty; no dependency is probed.
- No HTTP 503 readiness behavior can be exercised until a required dependency exists.
- `LOG_LEVEL` controls Fastify/Pino, not Nest lifecycle logs.
- Request IDs are not propagated to downstream systems.
- The 500-path test runs under `NODE_ENV=test`, which uses production-safe responses. Development
  intentionally exposes exception messages.
- Shutdown has no explicit drain deadline; this is acceptable for the current health-only surface.
- Graceful shutdown does not recover distributed workflow tasks.
- No performance, scale, or production-readiness claim is made from smoke tests.
- Independent Codex review has not occurred yet.

## Audit 01 remediation addendum (2026-12-07)

The authoritative Codex audit changed the Stage 1 error-safety behavior:

- `NODE_ENV` now defaults to `production`; `apps/api/.env.example` opts into development locally.
- `SafeNestLogger` prevents arbitrary exception messages, causes, and stacks from reaching Nest
  startup logs.
- The HTTP filter logs only stable metadata and adds a stable `code` field to error bodies.
- Fastify parser errors and malformed URL targets are normalized into the standard safe envelope
  where the framework permits; Node parser-level failures have no request correlation.
- The original Stage 1 review and 17-test baseline remain historical; the current combined suite is
  50 tests after the Stage 2 audit remediation.

See `docs/stages/STAGE_02_POSTGRESQL_KYSELY.md` and `docs/adr/0004-audit-01-remediation.md`.

## Recommended next checkpoint

Implement database integration before authentication and workflow definitions:

1. Recheck PostgreSQL host port `5434`.
2. Add local PostgreSQL infrastructure without modifying unrelated host containers.
3. Create `packages/database` with Kysely, typed schema access, and the first migration.
4. Add a real readiness check that returns HTTP 503 when the database is unavailable.
5. Add Testcontainers-based database tests.
6. Keep the execution engine independent of NestJS and HTTP for later stages.
