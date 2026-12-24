# Codebase Map

## Operational instrumentation and verification

- [OperationalMetrics, readQueueMetrics](../../packages/execution/src/metrics.ts) maintain fixed
  counters and latency histograms and read bounded queue gauges.
- [configureOperationalMetrics](../../apps/api/src/logging/operational-metrics.ts) installs the
  optional Fastify telemetry and emits JSON through the process logger.
- [WorkerRuntime](../../packages/execution/src/worker.ts) records claim, execution, pool and recovery
  signals. The execution store observes committed model-call and task events.
- [Benchmark driver](../../scripts/benchmark.mjs) starts a disposable database and measures synthetic
  workflows on one, two, and four worker processes.
- [Packaged recovery experiments](../../tests/reliability/packaged.mjs) exercise PostgreSQL
  interruption, SDK reconnect, workflow approval, and persisted budget and restart recovery.

- **Snapshot:** Stage 14, 2026-12-09
- **Executable packages:** `apps/api`, `apps/worker`
- **Shared packages:** `packages/database`, `packages/engine`, `packages/execution`, `packages/llm`, `packages/agent`
- **Developer packages:** `packages/sdk`, `packages/cli`, `examples/sdk`
- **Web app:** `apps/web`
- **Distribution:** `docker/`, `compose.selfhosted.yaml`, `scripts/selfhosted-build.sh`, `tests/selfhosted/`

This map describes the verified Stage 14 file set. It records implemented files and symbols, and also
records what does not exist so future agents do not mistake planned structure for implementation.

Stage 1 is committed as `5f26ee0`. The Stage 2 checkpoint records the independent Audit 01 acceptance.

## Repository tree (implemented files only)

```text
resumable/
├── .editorconfig
├── .env.example
├── .github/workflows/ci.yml
├── .gitignore
├── .npmrc
├── .nvmrc
├── .prettierignore
├── .prettierrc.json
├── AGENTS.md
├── CONTEXT.md
├── LICENSE
├── PRODUCT_VISION.md
├── PROJECT_STATUS.md
├── README.md
├── ROADMAP.md
├── compose.yaml
├── eslint.config.mjs
├── package.json
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── apps/
│   ├── api/
│   └── worker/
│       ├── package.json
│       ├── tsconfig.json
│       ├── tsconfig.build.json
│       ├── vitest.config.ts
│       ├── src/{config,logger,main}.ts
│       └── test/{worker-process,worker-crash}.test.ts
│       ├── .env.example
│       ├── nest-cli.json
│       ├── package.json
│       ├── tsconfig.build.json
│       ├── tsconfig.json
│       ├── vitest.config.ts
│       ├── src/
│       │   ├── app.module.ts
│       │   ├── bootstrap.ts
│       │   ├── main.ts
│       │   ├── common/filters/all-exceptions.filter.ts
│       │   ├── common/errors/{safe-error,fastify-error-handler}.ts
│       │   ├── config/{environment,cors}.ts
│       │   ├── common/validation/zod.ts
│       │   ├── logging/safe-nest-logger.ts
│       │   ├── auth/{auth.controller,auth.guard,auth.module,auth-rate-limiter.service,auth.schemas,auth.service,auth.types,cookie.service,password.service,require-scopes.decorator,scopes.guard,session-only.guard,token}.ts
│       │   ├── workspaces/{workspace.guard,workspace-roles.decorator,workspace.schemas,workspaces.controller,workspaces.module,workspaces.service}.ts
│       │   ├── workflows/{canonical-json,workflow.schemas,workflows.controller,workflows.module,workflows.service}.ts
│       │   ├── runs/{run.schemas,runs.controller,runs.module,runs.service,runs.types}.ts
│       │   ├── database/
│       │   │   ├── database.constants.ts
│       │   │   ├── database-health.indicator.ts
│       │   │   ├── database-lifecycle.service.ts
│       │   │   └── database.module.ts
│       │   └── health/
│       │       ├── health.controller.ts
│       │       ├── health.module.ts
│       │       └── health.service.ts
│       └── test/
│           ├── auth.http.test.ts
│           ├── configuration.test.ts
│           ├── database.http.test.ts
│           ├── errors.http.test.ts
│           ├── global-setup.ts
│           ├── health.http.test.ts
│           ├── health.service.test.ts
│           ├── lifecycle.test.ts
│           ├── security.http.test.ts
│           ├── runs.http.test.ts
│           ├── workflows.http.test.ts
│           ├── workspaces.http.test.ts
│           ├── setup.ts
│           └── helpers/start-test-application.ts
├── packages/
│   └── database/
│       ├── package.json
│       ├── tsconfig.json
│       ├── tsconfig.build.json
│       ├── vitest.config.ts
│       ├── src/{cli,client,config,errors,index,migrator,readiness,timeout,types}.ts
│       ├── src/migrations/{0001_create_app_metadata,0002_create_auth_tables,0003_create_workflow_tables,0004_adjust_workflow_definition_size,0005_enforce_workspace_ownership,0006_enforce_workflow_version_immutability,0007_create_execution_tables,0008_add_task_effect_safety,0009_harden_execution_invariants,0010_create_execution_model_calls,0011_create_agent_tables,0012_create_budget_tables,0013_create_execution_replays,0014_budget_reservation_source,0015_create_approvals_and_resolutions,0016_allow_operator_task_rearm,index}.ts
│       └── test/{config,database.integration,execution-schema,readiness,schema-invariants}.test.ts
├── packages/llm/
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.build.json
│   ├── vitest.config.ts
│   ├── src/{types,errors,validation,http,provider-http,registry,mock,output,executor,index}.ts
│   ├── src/adapters/{openai,gemini}.ts
│   └── test/{openai,gemini,mock}.test.ts
├── packages/agent/
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.build.json
│   ├── vitest.config.ts
│   ├── src/{types,schema,tools,executor,index}.ts
│   └── test/tools.test.ts
├── packages/engine/
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.build.json
│   ├── vitest.config.ts
│   ├── src/{constants,errors,execution,executors,graph,index,schema,types,validation}.ts
│   └── test/{example,execution,properties,validation}.test.ts
├── packages/execution/
│   ├── package.json
│   ├── tsconfig.json
│   ├── tsconfig.build.json
│   ├── vitest.config.ts
│   ├── src/{errors,index,journal,runtime,store,types,worker}.ts
│   └── test/{agent-execution,budget-execution,execution,llm-execution,recovery,replay,worker,worker-db-outage}.test.ts
├── examples/workflows/branching-approval.json
└── docs/
    ├── FUTURE_OPPORTUNITIES.md
    ├── adr/{0001-initial-architecture,0002-api-runtime-foundation,0003-postgresql-kysely,0004-audit-01-remediation,0005-authentication-workspaces,0006-workflow-definitions-dag-validation}.md
    ├── architecture/README.md
    ├── book/RESUMABLE_BOOK.json
    ├── engineering/
    │   ├── API_REFERENCE.md
    │   ├── CODEBASE_MAP.md
    │   ├── DATABASE_REFERENCE.md
    │   ├── DEVELOPMENT_JOURNEY.md
    │   ├── REQUEST_LIFECYCLES.md
    │   ├── RESEARCH_LOG.md
    │   └── TESTING_REFERENCE.md
    ├── learning/README.md
    └── stages/{STAGE_00_FOUNDATION,STAGE_01_NESTJS_BACKEND,STAGE_02_POSTGRESQL_KYSELY,STAGE_03_AUTH_WORKSPACES,STAGE_04_WORKFLOW_DEFINITIONS}.md
```

