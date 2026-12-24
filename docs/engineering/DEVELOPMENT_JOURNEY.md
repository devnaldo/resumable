# Development Journey

This is the chronological and technical record of how Resumable moved from an empty directory to a
packaged workflow engine and into the V1 release audit. It records design decisions, experiments,
and the evidence available to future maintainers, tutors, and agents.

The record distinguishes:

- **Implemented** — code or configuration exists.
- **Verified** — an actual command, test, or smoke check produced the stated result.
- **Planned** — approved direction, not built.
- **Deferred** — intentionally postponed.
- **Superseded** — an earlier approach replaced by a later one.

Stage 2 is implemented and independently accepted after Audit 01 remediation and follow-up fixes.

## Timeline at a glance

```mermaid
timeline
    title Resumable Stages 0–2
    2026-12-06 : Stage 0 environment inspection
               : Node 24.23.0 and pnpm 10.34.9 pinned
               : strict TypeScript, ESLint, Prettier, workspace foundation
               : product, architecture, roadmap, ADR 0001, provisional book
               : Stage 0 accepted and committed as b498c1a
               : Stage 1 compatibility research and API scaffold
               : health endpoints, config, request IDs, error filter, shutdown
               : 16 tests, development and production smoke checks
               : Stage 1 checkpoint documented
    2026-12-07 : independent internal review
               : 5xx sanitization, query-string redaction, post-send logging fixes
               : 17 tests passing
               : engineering documentation backfill
               : Stage 1 committed as 5f26ee0
               : PostgreSQL 18.7 Compose and Kysely/pg package
               : explicit migration, pool lifecycle, 200/503 readiness
               : Testcontainers database and API suites
               : 50 tests passing; Audit 01 probe/security remediation verified
               : Stage 2 Audit 01 remediation; Codex re-audit pending
```

## Part I — Stage 0: repository and toolchain foundation

### Starting state

The repository began as an empty Git directory at `<repo>` on branch
`main`, with no commits, no remote, and only `.git/` present. The host was WSL2 on Ubuntu 24.04.3
LTS, x86_64, 16 vCPU, with Docker `29.1.3` and Docker Compose `2.40.3` available.

| Item                | Starting value / observation                         |
| ------------------- | ---------------------------------------------------- |
| Node.js             | `24.4.1`                                             |
| npm                 | `11.4.2` initially; `11.21.3` after the Node upgrade |
| Corepack            | `0.33.0` initially; `0.36.0` after the Node upgrade  |
| pnpm                | Not installed                                        |
| Git                 | `2.51.0`, user configured                            |
| Registry access     | Available                                            |
| Repository contents | Only `.git/`                                         |

The starting state mattered because the repository had to become reproducible without modifying
unrelated host projects. Four unrelated listeners already occupied ports `5432`, `5433`, `6379`,
and `6380`.

### Objective and scope

Stage 0's objective was to create a trustworthy repository foundation **without** scaffolding
application code or installing dependencies needed only by later checkpoints.

In scope:

- Environment inspection and compatibility verification.
- Node.js and package-manager pinning.
- pnpm workspace, strict shared TypeScript, ESLint, and Prettier.
- Ignore files, editor defaults, root scripts, lockfile.
- Product, architecture, roadmap, status, agent, and stage documentation.
- Provisional structured engineering book and MIT license.
- Repository-scoped verification.

Out of scope: NestJS/Fastify application code, React, PostgreSQL, Kysely, Docker Compose, workers,
execution engine, authentication, CLI, SDK, CI, Vitest, Testcontainers, OpenTelemetry, k6, commits,
and pushes. Those deferrals are why Stage 0 had no `apps/`, `packages/`, `examples/`, or `tests/`
directories.

### What happened, in order

| #   | Event                                                                                                                                                                 | Evidence / result                                                                       |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| 1   | Inspected OS, Node, npm, pnpm, Corepack, Git, Docker, Compose, ports, and registry access.                                                                            | Environment table recorded in `docs/stages/STAGE_00_FOUNDATION.md`.                     |
| 2   | Found pnpm absent and Corepack `0.33.0` unable to run cached pnpm `12.26.0`.                                                                                          | Corepack expected `bin/pnpm.cjs`; newer pnpm launchers differ.                          |
| 3   | Installed Node.js `24.23.0` through nvm and pinned it in `.nvmrc`.                                                                                                    | Checksum matched; existing Node versions retained.                                      |
| 4   | Pinned pnpm `10.34.9` through Corepack and generated the lockfile.                                                                                                    | Workspace install succeeded; no global pnpm install.                                    |
| 5   | Selected TypeScript `6.0.3` after checking the NestJS 12 CLI range and typescript-eslint peer range.                                                                  | Nest CLI depends on `~6.0.2`; typescript-eslint supports `<6.1.0`.                      |
| 6   | Built a temporary NestJS 12 decorator fixture under `/tmp/opencode/resumable-tscheck`.                                                                                | Emitted `design:paramtypes`; intentional strict violation failed with `TS18048`.        |
| 7   | Created the pnpm workspace, strict shared TypeScript base, ESLint flat config, Prettier, editorconfig, and ignore files.                                              | Root configuration files present in commit `b498c1a`.                                   |
| 8   | Added product vision, roadmap, project status, agent rules, ADR 0001, architecture index, learning index, future opportunities, and the provisional engineering book. | Documentation accepted as part of Stage 0.                                              |
| 9   | Ran format, lint, no-op workspace typecheck, frozen-lockfile install, and JSON book validation.                                                                       | All recorded checks passed; typecheck was an explicit no-op because no package matched. |
| 10  | The owner reviewed and accepted Stage 0, then created the initial commit.                                                                                             | Commit `b498c1a chore: initialize Resumable monorepo and engineering foundation`.       |

### Toolchain decisions and rejected alternatives

| Decision                          | Why                                                                                                           | Rejected / deferred alternative                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Node.js `24.23.0` through nvm     | Latest patch on the Node 24 LTS line; NestJS requires Node >= 20; Node 24 is supported until April 2028.      | Node 26 migration; not evaluated for release yet.                           |
| pnpm `10.34.9` through Corepack   | Compatible with the available Corepack; avoids a global install and an unverified pnpm 11/12 major jump.      | Global pnpm install; pnpm 11/12 through the incompatible original Corepack. |
| TypeScript `6.0.3`                | Aligns with the NestJS 12 CLI dependency and the TypeScript ESLint peer range; decorator metadata was proven. | TypeScript 5.x fallback was prepared conceptually but not needed.           |
| ESM root (`"type": "module"`)     | NestJS 12 is ESM; NodeNext matches native Node resolution.                                                    | CommonJS-first layout; no concrete incompatibility justified it.            |
| Strict TypeScript base            | Strictness is a correctness tool. `skipLibCheck` is limited to dependency declarations.                       | Loosening strict flags to silence type errors.                              |
| Exact dependency versions         | `.npmrc` sets `save-exact=true`; reproducible lockfile.                                                       | Floating ranges or unpinned installs.                                       |
| No test script in Stage 0         | A test script would have been misleading with no executable behavior.                                         | Empty or placeholder test command.                                          |
| Corepack-aware recursive scripts  | `corepack pnpm` works without a pnpm shim on `PATH`.                                                          | Scripts assuming a globally installed `pnpm`.                               |
| No CI or Docker in Stage 0        | There was nothing meaningful to build or run yet.                                                             | Premature pipeline and container scaffolding.                               |
| Provisional JSON engineering book | No owner-provided book schema existed; history still needed a durable record.                                 | Skipping the book until a schema appeared.                                  |

### Stage 0 outputs

The initial commit contained 23 files. The important categories were:

- **Toolchain:** `.nvmrc`, `.npmrc`, `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`,
  `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc.json`, `.prettierignore`,
  `.editorconfig`, `.gitignore`.
- **Product and process:** `README.md`, `PRODUCT_VISION.md`, `ROADMAP.md`, `PROJECT_STATUS.md`,
  `AGENTS.md`, `LICENSE`.
- **Architecture and learning:** `docs/adr/0001-initial-architecture.md`,
  `docs/architecture/README.md`, `docs/learning/README.md`, `docs/FUTURE_OPPORTUNITIES.md`.
- **History:** `docs/stages/STAGE_00_FOUNDATION.md`, `docs/book/RESUMABLE_BOOK.json`.

The shared TypeScript base is intentionally strict: `strict`, `noUncheckedIndexedAccess`,
`exactOptionalPropertyTypes`, `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`,
`noUnusedLocals`, `noUnusedParameters`, `noPropertyAccessFromIndexSignature`,
`useUnknownInCatchVariables`, `isolatedModules`, `verbatimModuleSyntax`, and related flags.

### Stage 0 commands and verification

These commands were recorded in the Stage 0 checkpoint. They are reproduced here as history, not as
a fresh verification claim.

```bash
# Read-only inspection
uname -a
node --version
npm --version
pnpm --version
corepack --version
docker --version
docker compose version
git status
ss -ltn

# Toolchain
bash -lc 'source ~/.nvm/nvm.sh; nvm install 24.23.0; nvm use 24.23.0'
corepack pnpm --version
corepack pnpm install

# Quality
corepack pnpm run format
corepack pnpm run format:check
corepack pnpm run lint
corepack pnpm run typecheck        # no-op: no workspace project matched

# Strict TypeScript fixture
./node_modules/.bin/tsc -p tsconfig.json
./node_modules/.bin/tsc -p tsconfig.json   # with intentional violation; expected failure

# Final verification
corepack pnpm install --frozen-lockfile
node -e "JSON.parse(require('node:fs').readFileSync('docs/book/RESUMABLE_BOOK.json', 'utf8'))"
corepack pnpm run verify
```

| Check                       | Recorded result                        |
| --------------------------- | -------------------------------------- |
| Node `24.23.0` installed    | Passed; checksum matched               |
| pnpm `10.34.9` via Corepack | Passed                                 |
| `corepack pnpm install`     | Passed; lockfile generated             |
| Prettier write and check    | Passed                                 |
| ESLint                      | Passed with no findings                |
| Root typecheck              | Passed as a no-op; no projects matched |
| Strict TypeScript fixture   | Passed                                 |
| NestJS decorator metadata   | Passed; `design:paramtypes` emitted    |
| Negative strictness test    | Failed as expected with `TS18048`      |
| Automated tests             | Not applicable; none existed           |
| Frozen-lockfile install     | Passed                                 |
| Book JSON validation        | Passed                                 |

No automated test result was claimed for Stage 0 because there was no application behavior to test.

### Stage 0 problems and resolutions

1. **pnpm was absent and the original Corepack was incompatible with newer pnpm launchers.**
   Resolved by pinning pnpm `10.34.9` and invoking it through Corepack. No global install was
   performed.
2. **Nested `pnpm` calls failed because the scripts assumed `pnpm` was on `PATH`.** Scripts were
   changed to call `corepack pnpm`.
3. **TypeScript 6 required an explicit `rootDir` when emitting to `outDir`.** The requirement was
   recorded for Stage 1 application configs.
4. **TypeScript 6 did not discover `@types/node` automatically in the fixture.** The fixture set
   `"types": ["node"]`, matching NestJS 12's generated configuration.
5. **No owner-provided engineering book existed.** A clearly marked provisional book was created.

### Stage 0 handoff

Stage 0 ended with no executable code, no tests, and no database. Its value was a reproducible
toolchain, a documented architecture (ADR 0001), and an explicit next checkpoint: build the NestJS
API, then PostgreSQL/Kysely/migrations. The roadmap's Day 1 grouped those together; the project
split them into Stage 1 (API) and a future database checkpoint to keep verification bounded.

## Part II — Stage 1: NestJS backend foundation

### Starting point

Stage 0 left a valid monorepo with no workspace packages. Stage 1 had to create the first
executable process while keeping the foundation small enough to verify completely.

### Objective and scope

Create a minimal, maintainable, tested NestJS HTTP API that later checkpoints can extend with a
database, authentication, workflow definitions, and execution.

In scope: compatibility verification, `apps/api` scaffold, root module, health module/controller/
service, strict application TypeScript with decorator metadata, Zod environment validation,
`/api/v1` namespace, liveness/readiness, request IDs, structured logging, error handling, graceful
shutdown, Vitest unit and real HTTP tests, development/production smoke tests, and documentation.

Out of scope: PostgreSQL, Kysely, migrations, Docker Compose, Testcontainers, auth, CORS, security
headers, workflow definitions, persistence, workers, execution engine, AI providers, frontend, CLI,
SDK, CI, commits, and pushes.

### Compatibility research before installation

Exact versions and peers were checked with `npm view` before modifying the workspace. This avoided
installing a plausible but incompatible Nest 12/Fastify/Vitest stack.

| Component                  | Selected version | Compatibility finding                                                          |
| -------------------------- | ---------------- | ------------------------------------------------------------------------------ |
| Node.js                    | `24.23.0`        | NestJS requires Node >= 20.                                                    |
| pnpm                       | `10.34.9`        | Workspace install succeeded.                                                   |
| TypeScript                 | `6.0.3`          | Inside Nest CLI `~6.0.2`; TypeScript ESLint supports `<6.1.0`.                 |
| `@nestjs/common`           | `12.6.3`         | ESM; RxJS 7 and reflect-metadata peers satisfied.                              |
| `@nestjs/core`             | `12.6.3`         | ESM; same peer set.                                                            |
| `@nestjs/platform-fastify` | `12.6.3`         | Peers with Nest 12 and pins `fastify@5.12.8` exactly.                          |
| `fastify`                  | `5.12.8`         | Declared directly at the adapter's pinned version.                             |
| `@nestjs/config`           | `12.1.1`         | Peers with Nest 11 or 12; supports Standard Schema through `validationSchema`. |
| `zod`                      | `4.6.7`          | Implements Standard Schema; accepted by `@nestjs/config`.                      |
| `@nestjs/cli`              | `12.0.15`        | ESM; `tsc` builder; optional webpack/SWC peers not required.                   |
| `vitest`                   | `5.1.2`          | Requires Vite; Node 24 supported.                                              |
| `vite`                     | `8.4.1`          | Satisfies Vitest 5 peer range; required direct peer.                           |
| `unplugin-swc`             | `2.0.0`          | Peer `@swc/core`; reads decorator options from `tsconfig.json`.                |
| `@swc/core`                | `1.16.30`        | Prebuilt native binding worked despite pnpm ignoring its install script.       |
| `@types/node`              | `24.19.4`        | Node 24 type definitions.                                                      |

Research conclusions that shaped the implementation:

1. **NestJS 12 is ESM-only.** The API uses `"type": "module"`, NodeNext resolution, and `.js`
   relative import specifiers.
2. **`@nestjs/config@12` exposes an asynchronous `forRoot()`.** NestJS 12 resolves promise-valued
   module imports, so `imports: [ConfigModule.forRoot(...)]` works; application startup exercised
   the path.
3. **Vitest's default esbuild transform does not emit `design:paramtypes`.** `unplugin-swc` with
   `@swc/core` does. Real HTTP tests prove Nest resolves `HealthService` through constructor
   injection.
4. **`tsx` was rejected for development** because its esbuild transform has the same metadata gap.
   The Nest CLI's `tsc` builder is used for development and production.
5. **pnpm ignored `@swc/core`'s install script.** The prebuilt platform binding still loaded and
   SWC transformed the suite. No global configuration or build-script approval was added.

The full research trail, including sources and rejected alternatives, is in
[`RESEARCH_LOG.md`](RESEARCH_LOG.md).

### Implementation sequence

| #   | Event                                                                                                              | Result / evidence                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| 1   | Verified versions, module formats, engines, and peers.                                                             | Compatibility table above.                                                               |
| 2   | Created `apps/api` with `package.json`, ESM, scripts, exact dependencies.                                          | `@resumable/api` is the first workspace package.                                         |
| 3   | Added application `tsconfig.json` and `tsconfig.build.json`.                                                       | Decorators and metadata enabled; build excludes `test/**`.                               |
| 4   | Added `nest-cli.json` with the `tsc` builder and `deleteOutDir`.                                                   | Development and production share the TypeScript compiler.                                |
| 5   | Implemented Fastify adapter, bootstrap, `AppModule`, health module/controller/service.                             | `createApplication()` is shared by production and tests.                                 |
| 6   | Added Zod environment schema and `ConfigModule.forRoot()`.                                                         | Defaults, coercion, and value-redacted failures.                                         |
| 7   | Enabled `api` prefix and URI versioning with default version `1`.                                                  | Effective routes are `/api/v1/health/live` and `/ready`.                                 |
| 8   | Added UUID request IDs, `x-request-id` response hook, Fastify/Pino logger, and query-stripping request serializer. | Client IDs ignored; logs and error bodies correlate.                                     |
| 9   | Added global `AllExceptionsFilter` with safe envelope, status preservation, and single-response guard.             | 404 and 500 behavior verified.                                                           |
| 10  | Enabled Nest shutdown hooks; added lifecycle tests.                                                                | Socket closure and `OnApplicationShutdown` verified.                                     |
| 11  | Added Vitest with `unplugin-swc`, setup file, and real-application test helper.                                    | 5 files, initially 16 tests.                                                             |
| 12  | Ran typecheck, build, format, lint, tests, development smoke, and production smoke.                                | All recorded checks passed; 200 packages installed.                                      |
| 13  | Added ADR 0002 and Stage 1 checkpoint documentation; updated status, README, architecture index, and book.         | Stage 1 documented.                                                                      |
| 14  | Independent internal review found one high, one medium, and several low findings.                                  | Fixes implemented; 17 tests passing.                                                     |
| 15  | Documentation backfill (this record) reconciled Stage 0/1 engineering references.                                  | Initial backfill included in Stage 1 commit `5f26ee0`; later boundary notes uncommitted. |