Ignored generated output includes `apps/api/dist`, `packages/database/dist`, `node_modules`, and the
`.tmp` test marker directory.

## Root files

| File                  | Responsibility                                                                                                                | Important contents / symbols                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `.editorconfig`       | Editor defaults: UTF-8, LF, final newline, trim trailing whitespace, 2-space indent.                                          | Markdown trailing whitespace disabled.                                                         |
| `.gitignore`          | Ignores dependencies, build output, test output, environment files, logs, editor files, and local scratch space.              | `.env` ignored; `.env.example` unignored.                                                      |
| `.npmrc`              | Enforces engine versions and exact dependency saves.                                                                          | `engine-strict=true`, `save-exact=true`.                                                       |
| `.nvmrc`              | Pins Node.js `24.23.0`.                                                                                                       | Used by `nvm use`.                                                                             |
| `.prettierignore`     | Excludes Git metadata, build/coverage/dist, `node_modules`, and the lockfile from formatting.                                 | —                                                                                              |
| `.prettierrc.json`    | Shared formatting rules.                                                                                                      | 2 spaces, single quotes, semicolons, trailing commas, width 100, LF.                           |
| `AGENTS.md`           | Operating contract for AI coding agents: workflow, ownership, decision authority, documentation contract, verification rules. | Defines orchestrator-only commits and exclusive file ownership.                                |
| `CONTEXT.md`          | Concise onboarding for agents/tutors: product, current stage, architecture, commands, boundaries, source-of-truth order.      | This documentation set's entry point.                                                          |
| `LICENSE`             | MIT License, Kartik Mohan, 2026.                                                                                              | —                                                                                              |
| `PRODUCT_VISION.md`   | Product problem, audience, principles, MVP scope, non-goals, success criteria, open questions.                                | Durable, local-first, budget-aware, replayable, honest guarantees.                             |
| `PROJECT_STATUS.md`   | Current stage, completed work, deferred work, verification summary, limitations, host snapshot, next checkpoint.              | Updated 2026-12-07 after review.                                                               |
| `README.md`           | Public entry point: problem, setup, root scripts, API run instructions, configuration, repository layout, docs.               | Current status and health endpoints.                                                           |
| `ROADMAP.md`          | 14-day MVP checkpoint sequence, sequencing rules, planned repository shape.                                                   | Day 1 includes foundation/API/database; current API stage corresponds to the first part.       |
| `eslint.config.mjs`   | ESLint 10 flat configuration.                                                                                                 | `@eslint/js` recommended, TypeScript ESLint recommended, Node globals, Prettier compatibility. |
| `package.json`        | Root workspace metadata, pins, scripts, dev dependencies, scoped override.                                                    | `packageManager: pnpm@10.34.9`; `verify`; `pnpm.overrides["@nestjs/cli>minimatch"]`.           |
| `pnpm-lock.yaml`      | Reproducible dependency graph.                                                                                                | Committed; includes the minimatch override.                                                    |
| `pnpm-workspace.yaml` | Declares workspace globs.                                                                                                     | `apps/*`, `packages/*`, `examples/*`.                                                          |
| `tsconfig.base.json`  | Shared strict TypeScript base.                                                                                                | NodeNext, ES2023, strict family, `isolatedModules`, `verbatimModuleSyntax`, `skipLibCheck`.    |

### Root scripts

| Script              | Definition                                                                                                           | Notes                                        |
| ------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `build`             | `corepack pnpm -r --if-present run build`                                                                            | Database builds before API.                  |
| `typecheck`         | `corepack pnpm -r --if-present run typecheck`                                                                        | Runs every package that defines `typecheck`. |
| `pretypecheck`      | `corepack pnpm --filter @resumable/database build`                                                                   | Ensures database declarations exist.         |
| `test`              | `corepack pnpm -r --if-present run test`                                                                             | Runs database + API Testcontainers suites.   |
| `db:up`             | `docker compose up -d postgres`                                                                                      | Loopback PostgreSQL on 5434.                 |
| `db:down`           | `docker compose down`                                                                                                | Keeps named volume.                          |
| `db:migrate`        | Build database, then `migrate:latest`                                                                                | Loads repo-root `.env` if present.           |
| `db:migrate:status` | Build database, then `migrate:status`                                                                                | Shows applied/pending migrations.            |
| `lint`              | `eslint .`                                                                                                           | Repository-scoped.                           |
| `lint:fix`          | `eslint . --fix`                                                                                                     | Repository-scoped.                           |
| `format`            | `prettier --write .`                                                                                                 | Repository-scoped; lockfile ignored.         |
| `format:check`      | `prettier --check .`                                                                                                 | Repository-scoped.                           |
| `verify`            | `prettier --check . && eslint . && corepack pnpm run build && corepack pnpm run typecheck && corepack pnpm run test` | Build, typecheck, and all tests; no smoke.   |