### Runtime shape

```mermaid
flowchart TB
    subgraph Process["apps/api process"]
        MAIN["main.ts<br/>executable entry"]
        BOOT["bootstrap.ts<br/>createApplication + configureApplication"]
        APP["AppModule"]
        CONFIG["ConfigModule.forRoot<br/>Zod environmentSchema"]
        HEALTH["HealthModule"]
        HC["HealthController"]
        HS["HealthService"]
        FILTER["AllExceptionsFilter<br/>APP_FILTER"]
    end

    MAIN --> BOOT
    BOOT --> APP
    APP --> CONFIG
    APP --> HEALTH
    HEALTH --> HC
    HC -->|"constructor injection"| HS
    APP --> FILTER
    FILTER -.->|"global catch"| HC
```

The execution engine is deliberately absent. ADR 0001 places it in a future `packages/engine`, not
in NestJS controllers or providers.

### Significant files, symbols, inputs, outputs, and callers

| File / symbol                                                         | Responsibility                                                                                                                 | Inputs                                                          | Outputs                                                | Called by                                            |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------- |
| `src/main.ts` → `bootstrap()`                                         | Loads metadata, builds the app, reads validated `HOST`/`PORT`, starts the listener, logs the address.                          | Process environment / `.env` through `ConfigService`.           | Running HTTP listener; exit code 1 on startup failure. | Node process entry (`node dist/main.js`).            |
| `src/bootstrap.ts` → `createFastifyAdapter()`                         | Creates the Fastify adapter with Pino logging, UUID request IDs, ignored client IDs, and a query-stripping request serializer. | None at call time.                                              | `FastifyAdapter`.                                      | `createApplication()`.                               |
| `src/bootstrap.ts` → `configureApplication()`                         | Applies `api` prefix, URI v1, validated log level, `x-request-id` hook, shutdown hooks.                                        | A `NestFastifyApplication`.                                     | Mutated, fully configured app.                         | `createApplication()`.                               |
| `src/bootstrap.ts` → `createApplication(module?)`                     | Builds an app without listening; shared production/test path; `abortOnError: false`.                                           | Optional root module (defaults to `AppModule`).                 | `Promise<NestFastifyApplication>`.                     | `main.ts`; `test/helpers/start-test-application.ts`. |
| `src/app.module.ts` → `AppModule`                                     | Root module: global config, health feature module, global exception filter.                                                    | Nest module metadata.                                           | Application composition.                               | `bootstrap.ts`; failure and lifecycle test modules.  |
| `src/config/environment.ts` → `environmentSchema` / `Environment`     | Defines and infers `NODE_ENV`, `HOST`, `PORT`, `LOG_LEVEL`; defaults and coercion.                                             | Raw string environment.                                         | Validated object or Zod error.                         | `ConfigModule.forRoot()`; tests.                     |
| `src/health/health.module.ts` → `HealthModule`                        | Groups health controller/provider.                                                                                             | None.                                                           | Feature module.                                        | `AppModule`.                                         |
| `src/health/health.controller.ts` → `HealthController`                | Maps `GET health/live` and `GET health/ready`; returns service results.                                                        | HTTP request (no body/params used).                             | `LivenessResponse` / `ReadinessResponse`.              | Nest router.                                         |
| `src/health/health.service.ts` → `HealthService`                      | Builds liveness/readiness payloads; readiness has no invented dependencies.                                                    | `process.uptime()`, current time.                               | Plain response objects.                                | `HealthController`.                                  |
| `src/common/filters/all-exceptions.filter.ts` → `AllExceptionsFilter` | Preserves statuses, sanitizes 5xx, strips query strings, logs 5xx, returns one JSON envelope, avoids second responses.         | Exception, `ArgumentsHost`, `HttpAdapterHost`, `ConfigService`. | JSON error response; Fastify error log.                | Nest global `APP_FILTER`.                            |
| `test/helpers/start-test-application.ts` → `startTestApplication()`   | Starts the real app on an ephemeral loopback port and returns its base URL.                                                    | Optional test module.                                           | `{ app, baseUrl }`; caller must close.                 | All HTTP and lifecycle tests.                        |

The health service declaration also exports `LivenessResponse`, `ReadinessResponse`, and
`ReadinessCheck` interfaces so tests and future checks share the contract.

### API contract delivered

| Method | Path                   | Success                   | Notes                                                                 |
| ------ | ---------------------- | ------------------------- | --------------------------------------------------------------------- |
| `GET`  | `/api/v1/health/live`  | `200` JSON liveness body  | Reports process metadata; no dependency checks.                       |
| `GET`  | `/api/v1/health/ready` | `200` JSON readiness body | `checks: []` because no dependency exists; future dependencies → 503. |

All responses include a server-generated UUID in `x-request-id` and
`application/json; charset=utf-8`. Errors use:

```json
{
  "statusCode": 404,
  "error": "Not Found",
  "message": "Cannot GET /api/v1/unknown",
  "path": "/api/v1/unknown",
  "method": "GET",
  "requestId": "<uuid>",
  "timestamp": "<iso-8601>"
}
```

Outside development, all 5xx responses force the standard status title and
`"An unexpected error occurred."`, regardless of exception class. Query strings are removed from
`path`, from Nest's default 404 message, and from request/error logs. Development intentionally
exposes exception messages, but never stack traces to clients.

Exact payloads, headers, status codes, and curl examples are in
[`API_REFERENCE.md`](API_REFERENCE.md). Full flows are in
[`REQUEST_LIFECYCLES.md`](REQUEST_LIFECYCLES.md).

### Data flow

```mermaid
sequenceDiagram
    participant Client
    participant Fastify
    participant Nest as Nest router
    participant Controller as HealthController
    participant Service as HealthService
    participant Config as ConfigService/Zod

    Client->>Fastify: GET /api/v1/health/live
    Fastify->>Fastify: genReqId() -> UUID
    Fastify->>Fastify: onRequest -> x-request-id header
    Fastify->>Fastify: Pino request log (pathname only)
    Fastify->>Nest: route /api/health/live (version 1)
    Nest->>Config: resolve validated configuration
    Nest->>Controller: invoke getLiveness()
    Controller->>Service: getLiveness()
    Service-->>Controller: status, service, timestamp, uptimeSeconds
    Controller-->>Nest: plain object
    Nest-->>Fastify: serialize JSON
    Fastify-->>Client: 200 + body + x-request-id
    Fastify->>Fastify: Pino completion log with same reqId
```

Configuration data flow is separate and happens once at startup: process environment overrides an
optional `.env` in the process working directory; Zod validates/coerces; `ConfigService` exposes
typed values; `configureApplication()` reads `LOG_LEVEL`; `main.ts` reads `HOST` and `PORT`.

### Tests delivered

Stage 1 finished with 5 test files and 17 tests. The review changed the count from 16 to 17: one new
regression test for 5xx `HttpException` sanitization, plus a strengthened 404 test that asserts a
secret query token is not reflected.

| File                     | Tests | What is covered                                                                                           |
| ------------------------ | ----- | --------------------------------------------------------------------------------------------------------- |
| `health.service.test.ts` | 2     | Liveness metadata; readiness without invented dependencies.                                               |
| `configuration.test.ts`  | 5     | Defaults, port coercion, invalid values, value redaction, real `ConfigModule` rejection.                  |
| `health.http.test.ts`    | 4     | Live/ready responses, content type, server-generated UUID, ignored client UUID.                           |
| `errors.http.test.ts`    | 4     | 404 without query reflection, safe plain 500, sanitized 5xx `HttpException`, production module isolation. |
| `lifecycle.test.ts`      | 2     | HTTP socket closure; `OnApplicationShutdown` execution.                                                   |

The exact test names, assertions, setup, teardown, and limitations are in
[`TESTING_REFERENCE.md`](TESTING_REFERENCE.md). Tests use real Nest/Fastify applications on
ephemeral loopback ports and do not mock dependency injection or HTTP.

### Commands executed during Stage 1

These are the commands recorded in the Stage 1 checkpoint. They are history; the full verification
matrix follows.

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

### Stage 1 verification results

| Check                            | Recorded result                                          |
| -------------------------------- | -------------------------------------------------------- |
| Dependency versions and peers    | Verified before installation                             |
| Fresh install                    | Passed; 200 packages added                               |
| Unused `@nestjs/testing` removed | Passed; lockfile updated                                 |
| Type check                       | Passed                                                   |
| Production build                 | Passed; ESM output and decorator metadata verified       |
| Prettier check, first run        | Failed on five newly created files; fixed by `format`    |
| Prettier check, after formatting | Passed                                                   |
| ESLint                           | Passed with no findings                                  |
| Vitest                           | 5 files passed; 17 tests passed; 0 failed; 0 skipped     |
| Development server               | Served live/ready/404; ignored a client-supplied ID      |
| Production server                | Served live/ready/404                                    |
| Invalid configuration            | Exit 1; `PORT` identified; invalid value not echoed      |
| Direct `SIGTERM`                 | Exit 143 (signal re-raised) in 14 ms; port 4000 released |
| Request logs                     | `reqId` matched response header and error body           |
| `LOG_LEVEL=error`                | Fastify request and info logs suppressed                 |
| Frozen-lockfile install          | Passed                                                   |
| Root `verify`                    | Passed after documentation updates                       |
| Engineering book JSON            | Parsed and structurally validated                        |
| Leftover background servers      | None; port 4000 free after smoke tests                   |
| Dependency audit                 | Full workspace and production audit clean                |
| Independent internal review      | Completed; material findings fixed; 17 tests passing     |

The 404 smoke-test `Connection: keep-alive` headers and timing values are ordinary HTTP behavior,
not performance or production-readiness evidence.

**Documentation backfill check (2026-12-07):** this record was reconciled against the working tree,
and `corepack pnpm --filter @resumable/api test` was re-run under Node `24.23.0`. Vitest reported
`Test Files 5 passed (5)` and `Tests 17 passed (17)`. That is a confirmation of the test suite at
backfill time, not a new claim about the omitted build or smoke tests.

### Problems encountered and resolutions

| Problem                                                                       | Resolution                                                                                                                                           | Trade-off / residual risk                                                        |
| ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| TypeScript 6 `TS4111` under `noPropertyAccessFromIndexSignature`.             | The filter uses bracket access and local variables for `Record<string, unknown>` fields.                                                             | Slightly more verbose filter code.                                               |
| Prettier check failed on five new files.                                      | Formatted with repository configuration; check then passed.                                                                                          | None; no rule was weakened.                                                      |
| Nest aborted in its own exception zone before `main.ts` could handle startup. | `createApplication()` passes `abortOnError: false`; startup rejection reaches `main.ts`, which logs and exits 1.                                     | Nest still logs the initialization stack to the server log.                      |
| pnpm ignored `@swc/core`'s install script.                                    | The prebuilt native binding still loaded; SWC transformed decorators and metadata.                                                                   | No global config or script approval was added; future pnpm changes must recheck. |
| Vitest's default transform lacked decorator metadata.                         | Added `unplugin-swc` and `@swc/core`; real HTTP tests prove constructor injection.                                                                   | Two compilers exist: `tsc` for builds, SWC for tests.                            |
| Development smoke shutdown used a process group and exited 143.               | A separate direct-node compiled process verified prompt socket release; 143 is signal re-raising, not a crash.                                       | Dev wrapper behavior differs from direct process behavior.                       |
| `@nestjs/testing` was installed but unused.                                   | Removed after tests used real `NestFactory` applications.                                                                                            | None; smaller dependency surface.                                                |
| `LOG_LEVEL` did not control Nest lifecycle logs.                              | Documented the split: Fastify/Pino owns request/error logs; Nest owns lifecycle messages.                                                            | Operators see two logging styles.                                                |
| Review: 5xx `HttpException` messages could leak internals.                    | Filter forces a standard title and generic message for every 5xx outside development; regression test uses a PostgreSQL connection string.           | Development still exposes messages intentionally.                                |
| Review: query strings reflected in error bodies/logs.                         | Filter uses pathname for `path`, log `url`, and 404 message rewrite; Fastify request serializer strips query strings. Test + smoke check.            | Query strings are treated as non-secret; clients must still avoid secrets there. |
| Review: post-send 5xx failures were not logged.                               | The filter computes status and logs 5xx before the `reply.sent`/`headersSent` early return.                                                          | Logging may include an exception after the response is already broken.           |
| Review: string `HttpException` used the class name as title.                  | Fallback title comes from Node `STATUS_CODES`.                                                                                                       | Unknown status codes still fall back to the exception name.                      |
| Review: `reflect-metadata` only imported in `main.ts` and test setup.         | `bootstrap.ts` also imports it before decorated modules are evaluated.                                                                               | Redundant but safe import.                                                       |
| Review: test teardown could mask startup failure.                             | HTTP suites guard `afterAll` before closing an application.                                                                                          | A startup failure may surface as an unclosed app rather than a second error.     |
| Review: low dev-only `minimatch` advisory via `@nestjs/cli`.                  | A scoped override pins `@nestjs/cli>minimatch` to `11.0.10`; full and production audits report clean. See the discrepancy note in `RESEARCH_LOG.md`. | Dev-only toolchain override must be revisited when the CLI updates.              |

### Independent review findings

The independent internal review was read-only and found no blocker. It inspected configuration
precedence, request IDs, logging, exception handling, dependency injection, ESM metadata, tests,
shutdown, test-only code exclusion, and dependency advisories.

| Severity | Finding                                                            | Status           | Regression evidence                                                           |
| -------- | ------------------------------------------------------------------ | ---------------- | ----------------------------------------------------------------------------- |
| High     | 5xx `HttpException` responses bypassed message/title sanitization. | Fixed            | New real HTTP test throws `InternalServerErrorException` with a DB URL.       |
| Medium   | Query strings were reflected in 404 bodies and request logs.       | Fixed            | Strengthened 404 test with `?token=SECRET-QUERY-TOKEN`; live log smoke check. |
| Low      | 5xx failures after headers were sent were not logged.              | Fixed            | Code-order review; no dedicated automated assertion.                          |
| Low      | String `HttpException` used the class name as the error title.     | Fixed            | Uses Node HTTP status phrases; covered indirectly by 5xx test.                |
| Low      | `reflect-metadata` was not loaded by the reusable bootstrap.       | Fixed            | Import added to `bootstrap.ts`; no dedicated test.                            |
| Low      | Test teardown could mask a startup failure.                        | Fixed            | `if (testApplication)` guards in HTTP suites; no dedicated test.              |
| Low      | Dev-only `minimatch` advisory through `@nestjs/cli`.               | Resolved in tree | Scoped override to `11.0.10`; `pnpm audit` reports no known vulnerabilities.  |

At Stage 1, `NODE_ENV` defaulted to `development` and shutdown had no explicit drain deadline.
Audit 01 later changed the safe default to `production` and added a 5-second last-resort shutdown
deadline; normal readiness/provider cleanup is now explicit.

### Security, reliability, and scalability

**Security posture (implemented):**

- Loopback binding by default; containers must opt into `HOST=0.0.0.0`.
- Server-generated UUID request IDs; client IDs ignored, preventing correlation spoofing.
- Safe 5xx responses outside development: no stack traces, internal paths, exception messages, or
  query strings.
- Environment validation names the invalid field without echoing its value.
- Request bodies, cookies, authorization headers, and arbitrary headers are not logged.
- Request method and pathname are logged; query strings are stripped.
- `.env` is gitignored; `.env.example` contains no secrets.
- No authentication, authorization, CORS, TLS termination, rate limiting, or security headers yet.
  The API must not be exposed to untrusted networks or described as production-hardened.

**Reliability posture (implemented):**

- Invalid configuration fails before the listener starts.
- Health endpoints are deterministic and dependency-free.
- A global filter returns one response and logs 5xx failures, including post-send failures.
- Graceful shutdown closes the HTTP socket and runs Nest shutdown hooks.
- Real HTTP tests exercise the same bootstrap path as production.

**Scalability posture:**

No scalability claim is made. At the Stage 1 baseline there was one process, no database, no queue,
no worker, and no load test. The architecture intends a modular monolith with separate API and worker
processes and PostgreSQL as the initial state store and queue, but those remain planned. Queue
contention and throughput must be measured before any scale claim.