## `apps/api` package configuration

| File                  | Responsibility                                                    | Important contents                                                                                                              |
| --------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `package.json`        | API metadata, ESM, scripts, runtime and development dependencies. | `@resumable/api`; `"type": "module"`; `nest build`, `nest start --watch`, `node dist/main.js`, `tsc --noEmit`, `vitest run`.    |
| `tsconfig.json`       | Application typecheck config.                                     | Extends base; `rootDir: "."`, `outDir: ./dist`, `types: ["node"]`, decorators and metadata, includes tests and Vitest config.   |
| `tsconfig.build.json` | Production build config.                                          | Extends `tsconfig.json`; `rootDir: ./src`; includes only `src/**/*.ts`; excludes tests and Vitest config.                       |
| `nest-cli.json`       | Nest CLI build configuration.                                     | `sourceRoot: src`; `builder: tsc`; `deleteOutDir: true`.                                                                        |
| `vitest.config.ts`    | Test runner configuration.                                        | `unplugin-swc`; Node; test include; setup/globalSetup; alias to database source; `NODE_ENV=test`; `LOG_LEVEL=silent`; 30s/120s. |
| `.env.example`        | Documented local environment defaults; contains no secrets.       | API vars plus `DATABASE_URL` and pool/readiness timeouts; container `HOST=0.0.0.0` note.                                        |

## `apps/api/src`

### `src/main.ts`

- **Responsibility:** executable entry point.
- **Imports:** `reflect-metadata`, `Logger`, `ConfigService`, `createApplication`, `Environment`.
- **Symbols:** `bootstrap()`.
- **Flow:** build app → get `ConfigService` → `getOrThrow('HOST')` / `getOrThrow('PORT')` →
  `app.listen(port, host)` → log address. On rejection, log a concise message and `process.exit(1)`.
- **Callers:** Node process entry.

### `src/bootstrap.ts`

- **Responsibility:** reusable application construction and shared configuration.
- **Imports:** `reflect-metadata`, `randomUUID`, Nest `VersioningType`/types,
  `ConfigService`, `NestFactory`, Fastify adapter/types, `FastifyRequest` type, `AppModule`,
  `Environment`.
- **Exported symbols:** `ApplicationModule`, `createApplication()`.
- **Internal symbols:** `createFastifyAdapter()`, `configureApplication()`.
- **Notable behavior:**
  - Fastify logger level starts at `info`; a custom request serializer strips query strings.
  - `genReqId` uses `randomUUID()`; `requestIdHeader: false` ignores client IDs.
  - `NestFactory.create(..., { abortOnError: false })`.
  - Global prefix `api`; URI versioning default `1`.
  - Applies validated `LOG_LEVEL`.
  - Adds `onRequest` hook writing `x-request-id`.
  - Enables shutdown hooks.
- **Callers:** `main.ts`; `test/helpers/start-test-application.ts`.

### `src/app.module.ts`

- **Responsibility:** root composition.
- **Imports:** `Module`, `ConfigModule`, `APP_FILTER`, `AllExceptionsFilter`, `environmentSchema`,
  `HealthModule`.
- **Symbols:** `AppModule`.
- **Composition:**
  - `ConfigModule.forRoot({ isGlobal: true, cache: true, validationSchema: environmentSchema })`
  - `HealthModule`
  - provider `{ provide: APP_FILTER, useClass: AllExceptionsFilter }`
- **Callers:** `bootstrap.ts` default; failure and lifecycle test modules import it.

### `src/config/environment.ts`

- **Responsibility:** environment contract.
- **Imports:** `z` from `zod`.
- **Symbols:** `LOG_LEVELS` (private), `environmentSchema`, `Environment`.
- **Behavior:** enums for `NODE_ENV`/`LOG_LEVEL`; trimmed non-empty `HOST`; coerced `PORT`;
  database URL/pool/readiness settings; defaults `production`, `127.0.0.1`, `4000`, `info`
  (Audit 01 changed NODE_ENV from development).
- **Callers:** `AppModule` (validation schema); `bootstrap.ts` and `main.ts` (types);
  `configuration.test.ts`.

### `src/common/filters/all-exceptions.filter.ts`

- **Responsibility:** one safe error contract for all handled exceptions.
- **Imports:** Node `STATUS_CODES`; Nest `ArgumentsHost`, `Catch`, `ExceptionFilter`,
  `HttpException`, `HttpStatus`; `ConfigService`; `HttpAdapterHost`; Fastify request/reply types;
  `Environment`.
- **Exported symbol:** `AllExceptionsFilter`.
- **Internal symbols:** `ErrorResponseBody`, `isRecord()`, `statusTitle()`, `normalizeMessage()`,
  `describeHttpException()`.
- **Behavior:**
  - Preserves `HttpException` status; unknown → 500.
  - Uses pathname only.
  - Sanitizes all 5xx outside development; `NODE_ENV` defaults to production.
  - Normalizes Fastify `FST_ERR_*` parser causes to stable messages.
  - Logs only safe metadata, never the exception object/message/cause/stack.
  - Returns early if `reply.sent` or `reply.raw.headersSent`.
  - Rewrites 404 messages to remove query strings.
  - Builds `{ statusCode, code, error, message, path, method, requestId, timestamp }`.
- **Callers:** Nest global `APP_FILTER`.

### `src/health/health.module.ts`

- **Responsibility:** health feature boundary.
- **Imports:** `Module`, `HealthController`, `HealthService`.
- **Symbols:** `HealthModule`.
- **Declares:** controller `HealthController`, provider `HealthService`.
- **Callers:** `AppModule`.

### `src/health/health.controller.ts`

- **Responsibility:** HTTP mapping.
- **Imports:** `Controller`, `Get`, `HttpCode`, `HttpStatus`, `Res`, Fastify reply type, health service
  and response types.
- **Symbols:** `HealthController`.
- **Routes:** `GET health/live` → `getLiveness()` returns 200; `GET health/ready` →
  `getReadiness()` returns 200 or sets 503 with a passthrough reply.