### Limitations and improvements

Stage 1 baseline limitations:

- No database, persistence, authentication, worker, execution engine, frontend, CLI, or SDK.
- Readiness is shallow: it returns `checks: []` and cannot exercise HTTP 503.
- Request IDs are not propagated to downstream systems because none exist.
- `LOG_LEVEL` controls Fastify/Pino, not Nest lifecycle logs.
- No CORS, security headers, rate limiting, metrics, tracing, or CI.
- No database/Testcontainers tests, load tests, or coverage thresholds.
- Shutdown has no drain deadline or forced connection close.
- Development intentionally exposes exception messages.
- No performance or production-readiness claim is supported.
- External Codex review has not been performed; the completed review was internal.

Reasonable improvements, in later checkpoints:

- Add PostgreSQL/Kysely/migrations and a real readiness check with 503 behavior.
- Add Testcontainers integration tests when a database exists.
- Add request-scoped structured logging policy and log redaction tests.
- Add CI for format, lint, typecheck, test, build, and book validation.
- Add CORS and security headers when a browser client exists.
- Revisit shutdown draining once requests can be long-running.
- Reconcile the engineering book's metadata and stage pointer at every checkpoint.

## Part III — Stage 2: PostgreSQL and Kysely database foundation

### Starting state and objective

Stage 1 was committed as `5f26ee0`. The API had health endpoints, request IDs, safe errors, and no
persistence. Stage 2 adds durable PostgreSQL, a framework-independent database package, explicit
migrations, pool lifecycle, database-aware readiness, and real PostgreSQL tests.

### Chronological implementation sequence

1. Rechecked Docker services and ports. Ports 5432/5433 (PostgreSQL) and 6379/6380 (Redis) were
   occupied by unrelated projects; port 5434 was free.
2. Researched Kysely 0.29.9, pg 8.23.1, @types/pg 8.23.1, testcontainers 12.2.2,
   @testcontainers/postgresql 12.2.2, and PostgreSQL 18.7.
3. Added `compose.yaml` with the pinned PostgreSQL image digest, loopback port 5434, named volume at
   `/var/lib/postgresql`, and a `pg_isready` healthcheck.
4. Added `packages/database`: config schema, pool/Kysely factory, timeout helper, readiness query,
   typed schema, static migrations, migrator wrappers, and CLI.
5. Added the initial `app_metadata` migration and migration registry.
6. Added `DatabaseModule`, pool lifecycle, and readiness indicator to the API.
7. Extended API configuration with database settings and changed readiness to 200/503.
8. Added Testcontainers suite for the database package.
9. Added API Testcontainers global setup, database-unavailable HTTP test, and pool-cleanup lifecycle
   test.
10. Added Compose config validation and a GitHub Actions workflow definition.
11. Ran migrations against Compose, started the compiled API, verified readiness 200, stopped
    PostgreSQL for 503, restarted for 200 recovery, and verified SIGTERM cleanup.
12. Added ADR 0003, Stage 2 checkpoint, database reference, and reconciled living docs/book.
13. Made migration scripts load the repository-root `.env` via `--env-file-if-exists` and verified
    the documented `pnpm db:migrate` workflow against the persisted volume.

### Dependencies and purposes

| Dependency                 | Version            | Purpose                    |
| -------------------------- | ------------------ | -------------------------- |
| Kysely                     | 0.29.9             | Typed SQL and migrations   |
| pg                         | 8.23.1             | PostgreSQL pool driver     |
| @types/pg                  | 8.23.1             | TypeScript declarations    |
| testcontainers             | 12.2.2             | Real PostgreSQL containers |
| @testcontainers/postgresql | 12.2.2             | PostgreSQL module          |
| PostgreSQL image           | 18.7-alpine digest | Local/CI database          |

### Significant files and call chains

- `packages/database/src/config.ts` → validated `DatabaseConfig`.
- `packages/database/src/client.ts` → `pg.Pool` + `Kysely<Database>` + idempotent `close()`.
- `packages/database/src/readiness.ts` → bounded admitted readiness probe (replaced the earlier health helper).
- `packages/database/src/migrator.ts` → `Migrator` latest/down/status; throws on Kysely error.
- `packages/database/src/migrations/index.ts` → explicit static migration registry.
- `apps/api/src/database/database.module.ts` → `DATABASE_CLIENT` and `DATABASE_CONFIG`.
- `DatabaseHealthIndicator.check()` → up/down + latency, no leaked error.
- `HealthService.getReadiness()` → database check.
- `HealthController.getReadiness()` → passthrough reply status 200/503.
- `DatabaseLifecycleService.onApplicationShutdown()` → `pool.end()`.

### Schema and data flow

```mermaid
flowchart LR
  CLIENT["HTTP client"] --> API["Nest HealthController"]
  API --> HS["HealthService"]
  HS --> DHI["DatabaseHealthIndicator"]
  DHI --> DB["packages/database"]
  DB --> K["Kysely"]
  K --> P["pg.Pool"]
  P --> PG[("PostgreSQL 18.7")]
  CLI["database CLI"] --> MIG["Kysely Migrator"]
  MIG --> PG
```

Initial schema: `app_metadata(key text primary key, value text not null, updated_at timestamptz not
null default now())` plus Kysely's `kysely_migration` and `kysely_migration_lock`.

### Actual problems and solutions

1. **Kysely lazy pool leak.** `db.destroy()` did nothing before the first query, so a pool survived
   shutdown. The lifecycle test exposed it. Fixed by making the factory own the pool and call
   `pool.end()` once.
2. **Workspace directory shape.** Initial copy put package contents directly under `packages/`.
   pnpm's workspace lookup failed; corrected to `packages/database`.
3. **Typecheck raced database build.** Running API typecheck in parallel with the first database
   build failed to resolve types. Root verification now builds before typechecking.
4. **Strict env index signature.** `process.env.DATABASE_URL` required bracket access.
5. **Ignored optional native build scripts.** `cpu-features`, `protobufjs`, and `ssh2` from
   Testcontainers did not need manual approval; tests worked.
6. **Dev-only advisories.** Full audit reports four moderate Testcontainers transitive findings;
   production audit is clean and no unsafe override was added.

### Verification

- Database tests: 3 files, 21 passed.
- API tests: 8 files, 29 passed.
- Total: 11 files, 50 passed, 0 failed, 0 skipped.
- Compose migration apply/status/re-run passed.
- Live readiness 200/503/200 recovery; liveness 200 during failure.
- SIGTERM exit 143 in 19 ms; pool and port released.
- Production audit clean; remote CI not run.

### Security, reliability, scalability

- Loopback PostgreSQL, non-production example credentials, ignored real `.env`.
- Connection URL and driver errors never returned to clients.
- Bounded readiness query, pool max, connection/idle timeouts, idle error handler.
- Explicit migrations; no DDL on API startup; Kysely transaction/advisory lock documented.
- Single database is a shared failure domain; no pooler, replicas, backups, or load evidence.

### Stage 2 Socratic questions

1. Why does a lazy pool make `db.destroy()` unsafe as the only cleanup path?
2. What is the difference between liveness, readiness, and startup validation when the database is
   down?
3. Why does a migration batch rollback entirely on PostgreSQL when a later migration fails?
4. Why is a static migration provider easier to reason about under ESM/NodeNext?
5. What does Testcontainers prove that a mocked database cannot?
6. Why should the API not run migrations at startup?
7. What must be measured before calling PostgreSQL an adequate task queue at scale?

### Exercises

- Stop PostgreSQL while the API runs. Observe readiness 503 and liveness 200, then restart and
  observe recovery.
- Add a second migration that creates a table. Verify status, idempotence, and transaction rollback
  by deliberately failing a later migration.
- Break `DATABASE_URL` and confirm the API refuses startup only when configuration is invalid, not
  when a valid database is merely unreachable.
- Inspect `pg_stat_activity` during shutdown to confirm pooled clients are released.

## Part IV — Audit 01 remediation (2026-12-07)

### Audit basis and P1/P2 scope

An independent Codex engineering audit identified two P1 and four P2 areas. The remediation kept
the approved architecture and resolved:

- **P1 database readiness/resource lifecycle:** response deadlines did not prove socket, connection,
  waiter, or shutdown cleanup; shared-pool probes could saturate or strand resources.
- **P1 production error/credential protection:** `NODE_ENV` omitted defaulted to development, and
  arbitrary exception objects/messages/causes/stacks could be serialized into logs.
- **P2 framework-level HTTP errors:** malformed URL targets bypassed Nest correlation and reflected
  raw input.
- **P2 test isolation:** a shared `.tmp` marker allowed overlapping runs to collide.
- **P2 Docker Compose isolation:** an explicit global volume name was shared across projects.
- **P2 CI reproducibility:** actions used moving tags and test images used tag-only references.
- Additional requirements: dependency-advisory investigation and concurrent-migrator coverage.

### Reproduction evidence

- The pre-fix readiness probe returned `DatabaseTimeoutError` in 252 ms against a silent TCP peer,
  but a connection remained open after 750 ms and pg logged a background
  `driver.acquireConnection` failure after the HTTP deadline. This demonstrated that a caller
  timeout is not resource cleanup.
- With `NODE_ENV` omitted, the pre-fix environment schema produced `development`.
- A malformed URL returned Fastify's default `FST_ERR_BAD_URL` body with no `x-request-id`, no
  `path`, no `method`, and the raw invalid URL/query in the message.
- The pre-fix filter logged the whole exception object (`err: exception`), including message, cause,
  and stack.
- The pre-fix API test setup wrote one shared `.tmp/resumable-test-database-url.json`.
- Compose resolved the same explicit `resumable_postgres_data` volume under every project name.

### Selected database design

Readiness no longer uses the application Kysely pool. A dedicated one-shot `pg.Client` is created for
each admitted probe:

- admission is limited by `DATABASE_READINESS_MAX_CONCURRENT` (default 1); overlapping probes return
  a safe 503 instead of queueing;
- `connectionTimeoutMillis` covers TCP/TLS/startup/auth and the initial ReadyForQuery;
- `statement_timeout` bounds server-side execution;
- a hard outer timer destroys the socket for post-handshake stalls;
- `client.on('error')` prevents uncaught client errors;
- cleanup calls `client.end()` best-effort and then destroys `client.connection.stream` because
  pg's public `end()` can wait indefinitely on a silent peer;
- `DatabaseReadinessProbe.close()` destroys an in-flight probe;
- the app pool remains independent, so readiness cannot exhaust business connections.

The use of `connection.stream` is intentionally narrow and justified: `@types/pg` exposes it and
pg-pool uses the same property for its own connection deadline. Kysely's AbortSignal was rejected as
the primary mechanism because it bounds the caller, not the pool waiter or connection lifetime;
`cancel query` needs a control connection and can leave the main connection held.

### Alternate approaches tried or rejected

1. **Promise.race around the old Kysely query.** Rejected: the response returned but the pool waiter
   and connection remained; a background acquire failure appeared after the deadline.
2. **Kysely `cancel query`/`kill session`.** Rejected as the primary path: cancellation requires a
   control connection, can deadlock under pool saturation, and does not bound cleanup.
3. **`query_timeout` only.** Rejected: pg can report a read timeout while leaving a busy active query
   and connection.
4. **Awaiting `client.end()` on timeout.** Rejected: silent peers can leave it pending indefinitely.
5. **Replacing Fastify's error handler after init.** Rejected: Fastify warns about override and it
   risks nesting around Nest's exception layer. The final design keeps Nest's filter for routed and
   parser errors and uses documented `frameworkErrors` for malformed URL targets.
6. **Shared test marker with a random suffix discovered by workers.** Rejected in favor of an
   environment-provided run-scoped context file.
7. **Global Compose volume with a project-prefixed interpolation.** Rejected because it depends on
   an environment variable; removing the explicit name lets Compose derive the project scope.

### Production error protections

- `NODE_ENV` defaults to `production`; `.env.example` opts into development locally.
- The HTTP filter logs only `errorName`, `errorCode`, status, method, pathname, and request ID.
- `SafeNestLogger` never serializes Error message, cause, or stack. It logs safe metadata for Error
  objects and redacts connection strings/passwords/tokens/Bearer values in strings.
- Startup failures use `SafeNestLogger`; the main catch logs only a stable classification.
- Database pool callbacks and migration CLI errors log stable metadata, not driver messages.
- Error bodies include stable `code` values (`HTTP_<status>` or `INTERNAL_ERROR`).
- Tests inject sentinel credentials into exception messages, nested causes, and HTTP/startup logs.

### Framework errors and correlation

- Malformed JSON and unsupported media types still flow through Nest mapping; the filter detects
  `FST_ERR_*` causes and returns stable `Malformed request.` / `Unsupported Media Type.` messages.
- Malformed URL targets use Fastify `frameworkErrors`, which now sets `x-request-id`, strips query
  strings, and returns the standard envelope.
- Tests cover 400 malformed JSON, 415 media type, 400 malformed URL, and log/body sentinels.
- Node HTTP parser-level failures happen before a Fastify request ID exists. They remain a documented
  boundary; universal correlation is not claimed.

### Test isolation and shutdown assertions

- Each Vitest run creates `.tmp/resumable-vitest-<uuid>/database.json`; the path is passed through
  `RESUMABLE_TEST_CONTEXT_FILE`, including the global-setup child process.
- Global setup removes its run directory on success, failure, or teardown.
- Two overlapping test processes completed successfully with separate containers/contexts.
- Lifecycle tests now assert a successful database query before close, the exact
  `Cannot use a pool after calling end on the pool` failure after close, ECONNREFUSED after the
  listener closes, and probe closure; no arbitrary rejection is accepted.
- `main.ts` arms a 5-second unref'd shutdown deadline as a last resort; readiness/provider cleanup
  happens first.

### Infrastructure and migration verification

- Compose volume key is now `postgres_data` with no global `name`. Under default project `resumable`,
  the existing physical volume remains `resumable_postgres_data`; projects `audit-a` and `audit-b`
  derive distinct volumes. No volume was deleted.
- Testcontainers now uses the same digest-pinned PostgreSQL image as Compose.
- Actions are SHA-pinned, runner is `ubuntu-24.04`, `contents: read` is preserved, and remote CI is
  not claimed.
- Concurrent migrators against an empty database produced exactly one successful migration and one
  `kysely_migration` row.
- Four moderate dev-only Testcontainers archive advisories remain; production audit is clean and no
  unsafe major override was added.

### Why the original 34 tests missed the defects

- The original readiness test used a reachable database and connection-refused 503; it never held a
  silent peer, stalled after handshake, saturated the shared pool, flooded admission, or inspected
  sockets after a deadline.
- The 503 test checked the HTTP response but not residual connections or process-level resource use.
- Error tests checked response bodies but did not capture pino/Nest logs or include nested causes.
- Framework tests could not exist before the framework error path was exercised; malformed JSON and
  media type were not covered.
- The test URL was shared on disk, so overlapping-run behavior was untested.
- The Compose model was validated but not under two project names.
- The migration test covered apply/repeat/down, not concurrent migrators.
- Passing tests proved the intended happy paths, not the failure-mode cleanup and log redaction
  properties the audit targeted.

### Future Socratic questions and experiments

1. Why does a 250 ms HTTP response not prove that a 5 s connection attempt stopped?
2. What resources exist between `pool.connect()` and a completed `SELECT 1`? Which one does an
   AbortSignal release?
3. Why can `query_timeout` leave a pg client busy even after the caller receives an error?
4. What makes a dedicated readiness client safer than a shared pool for a liveness/readiness probe?
5. Why is `connection.stream.destroy()` used despite being outside pg's documented API? What would a
   public-only alternative leave unbounded?
6. How do Fastify `frameworkErrors`, Nest exception filters, and Node `clientError` differ in
   request-ID availability?
7. Why does log redaction require controlling the logger call shape, not only the HTTP body?
8. How would you prove that overlapping Vitest runs do not share a database?
9. Why does removing an explicit Compose volume name preserve the default project's existing data?
10. What would a concurrent-migration test look like without an advisory lock? What would fail?

Practical experiments:

- Run 50 readiness probes against a black-holed TCP peer with max concurrency 1 and inspect server
  sockets and `pg_stat_activity`.
- Stall a proxy after ReadyForQuery, then clear the stall and verify recovery without restarting the
  API.
- Insert a sentinel password into a thrown error and its `cause`; assert HTTP, Fastify, Nest startup,
  and CLI outputs exclude it.
- Run two Vitest instances concurrently and inspect `.tmp` directories before/after teardown.

### Audit remediation verification snapshot

- Database suite: 3 files, 21 tests.
- API suite: 8 files, 29 tests.
- Total: 11 files, 50 passed, 0 failed, 0 skipped.
- Readiness: silent peer, post-handshake stall, admission, saturated pool, shutdown, recovery.
- HTTP: malformed JSON 400, unsupported media 415, malformed URL 400 with request ID, sentinel logs.
- Concurrent migration: exactly one applied migration.
- Compose: project-scoped volume; existing default volume preserved.
- CI: SHA-pinned actions and digest image; remote run still unverified.
- Audit: production dependencies clean; four moderate dev-only Testcontainers advisories remain.