- **Dependency:** constructor-injected `HealthService`.
- **Callers:** Nest router.

### `src/health/health.service.ts`

- **Responsibility:** liveness and database-aware readiness response construction.
- **Imports:** `Injectable`, `DatabaseHealthIndicator`.
- **Exported symbols:** `LivenessResponse`, `ReadinessCheck`, `ReadinessResponse`, `HealthService`.
- **Behavior:** returns service, ISO timestamp, process uptime; readiness awaits the database check
  and returns `ready`/`not_ready` with the database status and latency.
- **Callers:** `HealthController`; service test constructs it with a test double.

## `apps/api/test`

| File                                | Responsibility                                                                          | Symbols / notes                                          |
| ----------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| `setup.ts`                          | Loads `reflect-metadata` and the run-scoped Testcontainers context before app modules.  | Reads the URL through Vitest `inject`.                   |
| `helpers/start-test-application.ts` | Starts the real app on an ephemeral loopback port.                                      | `TestApplication`, `startTestApplication()`.             |
| `health.service.test.ts`            | Liveness and ready/not-ready service behavior.                                          | 3 tests.                                                 |
| `configuration.test.ts`             | Schema defaults/coercion/rejection/redaction and real `ConfigModule` startup rejection. | 5 tests; `vi.stubEnv`; `vi.unstubAllEnvs`.               |
| `health.http.test.ts`               | Real HTTP live/ready/request-ID behavior.                                               | 4 tests; starts default `AppModule`.                     |
| `errors.http.test.ts`               | Real HTTP 404, safe 500, 5xx `HttpException`, production module isolation.              | 4 tests; local `FailingController`, `FailureTestModule`. |
| `lifecycle.test.ts`                 | Socket refusal, shutdown hook, pool/probe cleanup.                                      | 3 tests; strict ECONNREFUSED and pool-ended assertions.  |
| `database.http.test.ts`             | Database failure readiness and liveness HTTP behavior.                                  | 2 tests; dedicated unreachable probe.                    |
| `framework-errors.http.test.ts`     | Malformed JSON/media/URL normalization and log sentinel checks.                         | 4 tests.                                                 |
| `safe-logger.test.ts`               | Safe error metadata, cause redaction, startup failure logging.                          | 3 tests.                                                 |
| `global-setup.ts`                   | API Testcontainers setup, migration, run-scoped context, and teardown.                  | Vitest global setup.                                     |

Test-only controllers/providers are defined inside `test/` and are excluded from the production build
by `tsconfig.build.json`. They are not registered in `AppModule`.

## Documentation files

| File                                        | Responsibility                                                                                                                                         | Status / notes                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `docs/adr/0001-initial-architecture.md`     | Accepted architecture: modular monolith, separate API/worker, PostgreSQL state store/queue, engine outside Nest/HTTP, static DAGs, honest guarantees.  | Stage 0; accepted 2026-12-06.                                          |
| `docs/adr/0002-api-runtime-foundation.md`   | Accepted Stage 1 runtime choices: Nest/Fastify, ESM/NodeNext, `tsc` + SWC split, Zod, versioning, request IDs, error filter, health split, shutdown.   | Stage 1; accepted 2026-12-06.                                          |
| `docs/adr/0003-postgresql-kysely.md`        | Accepted Stage 2 database choices: PostgreSQL 18.7, Kysely/pg, explicit migrations, Testcontainers, CI.                                                | Stage 2; Audit 01 supplement in ADR 0004.                              |
| `docs/adr/0004-audit-01-remediation.md`     | Audit 01 remediation: bounded readiness probe, safe error/logging boundary, run-scoped tests, volume/CI isolation, concurrency coverage.               | Accepted; independent re-audit completed.                              |
| `docs/architecture/README.md`               | Architecture index and list of planned long-form documents.                                                                                            | Current documents link ADRs and stages.                                |
| `docs/book/RESUMABLE_BOOK.json`             | Provisional permanent engineering book: chapters, decisions, chronology, verification, beginner explanations, interview questions, limitations, links. | Append-oriented; reconcile at each checkpoint. Do not rewrite history. |
| `docs/FUTURE_OPPORTUNITIES.md`              | Possible product/platform directions, explicitly not commitments.                                                                                      | Does not displace current scope.                                       |
| `docs/learning/README.md`                   | Conventions for beginner learning notes.                                                                                                               | No standalone note yet.                                                |
| `docs/stages/STAGE_00_FOUNDATION.md`        | Stage 0 checkpoint record.                                                                                                                             | Accepted; initial commit `b498c1a`.                                    |
| `docs/stages/STAGE_01_NESTJS_BACKEND.md`    | Stage 1 checkpoint record and review findings.                                                                                                         | Implemented, reviewed, verified; committed as `5f26ee0`.               |
| `docs/stages/STAGE_02_POSTGRESQL_KYSELY.md` | Stage 2 database checkpoint, tests, smoke verification, problems, Audit 01 remediation, and limitations.                                               | Implemented; Audit 01 independently accepted.                          |
| `docs/engineering/DATABASE_REFERENCE.md`    | PostgreSQL infrastructure, schema, migrations, pool, readiness, tests, and operations.                                                                 | This set; Stage 2.                                                     |
| `docs/engineering/DEVELOPMENT_JOURNEY.md`   | Chronological construction history with decisions, errors, tests, verification, and exercises.                                                         | This set.                                                              |
| `docs/engineering/API_REFERENCE.md`         | Implemented HTTP contracts and explicitly future surfaces.                                                                                             | This set; database-aware readiness.                                    |
| `docs/engineering/REQUEST_LIFECYCLES.md`    | Startup, config, request, error, database, migration, and shutdown flows.                                                                              | This set.                                                              |
| `docs/engineering/CODEBASE_MAP.md`          | This file.                                                                                                                                             | This set.                                                              |
| `docs/engineering/TESTING_REFERENCE.md`     | Test strategy, exact cases, commands, limitations, and Testcontainers.                                                                                 | Stage 3 snapshot; Stage 4 appends.                                     |
| `docs/engineering/RESEARCH_LOG.md`          | Research questions, compatibility findings, sources, rejected alternatives.                                                                            | This set.                                                              |

## Import and call graph

```mermaid
flowchart TB
    subgraph Root["Root configuration"]
        TS["tsconfig.base.json"]
        ESL["eslint.config.mjs"]
        PR["prettier"]
        PKG["package.json<br/>workspace + verify"]
    end

    subgraph API["apps/api"]
        MAIN["src/main.ts"]
        BOOT["src/bootstrap.ts"]
        APP["src/app.module.ts"]
        ENV["src/config/environment.ts"]
        HM["src/health/health.module.ts"]
        HC["src/health/health.controller.ts"]
        HS["src/health/health.service.ts"]
        FIL["src/common/filters/all-exceptions.filter.ts"]
        HELPER["test/helpers/start-test-application.ts"]
        TESTS["test/*.test.ts"]
        VITEST["vitest.config.ts"]
    end

    TS --> API
    PKG --> API
    MAIN --> BOOT
    BOOT --> APP
    BOOT --> ENV
    APP --> ENV
    APP --> HM
    APP --> FIL
    HM --> HC
    HM --> HS
    HC --> HS
    TESTS --> HELPER
    HELPER --> BOOT
    TESTS --> ENV
    TESTS --> HS
    TESTS --> APP
    VITEST --> TESTS
    VITEST --> HELPER
```

## Symbol index

| Symbol                 | File                                          | Kind                |
| ---------------------- | --------------------------------------------- | ------------------- |
| `bootstrap`            | `src/main.ts`                                 | function            |
| `ApplicationModule`    | `src/bootstrap.ts`                            | type                |
| `createApplication`    | `src/bootstrap.ts`                            | function            |
| `createFastifyAdapter` | `src/bootstrap.ts`                            | function (private)  |
| `configureApplication` | `src/bootstrap.ts`                            | function (private)  |
| `AppModule`            | `src/app.module.ts`                           | class / module      |
| `environmentSchema`    | `src/config/environment.ts`                   | Zod schema          |
| `Environment`          | `src/config/environment.ts`                   | inferred type       |
| `HealthModule`         | `src/health/health.module.ts`                 | class / module      |
| `HealthController`     | `src/health/health.controller.ts`             | class               |
| `HealthService`        | `src/health/health.service.ts`                | class               |
| `LivenessResponse`     | `src/health/health.service.ts`                | interface           |
| `ReadinessCheck`       | `src/health/health.service.ts`                | interface           |
| `ReadinessResponse`    | `src/health/health.service.ts`                | interface           |
| `AllExceptionsFilter`  | `src/common/filters/all-exceptions.filter.ts` | class               |
| `ErrorResponseBody`    | `src/common/filters/all-exceptions.filter.ts` | interface (private) |
| `startTestApplication` | `test/helpers/start-test-application.ts`      | function            |
| `TestApplication`      | `test/helpers/start-test-application.ts`      | interface           |
| `FailingController`    | `test/errors.http.test.ts`                    | test-only class     |
| `FailureTestModule`    | `test/errors.http.test.ts`                    | test-only module    |
| `ShutdownProbe`        | `test/lifecycle.test.ts`                      | test-only provider  |
| `LifecycleTestModule`  | `test/lifecycle.test.ts`                      | test-only module    |

## Stage 2 database additions

```text
packages/database/
├── package.json
├── tsconfig.json
├── tsconfig.build.json
├── vitest.config.ts
├── src/
│   ├── cli.ts
│   ├── client.ts
│   ├── config.ts
│   ├── index.ts
│   ├── migrator.ts
│   ├── readiness.ts
│   ├── errors.ts
│   ├── timeout.ts
│   ├── types.ts
│   └── migrations/
│       ├── 0001_create_app_metadata.ts
│       └── index.ts
└── test/
    ├── config.test.ts
    ├── database.integration.test.ts
    ├── readiness.test.ts
    └── helpers/tcp-peers.ts

apps/api/src/database/
├── database.constants.ts
├── database-health.indicator.ts
├── database-lifecycle.service.ts
└── database.module.ts

apps/api/test/
├── database.http.test.ts
├── framework-errors.http.test.ts
├── safe-logger.test.ts
└── global-setup.ts

compose.yaml
.env.example
.github/workflows/ci.yml
```

| Symbol                     | Path                                                  | Kind                  |
| -------------------------- | ----------------------------------------------------- | --------------------- |
| `environmentSchema`        | `packages/database/src/config.ts`                     | Zod schema            |
| `parseDatabaseEnvironment` | `packages/database/src/config.ts`                     | function              |
| `toDatabaseConfig`         | `packages/database/src/config.ts`                     | function              |
| `createDatabase`           | `packages/database/src/client.ts`                     | function              |
| `DatabaseClient`           | `packages/database/src/client.ts`                     | interface             |
| `SafeNestLogger`           | `apps/api/src/logging/safe-nest-logger.ts`            | class                 |
| `handleFrameworkError`     | `apps/api/src/common/errors/fastify-error-handler.ts` | function              |
| `safeErrorMetadata`        | `apps/api/src/common/errors/safe-error.ts`            | function              |
| `DatabaseReadinessProbe`   | `packages/database/src/readiness.ts`                  | class                 |
| `ReadinessAdmissionError`  | `packages/database/src/readiness.ts`                  | class                 |
| `formatSafeError`          | `packages/database/src/errors.ts`                     | function              |
| `DatabaseTimeoutError`     | `packages/database/src/timeout.ts`                    | class                 |
| `Database`                 | `packages/database/src/types.ts`                      | interface             |
| `StaticMigrationProvider`  | `packages/database/src/migrations/index.ts`           | class                 |
| `migrateToLatest`          | `packages/database/src/migrator.ts`                   | function              |
| `migrateDownOne`           | `packages/database/src/migrator.ts`                   | function              |
| `getMigrationStatus`       | `packages/database/src/migrator.ts`                   | function              |
| `DatabaseModule`           | `apps/api/src/database/database.module.ts`            | Nest module           |
| `DatabaseHealthIndicator`  | `apps/api/src/database/database-health.indicator.ts`  | provider              |
| `DatabaseLifecycleService` | `apps/api/src/database/database-lifecycle.service.ts` | provider              |
| `DATABASE_CLIENT`          | `apps/api/src/database/database.constants.ts`         | symbol token          |
| `DATABASE_CONFIG`          | `apps/api/src/database/database.constants.ts`         | symbol token          |
| `setup` / `teardown`       | `apps/api/test/global-setup.ts`                       | Vitest setup/teardown |