## Part V — Stage 3: authentication and workspaces (2026-12-07)

### Starting state and objective

Stage 2 was committed as `0741d73` with 21 database tests, 30 API tests, and a clean working tree.
Stage 3 had to add an identity and tenancy boundary without implementing workflow definitions,
execution, workers, AI providers, a frontend, CLI, or SDK.

In scope: users, workspaces, memberships, sessions, API keys, Argon2id, cookie/CSRF security,
guards, rate limiting, CORS, workspace isolation, and real PostgreSQL/HTTP tests.

### Chronological implementation sequence

1. Verified dependency compatibility: `@node-rs/argon2` 2.2.2, `@fastify/cookie` 11.1.5,
   `@fastify/cors` 11.4.3, and `kysely` 0.29.9. A local Argon2id hash/verify check produced
   `$argon2id$v=19$m=19456,t=2,p=1`.
2. Added migration `0002_create_auth_tables` with users, workspaces, memberships, sessions, and API
   keys, including unique/FK/role/scope constraints and the last-owner trigger.
3. Expanded Kysely table types and exports. `Generated<string>` was required for database-default
   UUID primary keys so inserts did not demand an `id`.
4. Implemented password/token services, cookie policy, fixed-window rate limiting, auth service,
   auth guard, scope guard, session-only guard, and auth endpoints.
5. Implemented workspace service/controller/guard: creation, listing, details, member add/update/
   remove, last-owner checks under a workspace row lock, and API-key lifecycle.
6. Registered `@fastify/cookie`, conditional CORS, a 128 KiB body limit, and production cookie
   behavior in the shared bootstrap.
7. Added auth, workspace, security, and schema-invariant tests against real PostgreSQL. Updated
   Stage 2 migration assertions for the new migration.
8. Independent review found a high database typecheck failure due to a required DB-default column,
   a medium per-IP login-rate-limit bypass, and low/latent cascade/guard/enumeration issues. Fixed
   all material findings and added negative tests.

### Significant files and call chains

- Registration: `AuthController.register` → `registerSchema` → `AuthRateLimiter.consume` →
  `AuthService.register` → `PasswordService.hash` → transaction (`users`, `auth_sessions`) →
  `CookieService.setSession`.
- Login: `AuthController.login` → per-IP + per-account limiter → `AuthService.login` →
  `PasswordService.verify`/`verifyDummy` → session insert → cookies.
- Authenticated request: `AuthGuard` → `AuthService.authenticateSession` or
  `authenticateApiKey` → CSRF check for unsafe session methods → `WorkspaceGuard` → role/scope
  guards → service.
- Workspace mutation: `WorkspacesService` transaction → workspace `FOR UPDATE` → actor owner check
  → last-owner check → update/delete. PostgreSQL trigger is the backstop.
- API key: `WorkspacesService.createApiKey` → random prefix/secret → SHA-256 hash insert. Secret is
  returned once; listing never selects the hash.

### Security decisions

- Opaque server-side sessions over JWTs so logout/revocation and membership changes are immediate.
- Argon2id with 19 MiB, 2 iterations, parallelism 1, 32-byte output.
- Production `__Host-` cookies: `Secure`, `HttpOnly` session, `SameSite=Lax`, `Path=/`, no `Domain`.
- CSRF double-submit token bound to the session hash, required on all session mutations.
- API keys: public prefix, 256-bit secret, SHA-256 storage, workspace binding, explicit scopes,
  one-time display, owner/session-only management.
- Per-IP login bucket plus per-account bucket; registration IP bucket not reset on success.
- Explicit CORS allowlist, disabled by default; wildcard/path origins rejected.
- PostgreSQL trigger + transactional row lock for last-owner protection.
- Cross-workspace authorization denied with 403 even for known IDs.

### Verification

| Check                           | Result                                                           |
| ------------------------------- | ---------------------------------------------------------------- |
| Database suite                  | 4 files, 24 tests passed                                         |
| API suite at Stage 3 checkpoint | 11 files, 52 tests passed                                        |
| Total                           | 15 files, 76 tests passed                                        |
| Formatting/lint/build/typecheck | Passed                                                           |
| Duplicate registration race     | One 201, one 409                                                 |
| Session expiry/revocation       | 401 after expiry/logout                                          |
| CSRF                            | Missing/cross-session token 403; matching token succeeds         |
| Login rate limiting             | Per-account and rotating-email per-IP limits return 429          |
| API-key lifecycle               | Secret once; revocation 401; creator removal invalidates key     |
| Workspace isolation             | Cross-workspace reads/writes 403                                 |
| Concurrent ownership changes    | One success, one 409; one owner remains                          |
| Credential leakage              | Sentinel password/session/API-key values absent from logs/bodies |

### Problems and resolutions

1. **Kysely required generated IDs on insert.** Changed UUID primary keys to `Generated<string>`.
2. **Nest 12 has no `TooManyRequestsException`.** Used `HttpException` with
   `HttpStatus.TOO_MANY_REQUESTS`.
3. **Argon2id is an ambient const enum under `verbatimModuleSyntax`.** Used the documented numeric
   algorithm value 2 with an explanatory comment.
4. **Environment capture made CORS/cookie tests unreliable.** Tested cookie policy through the
   cookie service and CORS through an explicit application option plus the real schema.
5. **Registration success reset the rate-limit bucket.** Registration now consumes a non-reset IP
   bucket; login success resets only the per-account bucket.
6. **Per-account login keys allowed email rotation.** Added a per-IP login bucket and a bounded
   in-memory map.
7. **Database typecheck was red despite passing tests.** Vitest transpiles without typechecking; the
   database suite's `typecheck` script caught a required DB-default column. The column's insert type
   now models the default.
8. **Triggers blocked cascaded parent deletes.** Added cascade-depth skips for child triggers while
   retaining direct mutation protection, plus a cascade regression test.
9. **`WorkspaceGuard` allowed a missing workspace parameter.** It now denies the request.

### Independent review outcome

The read-only review found no defect in Argon2id parameters, session-token storage, cookie security,
CSRF binding, API-key hashing/scopes, guard ordering, workspace isolation, or the last-owner
transactional invariant. The high/medium/low findings above were fixed before the Stage 3 commit.

### Socratic questions and exercises

1. Why can a session cookie be `HttpOnly` while the CSRF cookie must remain readable?
2. Why is a SHA-256 digest appropriate for a 256-bit session/API-key token but not for a password?
3. What does an AbortSignal or HTTP timeout not release in a database-backed authentication flow?
4. Why does `SameSite=Lax` alone not replace a session-bound CSRF token?
5. How does the API-key inner join to workspace membership make removal fail closed?
6. Why does a per-account rate-limit key allow password spraying unless an IP bucket is added?
7. Why does the last-owner trigger need a workspace row lock to be concurrency-safe?
8. Why did runtime tests pass while typecheck failed, and why must both gates run?
9. Exercise: add a two-owner concurrent demotion test and explain why one request receives 409.
10. Exercise: trace a cross-workspace workflow request through `AuthGuard`, `WorkspaceGuard`, and
    the workspace-filtered SQL query.

## Part VI — Stage 4: workflow definitions and DAG validation (2026-12-07)

### Starting state and objective

Stage 3 was committed as `39def11` with 24 database tests and 52 API tests. Stage 4 had to add a
declarative workflow-definition layer, deterministic DAG validation, immutable workspace versions,
and validated HTTP endpoints without implementing execution, workers, runs, leases, or AI providers.

### Chronological implementation sequence

1. Added the `@resumable/engine` workspace package with Zod, strict definition/node schemas, graph
   analysis, reference validation, limits, and safe validation errors. The package imports no
   NestJS, HTTP, Kysely, or `pg` code.
2. Implemented iterative graph analysis: Kahn cycle detection/topological sort, a min-heap for
   lexicographic ordering, adjacency/dependents maps, sorted roots/terminals, and BigInt ancestor
   masks for upstream-reference checks.
3. Added unit and fast-check property tests plus a branching/convergence example.
4. Added migrations `0003_create_workflow_tables` and `0004_adjust_workflow_definition_size` with workspace workflows, immutable versions,
   unique per-workspace names, unique `(workflow_id, version)`, JSON/size checks, canonical hashes,
   and a direct-mutation trigger.
5. Added `WorkflowsService`/controller: validation before persistence, workflow-row lock for
   version numbering, exact retrieval, workspace-filtered queries, and safe field-path errors.
6. Integrated `@resumable/engine` into the API, added the Vitest source alias, and updated root build
   ordering (`pretypecheck` builds database and engine).
7. Added API tests for validation, cycles/configs, exact versions, concurrency, payload limits,
   cross-workspace denial, and API-key scopes.
8. Updated Stage 3 migration assertions for the new migration and added database workflow/version
   invariant and cascade tests.
9. Left Stage 4 uncommitted for independent Codex review after the full gate.

### Significant files and call chains

- Validation: controller → `workflowDefinitionBodySchema` → `WorkflowsService.validate` →
  `JSON.stringify` + `validateWorkflowDefinitionJson` → `@resumable/engine` schema/graph/reference
  checks.
- Version creation: `WorkflowsService.createVersion` → validation → canonical JSON + SHA-256 →
  transaction → workflow row `FOR UPDATE` → `max(version)+1` insert → workflow timestamp update.
- Retrieval: workspace-filtered `workflows`/`workflow_versions` queries; list omits definitions,
  exact version returns the JSONB definition.
- API boundary: `WorkflowsController` uses `AuthGuard`, `WorkspaceGuard`, and `ScopesGuard`;
  sessions bypass API-key scopes, API keys require `workflows:read`/`workflows:write`.

### Algorithm and data decisions

- Kahn's algorithm is iterative and O(V + E); deterministic ordering adds O(V log V) heap work.
- Ancestor bitmasks are O(1) per check after O(V + E) construction within the 100-node limit.
- 65,536-byte definition limit, 100 nodes, 50 inputs, 20 outputs/node, 50 dependencies/node,
  30 input references/node; strict unknown-key rejection.
- Input references are `$inputs.<name>` or `$nodes.<id>.outputs.<name>` and must target a declared
  output of a transitive ancestor.
- Version numbers are per-workflow and start at 1; the workflow row lock serializes concurrent
  creation and the unique constraint is a backstop.
- Definition hashes use canonical JSON with sorted object keys.
- Direct version UPDATE/DELETE is blocked by a trigger; cascaded workflow deletion is allowed via
  trigger-depth handling.

### Verification

| Check                       | Result                                                                            |
| --------------------------- | --------------------------------------------------------------------------------- |
| Engine suite                | 3 files, 41 tests passed                                                          |
| Database suite              | 4 files, 26 tests passed                                                          |
| API suite                   | 12 files, 63 tests passed                                                         |
| Total                       | 19 files, 130 tests passed                                                        |
| Engine typecheck/build      | Passed                                                                            |
| API/database typecheck      | Passed                                                                            |
| Full `verify`               | Passed                                                                            |
| Concurrent version creation | Five requests produced versions 1–5                                               |
| Graph validation            | Cycles, self/unknown dependencies, invalid configs/references, limits rejected    |
| Immutability                | Direct update/delete rejected; exact version retrieval verified                   |
| Workspace isolation         | Known-ID cross-workspace access denied; API-key scopes/workspace binding enforced |

### Problems and resolutions

1. **Stage 3 tests assumed two migrations.** Updated status/down/concurrency assertions for 0003/0004.
2. **Database-default columns were insert-required in types.** Workflow `description` became
   insert-optional; generated UUIDs were already modeled as generated.
3. **Concurrent version numbering could race.** Added workflow row locking plus unique constraint.
4. **Definition hashes needed stable ordering.** Added canonical key-sorted JSON.
5. **API payload limits needed enforcement beyond the schema.** The API re-serializes the body and
   applies the 65,536-byte engine limit; Fastify also enforces 128 KiB.
6. **Stage 4 remained uncommitted.** The batch is intentionally left for independent Codex review.

### Socratic questions and exercises

1. Why does Kahn's algorithm detect cycles while a topological order is being produced?
2. Why is a min-heap used for deterministic ordering instead of sorting the final array?
3. Why are ancestor bitmasks safe at 100 nodes but unsuitable for an unbounded graph?
4. Why must version creation lock the workflow row even with a unique constraint?
5. Why hash canonical JSON rather than stringifying the request body as received?
6. Why is the engine package kept free of NestJS/HTTP/PostgreSQL imports?
7. Exercise: construct a diamond DAG and verify roots, terminals, adjacency, and topological order.
8. Exercise: run two concurrent version creations and explain the lock/unique-constraint roles.
9. Exercise: reference a downstream node output and explain why validation rejects it.

## Part VII — Stage 5: core durable execution engine (2026-12-08)

### Starting state and objective

Stage 4 was accepted at `d31cd8a` with 147 tests. Stage 5 had to establish explicit execution state
machines, transactional scheduling, append-only history, idempotent run creation, deterministic
built-in execution, and run APIs without adding the separate worker process, leases/recovery, real
AI, or frontend.

### Sequence

1. Added engine execution state machines, runtime input/output validation, reference resolution,
   retry-delay math, and deterministic built-in executors.
2. Added migration 0007 for runs, tasks, dependencies, attempts (fence identity/lease), events,
   idempotency keys, terminal-state triggers, one-running-attempt index, and run API-key scopes.
3. Added `packages/execution`: transactional run creation/materialization, claim with
   `FOR UPDATE SKIP LOCKED`, fenced completion/failure/cancellation, event history, queries.
4. Added `TaskRunner` with executor lookup, timeouts/AbortSignal, output validation, and completion.
5. Added run HTTP endpoints, transactional authorization rechecks, idempotency hashing, bounded
   pagination, cancellation, and run scopes.
6. Added engine, execution-store, execution-schema, and HTTP tests against real PostgreSQL.
7. Corrected all execution time decisions from `now()` to `clock_timestamp()` after PostgreSQL
   research, and added the one-running-attempt partial unique index.

### Transaction and lock decisions

- Global order: run → task → attempt.
- Run creation and task materialization are one transaction with events.
- Claim locks run `FOR SHARE`, then task `FOR UPDATE SKIP LOCKED`, inserts attempt/lease, commits.
- Completion/failure/cancellation/recovery lock run `FOR UPDATE`, then task/attempt; state and
  events commit together.
- No transaction stays open during execution.
- Completion matches attempt ID, fence token, worker, task current attempt, running state, and a
  live `clock_timestamp()` lease.

### Verification

| Suite     |  Files |   Tests |
| --------- | -----: | ------: |
| Engine    |      4 |      55 |
| Database  |      5 |      34 |
| Execution |      1 |      10 |
| API       |     14 |      78 |
| **Total** | **24** | **181** |

Covers linear/parallel/fan-in, concurrent upstream completion, invalid input/output, illegal
transitions, duplicate runs, rollback, failure propagation, cancellation races, duplicate/stale
claims, event/state atomicity, execution schema invariants, cross-workspace isolation, and run API
scopes/pagination.

### Guarantees and non-guarantees

Verified: exact version references, dependency-based readiness, state-machine transitions, atomic
state+events, fenced attempt ownership, durable completed outputs, terminal failure/cancellation,
idempotent creation, and workspace isolation.

Not yet: separate workers/multi-process claims, heartbeat/lease recovery/retries (Stages 6–7),
exactly-once external effects, or real AI/tool execution.

### Socratic questions and exercises

1. Why is a committed state update required if a row lock is held during claim?
2. Why does `now()` make a lease check inaccurate inside a long transaction?
3. Why can two upstream completions both observe a different dependency state without run locking?
4. Why does a partial unique index on one running attempt matter even with task row locks?
5. Why must events and state changes share one transaction?
6. Why is an idempotency request hash needed in addition to a unique key?
7. Exercise: remove the run lock from fan-in scheduling and construct a duplicate-ready race.
8. Exercise: claim a task, let its lease expire, and show which fence predicates reject completion.

## Part VIII — Stage 6: distributed workers and PostgreSQL queue (2026-12-08)

### Starting state and objective

Stage 5 was committed as `fc077a5` with 181 tests. Stage 6 had to add independent worker processes
that claim through PostgreSQL, execute with bounded concurrency and lease renewal, report fenced
results, poll safely, and shut down gracefully.

### Sequence

1. Added `WorkerRuntime` to `@resumable/execution`: concurrency slots, claim/execute loop, bounded
   exponential polling with jitter, structured worker events, lease heartbeat via `TaskRunner`, and
   bounded shutdown.
2. Added `apps/worker` with validated worker/database env, safe JSON logging, process signals, pool
   lifecycle, and a hard shutdown deadline.
3. Added in-process two-worker/fan-in/concurrency/shutdown tests.
4. Added a real child-process test that starts two worker executables against PostgreSQL, completes
   a six-task run, verifies one attempt per task, and terminates with SIGTERM.