## Stage 3 authentication and workspace additions

```text
apps/api/src/auth/
├── auth.controller.ts              # register/login/logout/me
├── auth.guard.ts                   # session/API-key auth + CSRF
├── auth.module.ts
├── auth-rate-limiter.service.ts    # process-local fixed window
├── auth.schemas.ts                 # email/password/register/login Zod schemas
├── auth.service.ts                 # users, sessions, API-key auth, current user
├── auth.types.ts                   # principals/scopes/request types
├── cookie.service.ts               # session/CSRF cookie policy
├── password.service.ts             # Argon2id + dummy verification
├── require-scopes.decorator.ts
├── scopes.guard.ts
├── session-only.guard.ts
└── token.ts                        # random tokens, SHA-256, safe comparison, API-key format

apps/api/src/workspaces/
├── workspace.guard.ts              # membership/API-key workspace binding + roles
├── workspace-roles.decorator.ts
├── workspace.schemas.ts
├── workspaces.controller.ts
├── workspaces.module.ts
└── workspaces.service.ts           # workspace/membership/API-key transactions

apps/api/src/common/validation/zod.ts
apps/api/src/config/cors.ts
```

Key symbols:

| Symbol              | File                                | Responsibility                                                                             |
| ------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------ |
| `AuthService`       | `auth/auth.service.ts`              | Argon2id-backed registration/login, session persistence/auth, API-key auth, current user.  |
| `AuthGuard`         | `auth/auth.guard.ts`                | Bearer/session authentication and session-bound CSRF enforcement.                          |
| `WorkspaceGuard`    | `workspaces/workspace.guard.ts`     | Membership/API-key workspace binding and role metadata.                                    |
| `ScopesGuard`       | `auth/scopes.guard.ts`              | API-key scope checks; sessions bypass.                                                     |
| `SessionOnlyGuard`  | `auth/session-only.guard.ts`        | Blocks API keys from workspace/API-key management.                                         |
| `CookieService`     | `auth/cookie.service.ts`            | Production `__Host-` Secure cookies and test/development cookies.                          |
| `WorkspacesService` | `workspaces/workspaces.service.ts`  | Workspace creation/listing, membership transactions, last-owner checks, API-key lifecycle. |
| `AuthRateLimiter`   | `auth/auth-rate-limiter.service.ts` | Login/registration fixed-window limits.                                                    |

Stage 3 tests: `auth.http.test.ts` (9), `workspaces.http.test.ts` (6), `security.http.test.ts` (5),
and `packages/database/test/schema-invariants.test.ts` (3 at the Stage 3 checkpoint; Stage 4 adds
workflow immutability).

## Stage 4 workflow additions

```text
packages/engine/src/
├── constants.ts       # definition/graph/payload limits
├── errors.ts          # WorkflowValidationError
├── graph.ts           # iterative Kahn sort, min-heap, ancestors, adjacency
├── schema.ts          # strict Zod v1 definition and node configs
├── types.ts           # graph/validation/result types
├── validation.ts      # schema + semantic + reference validation
└── index.ts           # public API

apps/api/src/workflows/
├── canonical-json.ts       # stable key-sorted JSON for definition hashes
├── workflow.schemas.ts     # metadata/version/body Zod schemas
├── workflows.controller.ts # workspace workflow/version endpoints
├── workflows.module.ts
└── workflows.service.ts    # validation, persistence, concurrency, retrieval
```

Key symbols:

| Symbol                           | File                                          | Responsibility                                                                              |
| -------------------------------- | --------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `validateWorkflowDefinition`     | `packages/engine/src/validation.ts`           | Schema, graph, limits, and reference validation without throwing.                           |
| `validateWorkflowDefinitionJson` | `packages/engine/src/validation.ts`           | Enforces UTF-8 byte limit + JSON parsing before validation.                                 |
| `assertValidWorkflowDefinition`  | `packages/engine/src/validation.ts`           | Throws `WorkflowValidationError` with safe issues.                                          |
| `analyzeWorkflowGraph`           | `packages/engine/src/graph.ts`                | Iterative cycle detection, deterministic topological order, roots/terminals, adjacency.     |
| `WorkflowsService`               | `apps/api/src/workflows/workflows.service.ts` | Workspace-filtered metadata/version persistence, row lock, canonical hash, exact retrieval. |
| `canonicalJson`                  | `apps/api/src/workflows/canonical-json.ts`    | Stable object-key ordering for SHA-256 definition hashes.                                   |

Current engine tests include 58 tests in 4 files; `workflows.http.test.ts` has 15 tests. Database
`schema-invariants.test.ts` covers workflow immutability and cascades.

## Stage 5 execution additions

```text
packages/execution/src/
├── errors.ts       # domain execution errors
├── store.ts        # run creation/materialization, claims, completion, cancellation, events
├── runtime.ts      # executor resolution, timeout, output validation, completion
├── types.ts        # run/task/attempt/event/claim contracts
└── index.ts        # public API

apps/api/src/runs/
├── run.schemas.ts
├── runs.controller.ts
├── runs.module.ts
├── runs.service.ts
└── runs.types.ts
```

Key symbols:

| Symbol                                     | File                                | Responsibility                                                                                                               |
| ------------------------------------------ | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `ExecutionStore`                           | `packages/execution/src/store.ts`   | Transactional run creation, scheduling, fenced claims/admission, completion/failure/cancel/recovery, event history, queries. |
| `TaskRunner`                               | `packages/execution/src/runtime.ts` | Resolve inputs, persist fenced admission, execute registry node, validate/clone outputs, complete/fail/unknown.              |
| `recordEffectSafety`                       | `packages/execution/src/store.ts`   | Durable fenced admission + `effect_admitted` event before executor invocation.                                               |
| `recoverExpiredAttempts` / `reconcileRuns` | `packages/execution/src/store.ts`   | Bounded lease recovery and all-terminal run reconciliation.                                                                  |
| `RunsService`                              | `apps/api/src/runs/runs.service.ts` | Auth/workspace rechecks, idempotency hash, run APIs, safe error mapping.                                                     |
| `validateRunInput` / `validateTaskOutputs` | `packages/engine/src/execution.ts`  | Runtime input/output contracts.                                                                                              |
| `ExecutorRegistry`                         | `packages/engine/src/executors.ts`  | Deterministic built-in executor lookup.                                                                                      |