5. Kept execution logic shared between API, workers, and tests; no API-process execution.

### Concurrency experiment

Two independent `node dist/main.js` worker processes, concurrency 2 each, claimed six ready delay
tasks. The run completed `succeeded`; six tasks had `attemptCount = 1`; exactly six attempt rows
existed. This is a correctness experiment, not a throughput benchmark.

### Initial Stage 6 gate (before review fixes)

| Suite          |  Files |   Tests |
| -------------- | -----: | ------: |
| Engine         |      4 |      56 |
| Database       |      5 |      35 |
| Execution      |      2 |      15 |
| Worker process |      1 |       1 |
| API            |     14 |      78 |
| **Total**      | **26** | **185** |

### Guarantees and non-guarantees

Verified: separate worker processes, concurrent claims, one attempt per task, concurrency limits,
fan-in under multiple workers, fenced completion, lease renewal, bounded polling, safe logs, and
graceful shutdown.

Not claimed: fairness/FIFO, throughput, exactly-once external effects, or recovery/retry after
lease expiry/crash (Stage 7).

### Socratic questions and exercises

1. Why must the claim transaction commit before the executor runs?
2. Why does a zero-row claim not prove the queue is empty?
3. Why does each worker slot have a distinct worker ID?
4. What happens to an in-flight task on SIGTERM, and what does the lease provide?
5. Exercise: start three workers with concurrency 1 and count attempts per task.
6. Exercise: stop one worker mid-run and rely on Stage 7 recovery to finish the task.

## Part IX — Stage 7: leases, fencing, retries, and crash recovery (2026-12-08)

### Starting state and objective

Stage 6 was committed as `ec4b2c4` with 187 tests. Stage 7 had to make execution reliable across
worker crashes: lease renewal/expiry, fenced stale completion, persisted retries/backoff, bounded
recovery/reconciliation, unknown-outcome safety, and real chaos tests.

### Sequence

1. Added retryable/permanent/exhausted handling in `completeFailure`: persisted `retry_wait`,
   `next_attempt_at` from `clock_timestamp()`, attempt history, cancellation precedence.
2. Added `recoverExpiredAttempts` and `reconcileRuns` with run → attempt/task locks, expired-attempt
   closure, retry/cancel/fail branches, and idempotent concurrent recovery.
3. Added a periodic recovery/reconciliation loop to `WorkerRuntime`.
4. Added executor effect-safety/idempotency/fence context.
5. Added retry/backoff/exhaustion, lease recovery, stale completion, concurrent recovery,
   cancellation, unknown outcome, reconciliation, and restart durability tests.
6. Added a real SIGKILL worker crash test: task A completed, worker killed while task B ran, second
   worker recovered the expired lease, retried B, preserved A, and exited cleanly.
7. Added database-connection-loss survival coverage for the worker loop.

### Retry and recovery semantics

- Retryable failure → attempt failed, task `retry_wait`, backoff persisted, run running.
- Permanent/exhausted → task failed, non-terminal siblings cancelled, run failed.
- Expired lease → attempt `expired`; retry if budget, otherwise fail/cancel; cancellation wins.
- Unknown outcome → task `unknown_outcome`, run `needs_attention`, no retry.
- Stale worker completion rejected by attempt/fence/worker/current-attempt/live-lease checks.
- Recovery is bounded, lock-serialized, and safe alongside multiple workers.

### Initial Stage 7 gate (before review and Audit 03)

| Suite          |  Files |   Tests |
| -------------- | -----: | ------: |
| Engine         |      4 |      56 |
| Database       |      5 |      35 |
| Execution      |      3 |      29 |
| Worker process |      2 |       2 |
| API            |     14 |      78 |
| **Total**      | **28** | **200** |

### Guarantees and non-guarantees

Verified: persisted retries/backoff/exhaustion, expired lease reassignment, stale completion
rejection, concurrent recovery, cancellation during recovery, unknown-outcome non-retry, run
reconciliation, completed-output durability, real worker crash recovery, and worker-loop survival on
database loss.

Not claimed: exactly-once external effects, stopping old external calls, throughput/fairness, live
mid-query database reconnection, or operator unknown-outcome resolution.

### Socratic questions and exercises

1. Why is fencing needed if leases already prevent concurrent claims?
2. Why must retry counters/next-attempt times be persisted?
3. Why can `now()` make an expired lease appear valid?
4. Why does recovery lock the run before the attempt/task?
5. Why must an unknown non-idempotent outcome not be retried?
6. Exercise: kill a worker during a long task and trace lease expiry → retry → completion.
7. Exercise: create two recovery workers and prove each attempt expires once.

## Part X — Stage 8: provider-agnostic LLM execution (2026-12-08)

### Starting state and objective

Stage 7 was committed as `e742e44` with 223 tests. Stage 8 had to add a provider-agnostic LLM package,
real durable model-call evidence, safe BYOK worker configuration, and deterministic tests without
paid provider access.

### Sequence

1. Researched official OpenAI Chat Completions and Gemini `generateContent` contracts, including
   structured outputs, tool calls, usage metadata, request IDs, error envelopes, rate limits, and the
   absence of provider idempotency for these endpoints.
2. Added `packages/llm`: normalized provider/message/tool/usage/error contracts, provider registry,
   bounded HTTP, OpenAI-compatible, Gemini, and mock adapters, and `LlmNodeExecutor`.
3. Extended the engine `llm` node config with provider name, system prompt, output-token limit, and
   structured response format.
4. Added migration 0010 `execution_model_calls`, model-call DB types, immutable/terminal triggers,
   dispatch indexes, and event types.
5. Added `ExecutionStore.startModelCall`/`finishModelCall` and a store-backed journal bound to the
   fenced claim. The LLM executor records admission, dispatch, response/usage/latency/request id,
   and safe errors.
6. Integrated provider configuration into the worker; keys are read only from worker environment and
   are never logged or persisted. The simulated provider is always available.
7. Added deterministic local HTTP fixture tests, durable LLM execution tests, worker config tests,
   and recovery evidence tests.

### Provider/retry decisions

- OpenAI-compatible adapter defaults to `max_completion_tokens` and supports the compatibility
  override `max_tokens`; Gemini uses `responseJsonSchema` and preserves function-call IDs.
- Definitive auth/invalid-request/not-found errors fail without a provider retry. Transient 429s may
  retry; quota/billing 429s do not. Timeout, abort, network, 5xx, malformed, and oversized responses
  are ambiguous and become unknown outcomes rather than blind retries.
- A dispatched model call is durable evidence. If the response cannot be persisted or the lease is
  lost, the task requires attention; it is not silently retried.
- Keys never enter requests stored in the database (adapters put them only in HTTP headers in memory).

### Verification

| Suite     |  Files |   Tests |
| --------- | -----: | ------: |
| Engine    |      4 |      59 |
| Database  |      5 |      40 |
| LLM       |      3 |      12 |
| Execution |      5 |      49 |
| Worker    |      3 |       6 |
| API       |     14 |      78 |
| **Total** | **34** | **244** |

### Guarantees and non-guarantees

Verified: provider-independent adapters, deterministic mock/local HTTP tests, structured output and
tool-call normalization, token usage/request-id/latency persistence, fenced model-call admission,
credential-free evidence/logs, definitive-versus-ambiguous error handling, and unknown evidence after
lease expiry.

Not claimed: exactly-once provider effects, provider idempotency, live paid provider testing,
deterministic live LLM behavior, complete Gemini thought-signature preservation, or model
pricing/budgets (Stage 10).

### Socratic questions and exercises

1. Why is a provider timeout ambiguous even when the client aborts?
2. Why does an OpenAI-compatible tool call use a JSON string while Gemini uses an object?
3. Why must the model-call record be inserted before the provider request?
4. Why does a definitive authentication error not need `needs_attention`?
5. Exercise: force a 429 quota error and trace why it is not retried.
6. Exercise: kill a worker after `model_call_started` and prove recovery marks the call unknown.

## Part XI — Stage 9: durable agent runtime (2026-12-08)

### Starting state and objective

Stage 8 was committed as `9b8e282` with 244 tests. The Stage 9 objective was a multi-step agent that
persists every model call, tool call, and checkpoint, resumes from the latest committed checkpoint,
and never silently repeats an unsafe external effect.

### Sequence

1. Added an engine `AgentJournal` contract and bounded `agent` node configuration (provider/model,
   tools, prompts, response format, and iteration/model/tool/duration/context limits).
2. Added migration `0011_create_agent_tables`: `agent_executions`, append-only `agent_checkpoints`,
   immutable `agent_tool_calls`, and the model-call agent foreign key.
3. Added execution-store agent methods: ensure/load snapshot, complete model call with checkpoint,
   start/complete tool call with checkpoint, finish execution, unresolved-call closure, and
   task-status propagation.
4. Added `StoreAgentJournal` and injected it into `TaskRunner` alongside the model-call journal.
5. Added `@resumable/agent`: typed tool registry, deterministic tools, JSON-schema subset validation,
   output schemas, checkpointed executor, limits, cancellation, and test-only crash fault hooks.
6. Registered the agent executor in the worker and updated the engine workflow schema.
7. Added real-PostgreSQL agent scenarios: single/multi-tool/repeated calls, invalid/unauthorized
   tools, output-schema failure, all limits, crash-resume, safe/unsafe tool crash behavior,
   cancellation after admission, and stale-worker rejection.
8. Added focused agent tool/schema unit tests and database immutability tests.
9. Ran the Stage 9 gate: 36 files, 267 tests.

### Defects found during the stage

- A successful `void` tool-call completion was read as `undefined` and misreported as
  `AGENT_TOOL_RESULT_NOT_PERSISTED`. The completion promise now resolves to an explicit boolean.
- The pending-tool loop indexed a list that it shortened after each result, skipping the second call
  in a two-call turn. Replaced it with a one-call pending queue.
- Removing a completed call from the pending list changed the logical call index on resume. Persisted
  `toolCallOffset` keeps the original index stable.
- The cancellation test pre-admitted the attempt and then called `TaskRunner`, whose second admission
  correctly failed. Replaced the test with a provider gate that cancels after real admission.
- Structured output mapping was applied even when tools were present and the request had omitted the
  structured format. Mapping now follows the same policy as the request.
- The worker-process shutdown test attached its exit listener after `SIGTERM`, so a fast exit could
  look like a timeout. Exit promises are now recorded at spawn time; three repeated worker-suite
  runs passed.

### Verification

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

### Guarantees and non-guarantees

Verified: durable agent identity/checkpoints/tool calls, same-transaction call completion, resume from
the latest checkpoint, no repeat of unresolved model/unsafe-tool calls, allowlisted tools with
argument/output validation, bounded limits, stale-worker rejection, cancellation-after-admission,
and immutable terminal history.

Not claimed: exactly-once external effects, deterministic live LLM behavior, token/monetary budgets,
flight-recorder APIs, recorded-output replay, real external tools, approvals, frontend, CLI, or SDK.

### Socratic questions and exercises

1. Why is the agent task class `idempotent` when it can call a non-idempotent tool?
2. Why must a tool-call completion and its checkpoint share a transaction?
3. Why does a safe tool retry after a crash but an unsafe tool becomes unknown?
4. Why does a duration expiry during a provider call produce unknown rather than failed?
5. Exercise: crash after the model checkpoint and prove the model request is not repeated.
6. Exercise: remove `toolCallOffset` and explain how a resumed two-call turn can duplicate an effect.

## Part XII — Stage 10: budgets, flight recorder, and replay (2026-12-08)

### Starting state and objective

Stage 9 was committed as `6fabd34` with 267 tests. Stage 10 had to bound provider spend without
floating-point accounting, expose a bounded authenticated execution history, and reconstruct recorded
outputs without issuing new provider/tool calls.

### Sequence

1. Added migration 0012: versioned `model_pricing`, one `run_budgets` row per run, and append-only
   `run_budget_reservations`. Existing runs were backfilled as unlimited.
2. Extended run creation with an optional budget object; limits are integer tokens, integer cost
   micros, and call counts. Cost uses `bigint` integer arithmetic.
3. Changed the model-call journal start result from boolean to a reason-coded result
   (`duplicate`/`stale_attempt`/`budget_exhausted`/`budget_call_limit`/`pricing_unavailable`).
4. Added atomic budget reservation to model-call and agent-tool-call admission under a run-budget row
   lock. LLM/agent executors pass conservative token estimates before provider/tool invocation.
5. Added reconciliation: provider usage when reported, estimate otherwise, cost from the recorded
   pricing version, release on definitive failure, conservative usage on unknown/crash, and
   idempotent duplicate completion.
6. Added agent per-run model/tool call budget enforcement.
7. Added `packages/execution/src/history.ts`: bounded, redacted flight-recorder history over
   run/tasks/attempts/calls/agents/checkpoints/events/budget/reservations and a timeline.
8. Added migration 0013 `execution_replays` and `replay.ts`: exact workflow version, bounded transcript
   and digest, no provider/tool construction, missing/divergent status, immutable records.
9. Added API endpoints for run budget, reservations, history, replay creation/list/detail.
10. Added budget, agent-budget, replay, redaction, immutability, and workspace-isolation tests.
11. Ran the Stage 10 gate: 38 files, 286 tests.

### Decisions

- Monetary values are integer micros in PostgreSQL `bigint`; JS uses `BigInt`, never floating point.
- Pricing is operator-configured and versioned; no current provider prices are encoded.
- Token estimates are byte heuristics, explicitly distinct from provider usage.
- Ambiguous/crashed charges consume the reserved estimate; they are not treated as free.
- Flight-recorder payloads are bounded and key-redacted, with prompts/results marked sensitive.
- Replay is recorded-output reconstruction, not live re-execution. It creates a separate immutable
  record and reports missing/divergent data rather than substituting a new result.

### Verification

| Suite     |  Files |   Tests |
| --------- | -----: | ------: |
| Engine    |      4 |      60 |
| Database  |      5 |      42 |
| LLM       |      3 |      12 |
| Agent     |      1 |       7 |
| Execution |      8 |      79 |
| Worker    |      3 |       6 |
| API       |     14 |      80 |
| **Total** | **38** | **286** |

### Guarantees and non-guarantees

Verified: concurrent calls cannot overspend one run budget; exact provider-usage reconciliation in
integer micros; duplicate reconciliation is idempotent; definitive release/unknown consumption;
crash reservation recovery; agent budget enforcement; bounded/redacted history; replay without
provider/tool invocation; missing/divergence reporting; source/replay immutability; workspace
isolation.

Not claimed: provider invoices/billed totals, tokenizer-accurate estimates, pricing management API,
live/graph replay, semantic secret redaction, tool budgets for built-in non-agent nodes, or
deterministic LLM reproduction.

### Socratic questions and exercises

1. Why is a check-then-reserve budget check unsafe under concurrency?
2. Why must money be integer micros rather than floating point?
3. When does a reservation become `released` versus `unknown`?
4. Why is provider usage not the same as an actual billed amount?
5. Why does replay read records instead of rerunning the workflow?
6. Exercise: remove the budget row lock and demonstrate a concurrent overspend.
7. Exercise: create a recorded response that disagrees with a task output and trace the divergence.

## Part XIII — Audit 04: AI runtime, budgets, and replay (2026-12-08)

### Audit scope and findings

Audit 04 independently reviewed Stages 8–10. Five material findings were reproduced and fixed; no P0
was found.

| ID     | Priority | Finding                                                                                                        | Fix                                                                       |
| ------ | -------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| A04-01 | P1       | Provider HTTP redirects were followed with credentials; non-loopback HTTP/credential/query URLs were accepted. | Safe base-URL policy + `redirect: 'error'`.                               |
| A04-02 | P1       | Gemini parallel tool responses were split into separate user turns.                                            | Group consecutive tool results into one user turn with IDs.               |
| A04-03 | P2       | Malformed/inconsistent usage could undercount or overflow.                                                     | Clamp/normalize usage; total ≥ input+output; store revalidation.          |
| A04-04 | P2       | Standalone tool nodes bypassed the run tool-call budget.                                                       | `node_tool` reservations, source/attempt columns, expiry/orphan recovery. |
| A04-05 | P2       | Replay silently truncated large histories while reporting success.                                             | `missing_recordings: transcript_truncated`.                               |

Additional coverage added for a crash after model admission, stale agent checkpoint writes, and
provider usage exceeding the reservation.

### Verification

| Suite     |  Files |   Tests |
| --------- | -----: | ------: |
| Engine    |      4 |      60 |
| Database  |      5 |      42 |
| LLM       |      3 |      15 |
| Agent     |      1 |       7 |
| Execution |      8 |      85 |
| Worker    |      3 |       7 |
| API       |     14 |      80 |
| **Total** | **38** | **296** |

### Lessons

- Provider credentials are only as safe as the URL/redirect policy around them.
- A “tool-call budget” that omits one execution path is a budget-contract defect, not a documentation
  detail.
- Recovery scans must never lock live attempts. The first orphan-recovery query could stall concurrent
  tool completion; a terminal-only `SKIP LOCKED` update removed the lock-order hazard.
- Replay must fail completeness explicitly when its own transcript bounds are exceeded.
- Provider usage needs the same untrusted-input validation as request/response payloads.
- Known provider-version constraints (Gemini thought signatures) must be stated, not hidden behind a
  generic “Gemini supported” claim.

### Socratic questions

1. Why does a redirect turn a credential-bearing provider request into an exfiltration risk?
2. Why must Gemini parallel function responses share one user turn?
3. Why is a tool-call budget bypass a correctness defect even when the tool is “only” deterministic?
4. Why can provider usage exceed a reservation, and why is a hard spending guarantee still false?
5. Why is replay truncation a missing-recording result rather than a successful replay?

## Part XIV — Stages 11–13: approvals, GitHub, frontend, and dashboard (2026-12-08–09)

### Stage 11

Added `human_approvals`, append-only approval events, `waiting_approval` task state, and
`operator_resolutions`. A worker releases its slot/lease after durably creating an approval request.
Decisions are transactional, idempotent, role/scope constrained, and handle rejection, expiry,
cancellation, and continuation. Operator actions terminate/confirm/attest/safely resume with evidence
preservation and unsafe-resume rejection.

Added a worker-local read-only GitHub PR fetcher (`/pulls/{n}`, `/pulls/{n}/files`) with Link
pagination, rate-limit handling, bounded files/diffs, redirect refusal, and credential-free errors.
A deterministic `fixture-risk` provider and example workflow demonstrate fetch → analysis → human
approval → final assessment without credentials. Repository content is untrusted data.

### Stage 12

Created `apps/web` with React 19.3.1, Vite 8.4.1, Tailwind 4.3.5, React Router 8.5.3, and React Flow
13.0.3. Added cookie/CSRF-safe auth context, typed API client, URL workspace context, and all required
pages: auth, workspace picker, overview, workflows/detail/DAG, run creation/history/detail, approval
inbox, PR-risk demo, API keys, settings, and playground. Component tests and production build passed.

### Stage 13

Added bounded authenticated SSE: initial snapshot, durable event cursors, 500 ms polling, fresh
snapshots, 15 s heartbeats, Last-Event-ID reconnect, authorization revalidation, 100/20 connection
limits, slow-client cutoff, and cleanup. Added live DAG/task states, budget visualization,
flight-recorder timeline, replay inspection, owner resolution UI, and failure playground. Playwright
flows cover real backend registration/workflow/run/replay/approval/PR-risk/API-key behavior; screenshots
are committed.

### Verification

45 Vitest files / 321 tests plus 4 Playwright browser flows. Stage 11 DB/engine/worker/API tests,
Stage 12 web component tests, Stage 13 SSE API and browser tests all passed. Screenshots:
`docs/screenshots/01-execution-overview.png` through `06-approval-inbox.png`.

### Lessons

- Approval waits must release execution resources explicitly, not just mark a row pending.
- Human decisions and operator attestations are separate evidence classes.
- Read-only external integration still needs URL/redirect/pagination/size and prompt-injection bounds.
- SSE should be a bounded view over durable events, not an in-memory bus.
- Browser tests catch integration bugs that component tests and API tests miss.

## Part XV — Audit 05: approvals, integrations, SSE, frontend, and concurrency (2026-12-09)

Audit 05 reviewed the Stage 11–13 boundaries independently. It reproduced six material defects that
the stage tests did not cover.

### Approval and resolution idempotency

A duplicate approval decision key with the opposite decision returned the old terminal approval. The
store now compares the stored terminal event with the requested decision and returns a conflict
(HTTP 409), while true retries still return the stored decision. Operator-resolution duplicate keys
were checked before the run lock; concurrent retries could race the unique index, and a reused key
with another action silently returned the old action. The run lock is now taken first and the
action/task/outcome are compared. Real-PostgreSQL concurrent and conflicting regressions were added.

### Operator recovery

`resume_safe` exposed a deeper defect: it set an exhausted unknown task back to `ready`, but
`claimTask` correctly refused because `attempt_count == max_attempts`. Even when it did run, only
direct dependents were re-armed; deeper cancelled descendants stayed cancelled and the run returned
to `needs_attention` with `RUN_STATE_INCONSISTENT`. Migration `0016` adds
`operator_attempt_allowance`; claim, retry, and lease recovery honor it. Attestation and safe resume
also re-arm the eligible cancelled descendant subgraph to `pending` before dependency scheduling.
Attempt history is never reset. A pure retry and a three-node chain now complete.

### Concurrent worker deadlock

The worker stress test intermittently left tasks `running` forever. Instrumented PostgreSQL errors
showed `40P01 deadlock detected`: transaction A held the per-run event advisory lock and waited for
a row lock/FK check; transaction B held the row and waited for the advisory lock. Event appends had
acquired the advisory lock late. Every event-producing transaction now acquires the per-run advisory
lock before authorization, row, budget, or reservation locks. Orphaned reservation reconciliation
selects without row locks, locks affected runs in sorted order, then updates. The concurrent worker
test passed ten consecutive runs and the full execution suite.

### SSE and browser state

The revocation test originally sent an empty JSON logout, which Fastify rejected with 400, so the
session was never revoked. After fixing the request, SSE gained an independent five-second guarded
recheck, distinct `authentication_revoked`/`authorization_revoked`/`stream_unavailable` codes,
bigint cursor bounds, and guaranteed cleanup. The client logs out only for authentication loss and
refreshes memberships for workspace loss. Frontend snapshots, replay/approval selections, workflow
versions, one-time secrets, and playground links are now scoped to the active workspace/run; query
refresh retains data while dependency changes clear it.

### GitHub and database reliability

GitHub responses are stream-bounded, pagination links reject credentials, and only exact dot
segments are rejected (`.github` remains valid). The database client attaches the pool error handler
to each connected client so an outage cannot surface an uncaught client error. Container-backed test
files are serialized within packages to remove Testcontainers timing flakiness.

### Verification

`corepack pnpm verify` passed with **47 files / 331 Vitest tests**; all four Playwright flows passed
against the real PostgreSQL/API/worker/web stack. The local database applied migration `0016`.
Existing screenshots were retained because the audit made no visual redesign.

### Lessons

- Idempotency requires both a key and a canonical request identity; a key alone is not enough.
- Recovery must grant an executable attempt and re-arm the whole eligible descendant subgraph.
- Advisory locks are only safe if every participant takes them before row locks.
- An authorization failure has different user meaning depending on whether authentication or
  workspace membership was lost.
- Time-sensitive tests must fail for the right reason; a malformed logout request hid the real path.

## Part XVI — Stage 14: TypeScript SDK, CLI, examples, and self-hosting (2026-12-09)

Stage 14 turned the existing HTTP API into a developer distribution without changing execution
semantics.

### SDK and CLI

`packages/sdk` was added as a zero-runtime-dependency ESM client. Contracts were derived from the
actual controllers, Zod schemas, execution types, and web client rather than an OpenAPI document
(none exists). The transport rejects remote HTTP, URL credentials, query/fragment base URLs, and
redirects; response bodies are bounded; timeouts and AbortSignal are supported; API request IDs are
preserved. Mutations are never retried automatically. SSE is implemented with fetch streaming,
decimal cursors, snapshots, event dedupe, bounded reconnects, and non-reconnecting auth revocation.

`packages/cli` is a thin SDK layer with human/JSON output, stable exit codes, environment/key-file
credentials, no API-key argv, explicit confirmation for operator resolution, and Ctrl+C handling.

### Examples

Seven deterministic example definitions/scripts were added: basic transforms, mock LLM, checkpointed
agent, human approval, budget exhaustion, GitHub fixture risk with approval, and recorded-output
replay. All definitions are validated by the real engine; the packaged quickstart executes the
runtime paths.

### Self-hosting

Multi-stage Node images use `pnpm deploy --prod --legacy` and run as non-root. The web image uses
unprivileged nginx with a same-origin `/api` proxy, buffering/cache disabled, and long SSE timeouts.
Compose keeps PostgreSQL/API/worker internal, publishes only the web port on loopback, persists the
database volume, runs explicit migrations, applies health checks/restart policies/resource limits,
and passes provider/GitHub credentials only to the worker. `COOKIE_SECURE` and `TRUST_PROXY` were
added for loopback HTTP and trusted reverse-proxy operation.

### Verification

The SDK and CLI suites passed, and a real API integration test exercised publish/stream/history/
budget/replay/approval through the SDK and CLI. The packaged verifier built isolated images, applied
`0001`–`0016`, registered/created a workspace/API key through nginx, ran the complete credential-free
quickstart, verified proxy SSE, retry/budget/GitHub fixture/approval/replay, worker-only credentials,
non-published internal ports, restart persistence, and repeated no-op migration. The measured run
was 266.1 seconds including packaged Playwright (252.4 seconds without it), with base images
already present. The final Vitest gate passed 53 files / 356 tests; the packaged verifier passed 26
checks and four Playwright flows.

### Lessons

- Deriving SDK contracts from source is workable but must be reviewed when controllers change; an
  OpenAPI artifact remains future work.
- Secure defaults (HTTPS/redirect refusal) belong in the client, not only in documentation.
- Local HTTP self-hosting needs an explicit cookie override; it must be paired with clear TLS rules.
- Container verification must exercise the packaged proxy and worker, not only dev processes.
- Explicit migrations and volume-preserving shutdown are essential to a trustworthy distribution.

## Cross-cutting lessons

1. **Compatibility is evidence, not intuition.** Nest 12 ESM, Fastify's exact pin, Config 12's async
   `forRoot()`, and Vitest's metadata gap were checked before and during implementation.
2. **A small runtime surface still needs real tests.** The API has two endpoints, but request IDs,
   config rejection, error sanitization, and shutdown are separate behaviors worth testing.
3. **Safe defaults are product behavior.** Loopback binding, ignored client IDs, and generic 5xx
   responses are deliberate, not incidental.
4. **Honesty is part of the architecture.** The original Stage 1 readiness returned an empty checks
   array rather than inventing a database check; Audit 01 later added a real bounded probe.
   Documentation distinguishes planned from verified.
5. **Review finds different bugs than tests.** The 5xx `HttpException` leak was not caught by the
   original 500 test because that test threw a plain `Error`. The review added the missing class of
   input.
6. **Two compilers are acceptable when each has a clear job.** `tsc` builds; SWC transforms tests.
   The split is documented rather than hidden.
7. **Working-tree state is not history.** At the initial backfill, Stage 1 was uncommitted; it was
   later committed as `5f26ee0`. Future readers must inspect Git rather than trust a snapshot.

## Socratic questions and exercises

### Stage 0

1. Why did Stage 0 avoid creating empty `apps/`, `packages/`, and `examples/` directories? What
   could go wrong if empty workspace packages existed?
2. Why does the repository call `corepack pnpm` instead of relying on a global `pnpm` binary? What
   failure mode does that prevent?
3. The strict TypeScript base enables `noUncheckedIndexedAccess` and
   `noPropertyAccessFromIndexSignature`. How did those flags affect the Stage 1 filter?
4. Why was Node 24.23.0 pinned while nvm's `default` alias was restored to 24.4.1? What is the
   difference between a project pin and a host default?
5. What does `skipLibCheck` actually skip, and why is it not equivalent to weakening project source
   checking?

### Stage 1

6. Trace a request from `node dist/main.js` to a JSON health response. Which component assigns the
   request ID, and where is it written to the response?
7. Why does `requestIdHeader: false` matter for security and log integrity? What could a malicious
   client do if the header were trusted?
8. Why did the original 500 test fail to catch the 5xx `HttpException` leak? What test input
   exposed it?
9. Why is it important that the filter logs 5xx errors **before** checking `reply.sent`? What class
   of failure becomes invisible otherwise?
10. Why does readiness return `checks: []` instead of a fake database check? What would a fake check
    communicate to an operator?
11. Why is `abortOnError: false` useful for a reusable application factory? What changes in the
    startup failure path?
12. Why do tests use `app.listen(0, '127.0.0.1')` instead of port 4000? What failure modes does that
    avoid in CI and on developer machines?
13. Why can't Vitest's default esbuild transform run these Nest tests? What would the error look
    like if metadata were missing?
14. Why does the project use `tsc` for production builds but SWC for tests? What would be the
    trade-off of using SWC for both?
15. Why is exit code 143 after `SIGTERM` not evidence of a crash? What does Nest do with the signal?
16. What is the difference between liveness and readiness, and which one should trigger a container
    restart? Why?

### Exercises

- Add a temporary test-only controller that throws a `BadRequestException` with a string message and
  verify the error envelope outside development. Then throw a 5xx `HttpException` with a secret and
  verify it is sanitized.
- Start the compiled server with `LOG_LEVEL=error` and compare the logs with `LOG_LEVEL=info`. Which
  logger emits each line?
- Break `HOST` with whitespace and observe the startup error. Confirm the invalid value is absent
  from the output.
- Change `PORT` to `0` temporarily and explain why the schema rejects it, even though the test
  helper uses port `0` directly with Fastify. Are these the same setting?
- Write a failing test that supplies `x-request-id` and expects it to be echoed. Explain why the
  correct behavior is the opposite.
- Without adding a database, sketch how `/ready` would return 503 when a required dependency is
  down. Which layer should own the timeout and the check result?

## Interview questions and answers

**Q: Why NestJS plus Fastify instead of Express or standalone Fastify?**
A: Nest provides modules, dependency injection, controllers, lifecycle hooks, exception filters, and
a testable application abstraction that later stages need. Fastify provides a small HTTP runtime and
Pino request logging. Express adds middleware overhead without a requirement; standalone Fastify
would force Resumable to build its own module/DI/testing conventions.

**Q: Why is the API ESM-only?**
A: NestJS 12 packages are ESM, and the root workspace is ESM. Native ESM with NodeNext matches Node's
runtime resolution. The cost is explicit `.js` extensions on relative imports.

**Q: Why does the test runner need SWC?**
A: Vitest's default esbuild transform does not emit `design:paramtypes`. Nest constructor injection
needs that metadata. `unplugin-swc` reads the API `tsconfig.json` and emits legacy decorators plus
metadata, so tests exercise real DI.

**Q: Why not use `tsx` for development?**
A: `tsx` uses esbuild and has the same decorator-metadata gap. The Nest CLI `tsc` builder preserves
metadata for development and production.

**Q: How does configuration validation work?**
A: `ConfigModule.forRoot()` is global, caches reads, and receives a Zod Standard Schema. Zod applies
defaults and coercion to `NODE_ENV`, `HOST`, `PORT`, and `LOG_LEVEL`. Invalid input rejects startup
before the listener begins; the error names the field but not the value.

**Q: What happens on a 500 in production?**
A: The global filter preserves the status, forces the standard title and
`"An unexpected error occurred."`, logs the exception with status/method/pathname, and sends one
response. Stack traces, internal messages, and query strings are not returned.

**Q: How are request IDs handled?**
A: Fastify's `genReqId` calls `randomUUID()` for every request. `requestIdHeader: false` ignores
client input. An `onRequest` hook writes the ID to `x-request-id`; the filter includes it in error
bodies; Pino includes it as `reqId`.

**Q: Why is readiness empty?**
A: No external dependency exists. Claiming database or worker readiness would be false. The contract
reserves `checks` for real dependencies; future required dependencies must return 503 when down.

**Q: What does graceful shutdown currently guarantee?**
A: Nest closes the HTTP server and runs `OnApplicationShutdown` hooks. It does not drain long
requests or recover distributed workflow tasks because those do not exist. The direct process exits
143 because Nest re-raises the termination signal after closing.

**Q: What did the independent review change?**
A: It fixed a high-severity 5xx `HttpException` sanitization gap, stripped query strings from error
bodies/logs, logged post-send 5xx failures, used standard HTTP status titles, loaded
`reflect-metadata` in the reusable bootstrap, and guarded test teardown. The suite grew to 17 tests.

### Stage 2 — database

**Q: Why Kysely instead of an ORM?**
A: Kysely gives typed SQL without a generated model layer, hidden query behavior, or a second schema
language. Resumable needs to understand and test its queries, transactions, and migrations directly.
Prisma, Drizzle, and TypeORM add abstractions that are not justified by the current domain size.

**Q: Why does the API start when PostgreSQL is down?**
A: Configuration validation requires a syntactically valid `DATABASE_URL`, but the `pg` pool is
lazy. Startup and liveness do not depend on database reachability. Readiness performs a bounded
query and returns 503 until PostgreSQL recovers. This separates process health from dependency
health.

**Q: Why did `db.destroy()` fail to close the pool?**
A: Kysely initializes its driver lazily. Before the first query, there is no pool reference inside
the driver, so `destroy()` does nothing. The factory owns the externally supplied pool and therefore
calls `pool.end()` as the authoritative cleanup.

**Q: Why not run migrations at API startup?**
A: It couples process start to DDL, complicates multi-replica deployments, and can apply a schema
change without an operational decision. Migrations are explicit commands. Kysely's advisory lock
protects concurrent migrators when operators do run them.