Current totals: engine 5/61, database 5/43, llm 3/15, agent 1/7, execution 9/98, worker 5/14, API 17/88, web 4/10, SDK 3/10, CLI 1/10 (53 files, 356 Vitest tests; 4 Playwright flows plus packaged-stack checks).

## Stage 6 worker additions

```text
apps/worker/src/
├── config.ts   # worker/database env schema and defaults
├── logger.ts   # safe structured worker events
└── main.ts     # process lifecycle, signals, hard shutdown deadline

packages/execution/src/worker.ts  # concurrency slots, polling, shutdown
```

Key symbols:

| Symbol          | Responsibility                                                                           |
| --------------- | ---------------------------------------------------------------------------------------- |
| `WorkerRuntime` | Bounded concurrency slots, claim/execute loop, polling backoff/jitter, shutdown.         |
| worker `main`   | Config validation, pool/store/runtime startup, SIGTERM/SIGINT, hard deadline, safe logs. |
| worker `logger` | Metadata-only JSON events; no inputs/outputs/secrets.                                    |

Stage 6–13 tests: execution `worker.test.ts` (7), `recovery.test.ts` (19), `worker-db-outage.test.ts`
(1), `llm-execution.test.ts` (6), `agent-execution.test.ts` (18), `budget-execution.test.ts` (11),
`replay.test.ts` (7), `approval-execution.test.ts` (13); llm provider suite (15); agent tool suite
(7); worker `worker-process.test.ts` (2)/`worker-crash.test.ts` (1)/`config.test.ts` (4)/`github.test.ts`
(6)/`pr-risk-workflow.test.ts` (1); API approvals/stream suites and web component/hook/stream/Playwright suites.

## Stage 9 agent additions

```text
packages/agent/src/
├── types.ts     # agent state, tool contracts, result/error types
├── schema.ts    # bounded JSON-schema-subset argument/output validation
├── tools.ts     # calculator/transform/lookup/simulated side effect + registry
└── executor.ts  # checkpointed model/tool loop, limits, crash/resume, fault hooks
```

| Symbol                                                            | Responsibility                                                                           |
| ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `AgentNodeExecutor`                                               | Load checkpoint, enforce limits, run model/tool loop, journal each effect, finish state. |
| `AgentToolRegistry`                                               | Allowlisted typed tools with safe names and lookup.                                      |
| `defaultAgentTools`                                               | Deterministic calculator, transform, lookup, simulated side effect.                      |
| `ExecutionStore.ensureAgentExecution`                             | Create/find agent execution and load latest checkpoint/unresolved calls.                 |
| `ExecutionStore.completeAgentModelCall` / `completeAgentToolCall` | Atomic call transition + checkpoint + counters + events.                                 |
| `ExecutionStore.finishAgentExecution`                             | Terminal status transition, unresolved-call closure, final checkpoint.                   |
| `StoreAgentJournal`                                               | Fenced store-backed `AgentJournal`.                                                      |

## Stage 8 LLM additions

```text
packages/llm/src/
├── types.ts / errors.ts / validation.ts / http.ts / provider-http.ts / registry.ts / mock.ts / executor.ts
└── adapters/{openai,gemini}.ts

apps/worker/src/llm.ts  # provider registry + LLM node executor
```

| Symbol                                                            | Responsibility                                                                      |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `LlmProvider` / `LlmProviderRegistry`                             | Normalized provider contract and named adapter lookup.                              |
| `OpenAiCompatibleProvider` / `GeminiProvider` / `MockLlmProvider` | Provider adapters and deterministic mock.                                           |
| `LlmNodeExecutor`                                                 | Build request, fenced model-call journal, ambiguity classification, output mapping. |
| `ExecutionStore.startModelCall` / `finishModelCall`               | Durable fenced model-call evidence.                                                 |
| `createWorkerLlmConfiguration`                                    | Worker-only BYOK provider configuration.                                            |

## Stage 14 additions

```text
packages/sdk/src/{client,errors,index,sse,types,workflow}.ts
packages/cli/src/{args,bin,cli,config,index,output}.ts
examples/sdk/src/{definitions,index}.ts + scripts/{basic,llm,agent,approval,budget,github-pr-risk,replay}.ts
docker/{node.Dockerfile,web.Dockerfile,web/nginx.conf}
compose.selfhosted.yaml
scripts/selfhosted-build.sh
tests/selfhosted/verify.mjs
```

| Symbol                          | Responsibility                                                            |
| ------------------------------- | ------------------------------------------------------------------------- |
| `ResumableClient`               | Typed API-key client, transport policy, errors/request IDs, SSE.          |
| `streamRun`                     | Fetch-based SSE parser, durable cursor, bounded reconnect, terminal stop. |
| `workflow`/node helpers         | Declarative DAG builders; no eval or remote tool registration.            |
| CLI `runCli`                    | Command dispatch, JSON/human output, exit codes, confirmation, redaction. |
| `docker/node.Dockerfile`        | Multi-stage API/worker image using pnpm deploy, non-root runtime.         |
| `docker/web.Dockerfile` + nginx | SPA + same-origin `/api` proxy with SSE-safe settings.                    |
| `compose.selfhosted.yaml`       | Internal services, persistent DB, explicit migrate, worker-only secrets.  |
| `tests/selfhosted/verify.mjs`   | Build/migrate/quickstart/restart/persistence verification.                |

## What does not exist at Stage 9