**Q: What does Testcontainers prove that a mock cannot?**
A: Real PostgreSQL type behavior, transaction rollback, DDL, migration state, pool exhaustion and
cleanup, connection failures, and actual SQL compatibility. A mock would only prove that the code
called the mock.

**Q: Why is readiness 503 not sent through the global exception filter?**
A: A failed readiness probe is an expected health result, not an unhandled HTTP exception. The
controller returns a safe `not_ready` body with a database check and sets 503 directly. Driver
errors and connection strings never enter the response.

**Q: What remains before PostgreSQL can be called a production task queue?**
A: Measured contention and throughput, lease/fencing semantics, retry and idempotency rules, crash
recovery tests, index/partition design, pool sizing against `max_connections`, backups, and
operational monitoring. None are claimed yet.

**Q: Why are four audit findings still present?**
A: They are moderate transitive advisories in dev-only Testcontainers archive dependencies. The
production dependency audit is clean. No unsafe major-version override was introduced; the risk is
documented and should be revisited when Testcontainers updates its dependencies.

## Chronology

| Date       | Stage | Event                                                                                        | Status      |
| ---------- | ----- | -------------------------------------------------------------------------------------------- | ----------- |
| 2026-12-06 | 0     | Empty repository inspected; environment and port constraints recorded.                       | Verified    |
| 2026-12-06 | 0     | Node 24.23.0 and pnpm 10.34.9 pinned; TypeScript 6.0.3 selected; decorator fixture passed.   | Verified    |
| 2026-12-06 | 0     | Workspace, strict TypeScript, ESLint, Prettier, docs, ADR 0001, book, and license created.   | Implemented |
| 2026-12-06 | 0     | Format, lint, no-op typecheck, frozen install, and book validation passed.                   | Verified    |
| 2026-12-06 | 0     | Owner accepted Stage 0; initial commit `b498c1a` created.                                    | Verified    |
| 2026-12-06 | 1     | Nest 12/Fastify/Config/Zod/Vitest/SWC compatibility verified.                                | Verified    |
| 2026-12-06 | 1     | API scaffold, health module, config, request IDs, logging, filter, and shutdown implemented. | Implemented |
| 2026-12-06 | 1     | Typecheck, build, format, lint, 16 tests, and dev/prod smoke checks passed.                  | Verified    |
| 2026-12-06 | 1     | ADR 0002 and Stage 1 checkpoint documented.                                                  | Implemented |
| 2026-12-07 | 1     | Independent internal review completed; sanitization and logging fixes applied.               | Verified    |
| 2026-12-07 | 1     | 5 files / 17 tests passing after fixes; documentation backfill re-ran the suite.             | Verified    |
| 2026-12-07 | 1     | Stage 1 committed as `5f26ee0`; Stage 2 work in the tree remains uncommitted.                | Verified    |
| 2026-12-07 | 2     | PostgreSQL 18.7 Compose, Kysely/pg package, typed schema, migrations, and CLI implemented.   | Implemented |
| 2026-12-07 | 2     | Database-aware readiness, pool lifecycle, liveness independence, and safe 503 implemented.   | Implemented |
| 2026-12-07 | 2     | Testcontainers suites passed: 3 database files/21 tests, 8 API files/29 tests.               | Verified    |
| 2026-12-07 | 2     | Compose migration, readiness 200/503/200 recovery, and SIGTERM shutdown verified.            | Verified    |
| 2026-12-07 | 2     | CI workflow defined; remote execution not run. Stage 2 left uncommitted for review.          | Current     |

| 2026-12-07 | 2 | Independent Stage 2 review found no high-severity defect; medium/low findings fixed. | Verified |
| 2026-12-07 | 2 | Migration scripts now load root .env; readiness query abort/cancel implemented. | Verified |

| 2026-12-07 | 2 | Audit 01 reproduced 252 ms timeout with residual socket/background acquire failure. | Verified |
| 2026-12-07 | 2 | Replaced shared-pool readiness with admitted one-shot pg.Client probe and hard cleanup. | Implemented |
| 2026-12-07 | 2 | Added safe logging, production-default errors, framework error normalization, and sentinel tests. | Verified |
| 2026-12-07 | 2 | Added run-scoped test context, project-scoped Compose volume, SHA/digest pins, concurrent migration test. | Verified |
| 2026-12-07 | 2 | Final remediation suite: 3 database files/21 tests, 8 API files/29 tests, 50 total. | Verified |

| 2026-12-07 | 3 | Auth migration, Argon2id, opaque sessions, cookies/CSRF, and API keys implemented. | Implemented |
| 2026-12-07 | 3 | Workspace roles, membership transactions, last-owner trigger, and guards implemented. | Implemented |
| 2026-12-07 | 3 | Auth/workspace/security/schema tests passed: 24 database, 52 API, 76 total. | Verified |
| 2026-12-07 | 3 | Independent review found high typecheck + medium login-limit issues; fixed with regressions. | Verified |
| 2026-12-07 | 3 | Stage 3 committed locally; no push; Stage 4 remains uncommitted. | Verified |

| 2026-12-07 | 4 | Added framework-independent workflow schema, graph algorithms, and reference validation. | Implemented |
| 2026-12-07 | 4 | Added workspace workflows/immutable versions, row-locked numbering, and immutability trigger. | Implemented |
| 2026-12-07 | 4 | Added workflow metadata/version/validate endpoints with workspace and scope guards. | Implemented |
| 2026-12-07 | 4 | Engine/database/API suites passed: 41 + 26 + 63 = 130 tests; full verify passed. | Verified |
| 2026-12-07 | 4 | Stage 4 left uncommitted for independent Codex review; no execution engine added. | Current |

| 2026-12-08 | 5 | Added execution state machines, built-in executors, and runtime validation. | Verified |
| 2026-12-08 | 5 | Added migration 0007 and transactional run/task/attempt/event scheduling store. | Implemented |
| 2026-12-08 | 5 | Added run APIs with idempotency, pagination, cancellation, scopes, and tenancy checks. | Implemented |
| 2026-12-08 | 5 | Stage 5 gate passed: 56 engine, 35 database, 12 execution, 78 API = 181 tests. | Verified |
| 2026-12-08 | 5 | Stage 5 committed locally; Stage 6 workers next. | Verified |

| 2026-12-08 | 6 | Added WorkerRuntime concurrency slots, polling backoff/jitter, lease heartbeat, shutdown. | Implemented |
| 2026-12-08 | 6 | Added separate apps/worker executable with config, safe logs, and signal lifecycle. | Implemented |
| 2026-12-08 | 6 | Two-process worker experiment: six tasks, six attempts, one per task. | Verified |
| 2026-12-08 | 6 | Stage 6 gate passed: 56 engine, 35 database, 17 execution, 1 worker, 78 API = 187 tests. | Verified |
| 2026-12-08 | 6 | Stage 6 committed locally; Stage 7 leases/recovery/retries next. | Verified |

| 2026-12-08 | 7 | Added persisted retries/backoff/exhaustion and fence/lease-aware completion. | Implemented |
| 2026-12-08 | 7 | Added lease-expiry recovery, run reconciliation, and periodic worker recovery. | Implemented |
| 2026-12-08 | 7 | Added unknown-outcome needs_attention and executor effect/idempotency context. | Implemented |
| 2026-12-08 | 7 | Real SIGKILL crash test recovered lease and preserved completed upstream output. | Verified |
| 2026-12-08 | 7 | Stage 7 gate passed: 56 engine, 35 database, 34 execution, 2 worker, 78 API = 205 tests. | Verified |
| 2026-12-08 | 7/A03 | Audit 03 recovery completed: fenced admission, cancellation evidence, normalized input budget, JSONB output boundary; 223 tests passed. | Verified |
| 2026-12-08 | 8 | Stage 8 provider-agnostic LLM execution passed: 34 files, 244 tests. | Verified |
| 2026-12-08 | 9 | Stage 9 durable agent runtime passed: 36 files, 267 tests. | Verified |
| 2026-12-08 | 10 | Stage 10 budgets/flight recorder/replay passed: 38 files, 286 tests. | Verified |
| 2026-12-08 | A04 | Audit 04 remediation passed: 38 files, 296 tests; five material findings fixed. | Verified |
| 2026-12-08 | 11 | Approval/operator-resolution/GitHub backend passed targeted PostgreSQL and worker tests. | Verified |
| 2026-12-08 | 12 | React workspace built; 5 component tests passed. | Verified |
| 2026-12-09 | 13 | SSE/dashboard/browser gate passed: 321 Vitest tests + 4 Playwright flows. | Verified |
| 2026-12-09 | A05 | Audit 05 fixed approval/resolution idempotency, operator recovery, event deadlocks, SSE revocation, GitHub bounds, and frontend stale state. | Verified |
| 2026-12-09 | A05 | Final gate: 47 files / 331 Vitest tests + 4 Playwright flows; migration 0016 applied. | Verified |
| 2026-12-09 | 14 | SDK/CLI/examples/self-hosted distribution implemented; packaged quickstart and restart persistence verified. | Verified |

## Documentation links

- [`CONTEXT.md`](../../CONTEXT.md)
- [`PROJECT_STATUS.md`](../../PROJECT_STATUS.md)
- [`README.md`](../../README.md)
- [`ROADMAP.md`](../../ROADMAP.md)
- [`PRODUCT_VISION.md`](../../PRODUCT_VISION.md)
- [ADR 0001: Initial Architecture](../adr/0001-initial-architecture.md)
- [ADR 0002: HTTP API Runtime Foundation](../adr/0002-api-runtime-foundation.md)
- [Stage 0 checkpoint](../stages/STAGE_00_FOUNDATION.md)
- [Stage 1 checkpoint](../stages/STAGE_01_NESTJS_BACKEND.md)
- [Stage 2 checkpoint](../stages/STAGE_02_POSTGRESQL_KYSELY.md)
- [Stage 3 checkpoint](../stages/STAGE_03_AUTH_WORKSPACES.md)
- [Stage 4 checkpoint](../stages/STAGE_04_WORKFLOW_DEFINITIONS.md)
- [Stage 5 checkpoint](../stages/STAGE_05_DURABLE_EXECUTION.md)
- [Stage 6 checkpoint](../stages/STAGE_06_DISTRIBUTED_WORKERS.md)
- [Stage 7 checkpoint](../stages/STAGE_07_LEASES_RECOVERY.md)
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
- [Audit 05 checkpoint](../stages/AUDIT_05_APPROVALS_GITHUB_FRONTEND.md)
- [ADR 0019: TypeScript SDK, CLI, and Self-Hosted Distribution](../adr/0019-cli-sdk-self-hosting.md)
- [Stage 14 checkpoint](../stages/STAGE_14_DISTRIBUTION.md)
- [Distribution architecture](DISTRIBUTION_ARCHITECTURE.md)
- [Audit 04 checkpoint](../stages/AUDIT_04_AI_RUNTIME.md)
- [Release-audit backlog](RELEASE_AUDIT_BACKLOG.md)
- [Release-audit backlog](RELEASE_AUDIT_BACKLOG.md)
- [ADR 0003: PostgreSQL and Kysely Database Foundation](../adr/0003-postgresql-kysely.md)
- [ADR 0004: Audit 01 Remediation](../adr/0004-audit-01-remediation.md)
- [ADR 0005: Authentication and Workspaces](../adr/0005-authentication-workspaces.md)
- [ADR 0006: Workflow Definitions and DAG Validation](../adr/0006-workflow-definitions-dag-validation.md)
- [Database reference](DATABASE_REFERENCE.md)
- [API reference](API_REFERENCE.md)
- [Request lifecycles](REQUEST_LIFECYCLES.md)
- [Codebase map](CODEBASE_MAP.md)
- [Testing reference](TESTING_REFERENCE.md)
- [Research log](RESEARCH_LOG.md)
- [Engineering book](../book/RESUMABLE_BOOK.json)

## Audit 01 independent acceptance

1. Re-ran the original readiness failure modes against the compiled database package using a
   separate loopback PostgreSQL-protocol fixture. On a 100 ms budget, silent TCP startup, stalled
   TLS negotiation, and a post-handshake stall all ended with zero open probe sockets within
   107–110 ms. With the only application-pool connection held, 12 overlapping probes yielded one
   connection, 11 immediate admission rejections, and zero pool waiters. A later probe succeeded.
   Closing the probe and pool during a stalled query took 12 ms and the process survived.