| Missing area          | Intended future location / note                                            |
| --------------------- | -------------------------------------------------------------------------- |
| Budgets/replay        | No token/monetary budgets, flight-recorder API, or recorded-output replay. |
| External tools        | Only local deterministic demonstration tools; no external integrations.    |
| Operator resolution   | No UI/API for `unknown_outcome`/`needs_attention` runs.                    |
| Frontend              | `apps/web` — React/Vite/Tailwind/React Flow workspace and dashboard.       |
| CLI/SDK               | `packages/cli`, `packages/sdk` — planned.                                  |
| Production deployment | No application Dockerfile or production Compose packaging.                 |
| Metrics/tracing       | No OpenTelemetry, Prometheus, or metrics endpoint.                         |
| Load tests            | No k6 or other benchmark; no fairness/throughput claim.                    |

## Reading order for a new agent

1. `CONTEXT.md`
2. `PROJECT_STATUS.md`
3. ADRs 0002, 0003, 0007, 0009, and 0010
4. `apps/api/src/bootstrap.ts`, `app.module.ts`, `health/*`, `database/*`, `runs/*`, `common/filters/*`
5. `packages/engine/src/*`, `packages/database/src/*`, `packages/execution/src/*`, `apps/worker/src/*`
6. Package tests under `test/` and `docs/engineering/TESTING_REFERENCE.md`
7. `docs/engineering/DEVELOPMENT_JOURNEY.md` (including Audit 03 recovery)

## Related documents

- [Context](../../CONTEXT.md)
- [API reference](API_REFERENCE.md)
- [Request lifecycles](REQUEST_LIFECYCLES.md)
- [Database reference](DATABASE_REFERENCE.md)
- [Testing reference](TESTING_REFERENCE.md)
- [Development journey](DEVELOPMENT_JOURNEY.md)
- [Research log](RESEARCH_LOG.md)
- [ADR 0012: Durable Agent Execution](../adr/0012-durable-agent-execution.md)
- [Stage 9 checkpoint](../stages/STAGE_09_AGENTS.md)
- [ADR 0013: Budgets, Flight Recorder, and Replay](../adr/0013-budgets-flight-recorder-replay.md)
- [Stage 10 checkpoint](../stages/STAGE_10_BUDGETS_REPLAY.md)
- [ADR 0014: Audit 04 AI Runtime Hardening](../adr/0014-audit-04-ai-runtime-hardening.md)
- [ADR 0015: Human Approvals, Operator Resolution, and GitHub](../adr/0015-human-approvals-operator-resolution-github.md)
- [ADR 0018: Audit 05 Platform Hardening](../adr/0018-audit-05-platform-hardening.md)
- [ADR 0019: TypeScript SDK, CLI, and Self-Hosted Distribution](../adr/0019-cli-sdk-self-hosting.md)
- [Stage 14 checkpoint](../stages/STAGE_14_DISTRIBUTION.md)
- [SDK reference](SDK_REFERENCE.md)
- [CLI reference](CLI_REFERENCE.md)
- [Deployment reference](DEPLOYMENT_REFERENCE.md)
- [Audit 05 checkpoint](../stages/AUDIT_05_APPROVALS_GITHUB_FRONTEND.md)
- [Stage 11 checkpoint](../stages/STAGE_11_APPROVALS_GITHUB.md)
- [ADR 0016: React Frontend Architecture](../adr/0016-react-frontend-architecture.md)
- [Stage 12 checkpoint](../stages/STAGE_12_FRONTEND.md)
- [ADR 0017: Live Execution Dashboard and SSE](../adr/0017-live-execution-dashboard-sse.md)
- [Stage 13 checkpoint](../stages/STAGE_13_DASHBOARD.md)
- [Audit 04 checkpoint](../stages/AUDIT_04_AI_RUNTIME.md)
- [Release-audit backlog](RELEASE_AUDIT_BACKLOG.md)

## Audit 02 additions

- `apps/api/src/auth/active-session.ts` rechecks session state under a shared row lock for writes.
- `apps/api/src/workflows/workflows.service.ts` serializes workflow publication against workspace,
  membership, and credential changes. `jsonb-text-size.ts` checks PostgreSQL text-size headroom.
- Migration 0005 enforces transaction-end workspace ownership and issuer key revocation.
  Migration 0006 strengthens the version immutability trigger.
- `apps/api/test/auth-limits.test.ts` exercises process-local rate limiter capacity and bounded
  native Argon2 admission.

## Audit 03 additions

- `packages/database/src/migrations/0009_harden_execution_invariants.ts` adds effect admission
  (including an immutable per-attempt effect class), terminal/identity/transition triggers,
  event-to-attempt/task binding, attempt-count limits, and the claim-ordered ready index.
- `ExecutionStore.recordEffectSafety` persists fenced admission and appends `effect_admitted`.
- `requestCancel` records `unsafe_effect_in_flight` evidence for admitted non-idempotent/unknown
  attempts.
- `packages/engine/src/execution.ts` enforces post-normalization input budgets and PostgreSQL
  JSONB-compatible runtime values; accepted outputs are cloned.
- `apps/worker/src/config.ts` rejects worker IDs that PostgreSQL text cannot store.
- New tests: `apps/worker/test/config.test.ts`; expanded execution/recovery/API/engine/database
  regressions for admission, cancellation evidence, 68,015-byte input, and JSONB output boundaries.

## Visual workflow builder (Operation 02)

`apps/web/src/editor` contains the canonical editor history, React Flow projection, configuration
inspector and run form. The workflow editor page coordinates drafts and publication. The engine
browser entry point provides shared input, graph, and definition validation. Draft commands live
in the existing workflows API module. Migration 0017 owns editor persistence.

## Operation 02C stabilization

- `EditorCanvas` retains measured React Flow dimensions, and `CanvasFit` computes bounds after
  every card and the viewport are ready.
- `duplicateNode` and `renameNode` in `editor-state.ts` update the definition and layout together.
  `EditorInspector` connects them to the existing document history.
- `Layout` and `ApiKeysPage` use the current workspace role to control key administration
  visibility. `ApiKeyManagement` renders the persisted revocation state and acknowledges a
  successful revoke while reloading.
- `AgentNodeExecutor` maps the final structured response and uses the validated output from a
  completed checkpoint. Test-only provider scripts under `packages/execution/test/helpers`
  and `apps/worker/test/fixtures` exercise this path.