2. Inspected the installed driver and types. Both pg 8.23.1 and pg-pool 3.14.0 destroy the
   connection stream for their own deadlines. TLS can replace that stream, so disposal resolves
   the current stream at the time of use. The version-sensitive upgrade checks are recorded in
   the [database reference](DATABASE_REFERENCE.md#readiness).
3. Found that Nest closes Fastify before invoking the old readiness cleanup hook. Moved probe
   cancellation to `BeforeApplicationShutdown` and kept application pool cleanup after HTTP
   drain. A real HTTP regression holds a silent database socket open during `app.close()`. A
   separate compiled-process check with a 10-second readiness budget returned HTTP 503,
   released the probe socket, closed the pool, and exited on SIGTERM in 25 ms.
4. Replayed the original error behavior against the earlier build, then checked the remediated
   build with omitted `NODE_ENV` and sentinel values in exceptions. The generic 500 and correlated
   Fastify 400 passed, but a prefixed arbitrary code could still reach logs. Restricted diagnostic
   codes to known constants and configuration summaries to known field names, sanitized Pino
   error metadata, and suppressed arbitrary startup exception strings. Built startup and
   migration failures exited 1 without exposing fixture values.
5. Replaced the environment-configurable test marker with Vitest project `provide` and worker
   `inject`. Two same-checkout lifecycle runs overlapped with the same obsolete environment
   variable, each passed 3 tests, and neither created a marker. Verified distinct derived Compose
   volumes, the preserved default volume, CI release SHAs, and matching test and Compose image
   digests. In disposable PostgreSQL, observed two real advisory-lock waiters, then one applied
   migration and one no-op after releasing the lock.
6. Ran `corepack pnpm install --frozen-lockfile --offline`, `docker compose -f compose.yaml config --quiet`,
   and `corepack pnpm verify` with Node 24.23.0 and pnpm 10.34.9. The verification gate passed 21
   database tests and 30 API tests in 11 files, with zero failures or skips. Remote CI remains
   unverified. Stage 3 was left untouched.

## Audit 02 — independent authentication and workflow review

The audit started from Stage 3 commit `39def11` and the uncommitted Stage 4 implementation.
Authentication, database and tenancy, and graph validation were reviewed in parallel with
exclusive source ownership. The orchestrator reviewed the HTTP workflow and migration integration,
reconciled the changes, and ran the full gate.

| Priority | Finding and evidence                                                                                                                                                                                                 | Decision                                                                                                                                                                                                                    |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1       | The last-owner trigger relied on nested trigger depth and tested only ordinary owner changes. A parent lock without a parent row write cannot refresh a fixed transaction snapshot.                                  | Migration 0005 adds deferred owner checks for initial creation, removals, demotions, and identity moves. A parent row update serializes owner-loss checks. A missing parent identifies a genuine workspace cascade.         |
| P1       | Workflow writes trusted request-time credentials and membership across later database work. Auth last-use writes did not qualify on credential state. A key whose creator rejoined could become active again.        | Recheck state inside write transactions. Acquire workspace, membership, then credential locks before the workflow lock. Make the authentication update conditional and permanently revoke keys when issuer membership ends. |
| P1       | Framework-independent validation accepted definitions whose normalized JSON exceeded the compact ceiling, so the returned form could fail the same validator. The focused regression failed before the fix.          | Check both forms at 65,536 bytes, reject non-finite numbers and PostgreSQL-incompatible Unicode, and use the parsed-object validator at the HTTP boundary.                                                                  |
| P2       | Serializing PostgreSQL JSONB can exceed the storage backstop when numeric exponents expand. PostgreSQL confirmed that the compact fixture with small exponent-form values expands beyond 131,072 bytes.              | Preview and publication share a PostgreSQL text-budget check over the normalized definition. PostgreSQL's check remains the storage authority. The engine keeps its independent compact limit.                              |
| P2       | Version immutability relied on nested trigger depth and did not cover TRUNCATE.                                                                                                                                      | Migration 0006 allows deletion when the workflow parent is gone and rejects direct version UPDATE, DELETE, and TRUNCATE. Ordinary parent cascades still work.                                                               |
| P2       | Rate limiter pressure caused repeated whole-map scans and eviction of active counters. Per-IP limits did not bound admitted Argon2 work across IPs. Bearer logout cleared cookies unrelated to the bearer principal. | Expire monotonic buckets in insertion order, refuse new keys while 20,000 live buckets exist, cap native Argon2 work at four, precompute the dummy hash at startup, and clear cookies only for session logout.              |
| P2       | Validation paths could include arbitrary record keys. Invalid PostgreSQL text in names or display fields could fail late.                                                                                            | Report paths up to the containing schema field and validate representability at the HTTP boundary.                                                                                                                          |

The successful ownership tests use real PostgreSQL at read committed and repeatable read. They
also cover initial owner creation, atomic handoff, user/workspace cascades, and key removal/rejoin
lifecycle. The PostgreSQL migration tests show that rolling back 0004 refuses incompatible JSONB
rows while preserving both the row and migration record. The rollback succeeds once the
incompatible fixture is gone. Migration 0005 rejects pre-existing ownerless workspaces and revokes
keys whose issuer membership is already absent. Its down migration cannot reconstruct which
revocations were administrative, so those credentials remain revoked.

An independent scan-based reference checked the lexicographically smallest available node at every
step and a traversal-based reference checked ancestor membership for 150 generated DAGs. The
100-node chain exercises BigInt bit positions above 64. The HTTP suite checks canonical hashes
after JSONB round trips and workspace identifier scoping on reads and writes. Authentication
coverage includes scoped keys, secure cookies, session-bound CSRF, credential precedence,
process-local capacity, and safe errors. Login performs a same-cost dummy Argon2 verification for
unknown users. Duplicate registration still signals existence through HTTP 409. Rate limits use
the immediate peer address and remain local to a single process.

### Acceptance boundaries and learning exercises

- Use exact immutable version IDs for future runs, with deletion protected by run foreign keys
  when those tables exist. Store state transitions and claims transactionally. Give leases fencing
  tokens, and define an idempotency boundary for external side effects. Stage 4 creates none of these.
- Structural validation proves references exist and point to ancestors with declared outputs.
  Runtime values, output schemas, retry safety, and provider behavior belong to execution.
- Compare a parent row lock with a parent row write under repeatable read. Explain why both
  competing owner removals cannot commit after migration 0005.
- Compare the compact JSON of a small exponent-form number with PostgreSQL's JSONB text output.
  Identify which budget applies in the engine, in the API, and inside PostgreSQL.
- Explain why locking workflow versions alone protects numbering but leaves credential state
  outside the write transaction. Trace the workspace-first lock order for publication and revocation.

See [Stage 4 verification](../stages/STAGE_04_WORKFLOW_DEFINITIONS.md#audit-02-independent-acceptance)
for commands and final counts.

## Audit 03 — execution and durability

The review started from Stage 5 `fc077a5`, Stage 6 `ec4b2c4`, and the uncommitted Stage 7
implementation reporting 205 tests. Independent reviewers inspected execution transactions,
worker behavior, and database invariants in parallel. The orchestrator audited the run API,
payload handling, and the integration of those changes.

The independent engine fixture loaded `packages/engine/src/execution.ts` from `ec4b2c4` and
observed acceptance of 68,015 normalized bytes with a 65,536-byte limit, and acceptance of an
output containing a NUL character. Either defect could surface later at the database boundary.
The normalized payload now gets its own budget check. Inputs and outputs reject nonportable
Unicode, excessive depth, accessors, non-JSON objects, and excessive expansion in PostgreSQL's
decimal JSON representation. Reused ordinary JSON values are allowed. Upstream output lookup uses
own properties. Runtime input is validated before canonical hashing, and unknown input field
names are removed from diagnostics. Collection responses omit heavy run input/output/error;
authorized detail responses retain those fields.

### Learning exercises

1. Draw the timeline from claim commit to execution admission to result commit. For each crash
   point identify the durable facts available to a replacement worker.
2. Explain why an unexpired attempt observed before a blocking row lock can expire before the
   authoritative update. Identify the PostgreSQL timestamp check that decides ownership.
3. Why does a successful heartbeat bound admission locally even when database connectivity is
   lost later? Compare wall time, monotonic elapsed time, and the authority in PostgreSQL.
4. Compare safe idempotent retry with an unknown non-idempotent outcome. Which external
   provider guarantees would change the decision?

### Recovery implementation after the interrupted audit

Codex exhausted its allowance before finishing Audit 03. `git status` showed partial changes beyond
the known Stage 7 working tree: an untracked migration `0009_harden_execution_invariants`, engine
validation changes, runtime admission/effect-safety code, API response trimming, and additional
tests. None were staged or committed. The changes were inspected and preserved; no reset or discard
was used.

The four reported defects were independently reproduced:

1. **Admission gap.** The pre-audit runtime invoked the executor after the claim commit but without a
   durable record that execution was authorized. A crash between claim and completion could leave no
   evidence that an external effect might have started.
2. **Cancellation evidence gap.** Cancellation could mark a run `cancel_requested` without recording
   that an admitted non-idempotent/unknown effect was already in flight. Later recovery could only
   infer uncertainty from attempt rows, and a race could make cancellation look clean.
3. **Normalized input bypass.** The 65,536-byte check ran on the submitted object. A workflow default
   plus a provided value could normalize to 68,015 bytes and still be stored.
4. **JSONB output boundary.** `JSON.stringify` accepts NUL and lone surrogates; PostgreSQL JSONB
   rejects them (`22P05`/`22P02`). Validation could accept a value that would fail during completion.

The completed fixes are recorded in ADR 0010:

- `recordEffectSafety` persists `effect_started_at`, task effect safety, and an `effect_admitted`
  event in a fenced transaction before the executor is called.
- Admission and cancellation serialize on the run row. Cancellation before admission prevents the
  start; admission before cancellation is preserved. Cancellation records
  `unsafe_effect_in_flight`; failure/crash/lease expiry for admitted unsafe effects becomes
  `unknown_outcome`/`needs_attention`.
- Validation checks the normalized input budget and rejects non-JSONB values. Accepted outputs are
  cloned before persistence.
- Migration 0009 adds the admission column, conservative legacy backfill, attempt-count limit,
  event-to-attempt/task FK, claim-ordered ready index, and full state/identity/terminal/admission
  triggers.
- Worker IDs must be valid PostgreSQL text; collection run responses omit heavy input/output/error;
  shutdown hard-exit has grace above the cooperative deadline.

Verification after recovery:

| Command                                            | Result                                               |
| -------------------------------------------------- | ---------------------------------------------------- |
| `corepack pnpm --filter @resumable/engine test`    | 4 files, 58 tests passed                             |
| `corepack pnpm --filter @resumable/database test`  | 5 files, 39 tests passed                             |
| `corepack pnpm --filter @resumable/execution test` | 4 files, 43 tests passed                             |
| `corepack pnpm --filter @resumable/worker test`    | 3 files, 5 tests passed                              |
| `corepack pnpm --filter @resumable/api test`       | 14 files, 78 tests passed                            |
| `corepack pnpm verify`                             | Formatting, lint, build, typecheck, 223 tests passed |
| `corepack pnpm audit --prod`                       | No known vulnerabilities                             |
| Full audit                                         | 4 moderate dev-only Testcontainers advisories        |
| `docker compose config --quiet`                    | Valid                                                |

The real worker crash test still kills a process with SIGKILL, recovers the expired lease, retries,
and preserves completed output. The database outage test now stops PostgreSQL under a live worker,
observes error events, stops the worker, restarts PostgreSQL, reconnects a fresh client on the newly
mapped port, verifies durable output, and completes another run. Live mid-query reconnection is not
proven or claimed.

Git remained uncommitted: HEAD `ec4b2c4`; Stage 7 and the Audit 03 recovery changes are unstaged and
unpushed. No Stage 8 work was started.

## Stage 15 — Final security and execution audit

The batch started from clean HEAD `93f6641`. The default shell used Node.js 24.4.1, so verification
selected the existing pinned Node.js 24.23.0 and Corepack pnpm 10.34.9. Docker server 29.1.3 required
explicit socket access. The first baseline `corepack pnpm test` stopped at jsdom fork startup
timeouts. An isolated one-worker run completed all 10 web tests. The registry audit and
CycloneDX inventory are recorded in [Supply Chain](SUPPLY_CHAIN.md).

Three independent subagents audited the distributed executor, AI credential and budget
boundaries, and SDK/CLI/deployment security. The execution reviewer reproduced stale dispatch
after delayed admission and verified the correction with PostgreSQL and multiple worker processes.
The Stage 15 audit accepted the previously deferred local-first Audit 03 guarantees.

Release verification discovered a historical one-time API-key screenshot. The browser fixture
now masks the secret and revokes its key. The historical workspace label identified the one affected
synthetic key in the retained local development database. The key was revoked and its audit row
was preserved. Git history was left intact. [Stage 15 checkpoint](../stages/STAGE_15_FINAL_SECURITY.md)

## Stage 16 — Operational observability, performance, and reliability

Stage 16 started from clean commit `0ef2f2c`. The checkpoint uses independent workstreams for
bounded operational telemetry, a synthetic workload matrix, and controlled recovery experiments.
The packaged verifier now checks both an admitted task interrupted by worker termination and a
second termination after durable completion. It checks persisted attempts and output while running
against a unique disposable Compose project.

The first benchmark matrix found a correctness issue under contested model-call limits. Eleven of
sixteen runs went to operator attention even though the provider call admitted in each run had a
durable success receipt. The run failure transaction used the generic attempt admission marker to
classify another standalone LLM branch. It now checks for a definitive journal receipt while
holding the run lock. Dispatched and uncertain calls still retain conservative recovery behavior.

The next matrix showed a second case. Nine of sixteen runs required attention, and every
uncertain sibling had no model receipt. The built-in standalone LLM executor now records its
journal requirement at task admission. Under the run lock, that record proves no provider request
was dispatched when no model receipt exists. It also provides the contract for an already settled
receipt. Older and custom admissions without that record retain their prior conservative behavior.

The registry stripped the new field while constructing its frozen executor descriptor. The
orchestrator preserved the field in the descriptor and added a real execution test that asserts
the committed admission evidence. The final matrix passed all 26 trials. Two final launches
overlapped on the host, so the earlier quiet samples remain the cleaner timing evidence.

The packaged gate passed 31 checks, including four browser flows and five additional recovery
experiments. The PostgreSQL intervention verified a later query and run in the original API and
worker processes. The API restart intervention verified ordered events on the same SDK subscription
after it reconnected. The local provider fixture received one call before termination. Recovery
retained its ambiguous budget usage and required operator review.

## Stage 17 — Local V1 release preparation

The release work started from `97ef804`. A fresh local clone installed the frozen dependency graph
in 8.52 seconds using the existing pnpm store. Attribution review restored the dashboard's default
React Flow credit and added generated browser dependency notices and MIT text to the packaged
artifacts. These steps use the existing licenses and bundler configuration. No paid service was
required. [Third-party notices](../../THIRD_PARTY_NOTICES.md)

## Operation 01 — Product discovery and pre-launch audit

The audit began on `main` at `1131d95` against the existing loopback `resumable-review`
deployment. Chromium, the SDK and the CLI exercised separate synthetic workspaces. Evidence
covered publication, version-pinned execution, approvals and rejection, replay, budget
reconciliation, streaming and workspace boundaries. Six focused disposable PostgreSQL test files
also passed all 84 recovery, agent, budget, replay, approval and worker cases. The new workspace could not dispatch
Gemini, so live calls and estimated live reservations were zero. The audit recorded mobile
navigation and overflow defects, revoked-key presentation, and a proposed product/demo split.
Application changes and publication were outside the operation scope.
[Operation 01 reports](../product-audit/09_EXECUTIVE_SUMMARY.md)

## Operation 02 — Visual workflow builder

The owner approved canonical executable JSON, derived React Flow graphs, shared session-only
drafts, optimistic revisions, immutable publication, and separate layouts. The five approved
specifications were materialized before source changes. See the
[implementation plan](../product-development/visual-workflow-builder/IMPLEMENTATION_PLAN.md).

The canvas kept node dependencies in the definition and positions in a separate document.
The engine's browser entry point reuses validation and references without importing worker
executors. The engine suite passed 61 tests, and four focused editor-state tests passed.
The inspector added forms for all five node types and ancestry-filtered mapping. Four inspector
tests passed.

Migration 0017 adds drafts and immutable layout snapshots. The draft service shares the existing
workflow lock and version allocator with CLI publication. Fifteen workflow HTTP tests and 25
database tests passed using disposable PostgreSQL containers. They exercised stale writes,
workspace boundaries, version hashing, publication races, retry recovery, and migration behavior.

The run form pins the published version and reuses the request's idempotency key on transport
failure. Packaged Chromium verification passed all six scenarios in 42.9 seconds. The article
workflow test checked the rewrite call's recorded input, approval and rejection, the final output,
stream reconnection and equal canonical hashes after reimport. The second editor scenario checked
keyboard authoring, agent and tool settings and narrow-screen conflict recovery. Browser review
identified a canvas fitting timing issue and an output screenshot locator mismatch. Both were
corrected and verified in the final run. The checkpoint links all eleven sanitized captures.
[Operation 02 checkpoint](../stages/OPERATION_02_VISUAL_WORKFLOW_BUILDER.md)

## Operation 02C · Visual builder stabilization

The operation started with the uncommitted Operation 02 implementation and the six Operation
02B reports and their media in the working tree. The existing release candidate checkout and
application were left in place. PostgreSQL migrations 0001 through 0017 were applied to a new
loopback database on port 15436. A separate API and Vite server served acceptance on port 15023.

The editor investigation traced the hidden cards to the controlled React Flow projection.
Fresh node objects omitted measurements, and the canvas ignored dimension changes. That could
hide a node or leave edge geometry unavailable. Animation-frame fitting could also run before
every card had dimensions. The canvas now retains view measurements locally, waits for the
viewport and complete node bounds, and fits explicitly after automatic layout or a Fit View
request. This avoids making render timing part of the saved workflow or undo history.

The key endpoint already serialized revocation, and its owner guards already rejected member
access. The key page now uses the timestamp, remembers acknowledged revocations while the list
refreshes, and mounts owner controls only for owners. The workspace shell adds a mobile
navigation disclosure, and key and member tables scroll within their panels. Run resolution was
already gated by owner role in the UI and API.

The existing document helpers supplied a starting point for duplication and renaming. The
inspector now commits both changes through document history. Duplication keeps incoming
dependencies and input mappings and leaves downstream consumers connected to the source. Rename
updates dependencies, references, and layout in one edit. The publication tests extend the
existing shared revision and published head checks, including the response-loss receipt path.

The default model simulator was intentionally single-response. A test-only scripted simulator
now requests calculator work over successive model turns. The agent runtime previously omitted
the configured format from final output mapping whenever tools were enabled. Tool-capable
requests retain the existing provider negotiation, and final mapping now uses the configured
format. A completed checkpoint supplies its persisted, validated outputs on re-entry.

The final browser verification passed the business agent in headed Chromium at 300 ms slow
motion after earlier timeouts. The agent recovered from an intentional interruption after the
second model response was committed in the focused integration suite. A first parallel browser
run measured 362 ms with two fixture worker processes present. A second run measured 823 ms,
but the cleanup guard had left the duplicate worker running. After terminating only that
fixture worker and checking the process count at both ends of the test, the final run measured
883 ms with one two-slot worker. Browser command timings and artifacts are recorded in the
[checkpoint](../stages/OPERATION_02C_BUILDER_STABILIZATION.md).

The final repository gate passed formatting, lint, build, type checking, and 395 tests.
Eleven browser scenarios passed across the focused runs and retries. The key table moved
status and actions ahead of metadata after reviewing the 390 px screenshot, and the owner
and member tests passed again. Provider availability remains part of Operation 03, and the
flat flight-recorder timeline remains open.

## Operation 03 · Managed providers

The owner approved official managed Gemini and OpenAI connections, an installation keyring,
and a database-backed admission boundary. Implementation started with six design documents
under [provider management](../product-development/provider-management/IMPLEMENTATION_PLAN.md).
API lifecycle commands use revision checks and fresh owner authorization. Diagnostic requests
are queued for the worker and carry the connection revision observed at submission.

## Resumable rename and public repository

The public project name is Resumable. The rename updated workspace package names, the CLI
and SDK, environment examples, container image names, application labels, and documentation.
Existing API keys keep their issued prefix. The two original version 1 provider-keyring labels
remain part of the stored credential format so installations can still authenticate their
existing verifiers and ciphertext.

The public repository starts from a fresh source snapshot because an earlier Git revision
contains a screenshot taken while a generated API key was visible. The original history is
retained locally. Current screenshots and recordings are historical test evidence and may
show the previous application branding.

For an existing installation, keep the original Compose project name with `-p` and preserve
the existing database settings and volume. Change project-specific environment variable names
to the `RESUMABLE_` equivalents, rebuild the images, and sign in again for the new browser
cookie names. Rename any project-level CLI configuration file to `.resumable.json` or pass its
existing path with `--config`. Fresh installs can use the defaults in the new examples.

The frozen offline install, formatting, lint, build, and type checks passed. Compose config
validation passed for the development stack, the self-hosted stack, and the provider-management
overlay. The first `corepack pnpm verify` run reported a lease-renewal test failure before a
session restart interrupted it. The separate `node tests/selfhosted/verify.mjs` invocation
was also interrupted before producing a result.
