# Testing Reference

- **Scope:** Local V1 API, worker, web, database, engine, LLM, agent, execution, SDK, CLI, development browser, and packaged verification.
- **Suites:** 53 Vitest files; 4 Chrome browser flows are shared by development and packaged verification.
- **Result:** See the [Stage 17 checkpoint](../stages/STAGE_17_RELEASE_CANDIDATE.md) for fresh checkout measurements and exact counters.
- **Gate:** `npm_config_workspace_concurrency=1 corepack pnpm verify` on Node 24.23.0.
- **Packaged gate:** `RUN_PLAYWRIGHT=1 VERIFY_METRICS=1 RUN_RELIABILITY=1 corepack pnpm test:selfhosted`.

The earlier sections and stage records preserve the thresholds and assertions in place during each
checkpoint. Tests are excluded from production TypeScript builds.

## Run the development browser suite

Build from the repository root and start a Resumable development PostgreSQL service. This example
uses the loopback port and local-only credentials in `compose.yaml`. Use a dedicated development database because these tests create synthetic execution records.

```sh
corepack pnpm build
docker compose up -d postgres
export DATABASE_URL=postgres://resumable:resumable_local_only@127.0.0.1:5434/resumable
corepack pnpm db:migrate
```

Start these commands in three terminals from the repository root. Pass the same database URL to
the API and worker. The browser proxy defaults to API port 4000 and web port 5173.

```sh
NODE_ENV=development DATABASE_URL=postgres://resumable:resumable_local_only@127.0.0.1:5434/resumable node apps/api/dist/main.js
GITHUB_DEMO_FIXTURE=true DATABASE_URL=postgres://resumable:resumable_local_only@127.0.0.1:5434/resumable node apps/worker/dist/main.js
corepack pnpm --filter @resumable/web dev
```

Verify readiness and send browser artifacts to a scratch directory. The browser suite creates
synthetic accounts, workflows and runs in the selected database.

```sh
curl -fsS http://127.0.0.1:5173/api/v1/health/ready
corepack pnpm --filter @resumable/web test:e2e:install
RESUMABLE_SCREENSHOT_DIR="$PWD/.tmp/browser" corepack pnpm --filter @resumable/web test:e2e
```

The database, execution, worker, and database-backed API suites require a running Docker daemon
because they start real PostgreSQL containers.

## Strategy

The suite deliberately tests real behavior:

1. **Real Nest application instances.** No test replaces Nest's dependency injection container.
2. **Real Fastify HTTP servers.** HTTP tests call `app.listen(0, '127.0.0.1')` and use Node's global
   `fetch`; they do not mock request/response objects.
3. **The production bootstrap path.** `startTestApplication()` calls the same `createApplication()`
   used by `main.ts`, including config validation, prefix/versioning, request IDs, logging, the
   global filter, and shutdown hooks.
4. **Real configuration validation.** `ConfigModule.forRoot()` is exercised directly for the
   invalid-environment path; schema behavior is also tested at the Zod boundary.
5. **Narrow unit tests only where no framework behavior is involved.** `health.service.test.ts`
   constructs `HealthService` directly because it is pure response construction.

Nest uses explicit tokens for database providers and emitted `design:paramtypes` metadata for
class-based injection. SWC preserves that metadata in the tests.

## Test configuration

`apps/api/vitest.config.ts` at Stage 2:

```ts
import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@resumable/database': fileURLToPath(
        new URL('../../packages/database/src/index.ts', import.meta.url),
      ),
    },
  },
  plugins: [swc.vite()],
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/setup.ts'],
    globalSetup: ['./test/global-setup.ts'],
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent' },
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
```

| Setting                | Why                                                                                                  |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `swc.vite()`           | Emits legacy decorators and `design:paramtypes`; the default Vite transform does not.                |
| `resolve.alias`        | Tests execute database source while production resolves built `dist` types/runtime.                  |
| `environment: 'node'`  | The API is a Node process; no browser DOM.                                                           |
| `include`              | Only `test/**/*.test.ts`; helpers/setup are not collected as tests.                                  |
| `setupFiles`           | Loads `reflect-metadata` and the ephemeral Testcontainers URL before app modules.                    |
| `globalSetup`          | Starts one PostgreSQL container, migrates it, provides the URL to workers, and stops it in teardown. |
| `env.NODE_ENV=test`    | Uses production-safe error behavior; 5xx details are hidden.                                         |
| `env.LOG_LEVEL=silent` | Suppresses Fastify/Pino request/info logs, not Nest lifecycle logs.                                  |
| Timeouts               | 30 s tests / 120 s hooks cover container startup and migrations.                                     |

### Why SWC is required

Nest reads constructor parameter metadata emitted by TypeScript:

```ts
constructor(private readonly healthService: HealthService) {}
```

The emitted `design:paramtypes` tells Nest which provider to inject. The default Vite
transform strips types without emitting that metadata. Without SWC, Nest would fail to resolve
`HealthController`'s dependency. `unplugin-swc` reads the API `tsconfig.json`, including
`experimentalDecorators` and `emitDecoratorMetadata`, and preserves the metadata. The real HTTP
live/ready tests prove injection works end to end.

Production builds do **not** use SWC; `nest-cli.json` selects the `tsc` builder.

## Ephemeral ports and base URLs

`test/helpers/start-test-application.ts`:

```ts
export async function startTestApplication(module?: ApplicationModule): Promise<TestApplication> {
  const app = await createApplication(module);

  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();

  return { app, baseUrl };
}
```

- Port `0` asks the OS for a free loopback port.
- `app.getUrl()` returns the actual address, e.g. `http://127.0.0.1:41327`.
- Tests never assume port 4000, so they do not collide with a running development server or another
  test worker.
- Each test file that needs HTTP owns its application instance and closes it.

`PORT=0` is **not** valid in the configuration schema (the schema requires 1–65535). The test helper
passes `0` directly to Fastify, bypassing the configuration `PORT` value. These are different
settings.

## Exact test cases

### API suite — 88 tests

| File                            | Tests | Behaviors verified                                                                                                              |
| ------------------------------- | ----: | ------------------------------------------------------------------------------------------------------------------------------- |
| `auth-limits.test.ts`           |     2 | Registration/login limits, bucket preservation, bounded concurrent Argon2 admission.                                            |
| `auth.http.test.ts`             |    13 | Registration, duplicate race, passwords, expiry, CSRF/logout, rate limit, API-key lifecycle, credential leakage.                |
| `configuration.test.ts`         |     5 | API/database defaults, numeric coercion, invalid host/port/log/DB values, redaction, real ConfigModule rejection.               |
| `database.http.test.ts`         |     3 | Liveness 200 during database failure, safe readiness 503, active probe socket closure before HTTP drain.                        |
| `errors.http.test.ts`           |     4 | 404 query-string redaction, safe plain/HttpException 500s, test-only controller absent from production module.                  |
| `framework-errors.http.test.ts` |     4 | Malformed JSON, unsupported media type, malformed URL path, sentinel-safe logs.                                                 |
| `health.http.test.ts`           |     4 | Versioned liveness, database-aware readiness, server request IDs, ignored client IDs.                                           |
| `health.service.test.ts`        |     3 | Liveness metadata, readiness up/down without invented claims.                                                                   |
| `lifecycle.test.ts`             |     3 | HTTP socket closure, application shutdown probe, pool/readiness cleanup.                                                        |
| `runs.http.test.ts`             |     8 | Run creation/idempotency, normalized/deep/NUL input rejection, list shape, execution inspection, cancellation, scopes, tenancy. |
| `safe-logger.test.ts`           |     4 | Error/cause fail-closed, credential redaction, Nest init failure log.                                                           |
| `security.http.test.ts`         |     6 | CORS allowlist/preflight, invalid origins, production `__Host-` cookies, loopback cookie override.                              |
| `workflows.http.test.ts`        |    15 | Metadata CRUD, validation, cycles/config errors, exact versions, concurrent numbering, payload limits, tenancy, API-key scopes. |
| `workspaces.http.test.ts`       |     8 | Workspace CRUD, member/owner split, last owner, concurrent ownership, cross-workspace denial, key management.                   |
| `approvals.http.test.ts`        |     3 | Approval decisions/scopes/workspace isolation, same-key conflict, owner-only resolutions.                                       |
| `runs-stream.http.test.ts`      |     1 | SSE snapshot/events/reconnect/cross-workspace denial, cursor bounds, logout/expiry/membership revocation, cleanup.              |
| `sdk-cli.integration.test.ts`   |     3 | All example definitions valid; SDK publish/stream/history/budget/replay; approval continuation through SDK/CLI.                 |

### Database suite — 43 tests

| File                           | Tests | Behaviors verified                                                                                                                                                                                                                                |
| ------------------------------ | ----: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.test.ts`               |     6 | Defaults/readiness concurrency; invalid values/redaction; mapping; safe error formatting.                                                                                                                                                         |
| `database.integration.test.ts` |    10 | Real connection, migration apply/reapply, typed queries, commit/rollback, closed pool, unreachable DB, concurrent migrators, down/reapply.                                                                                                        |
| `execution-schema.test.ts`     |    13 | Terminal/identity/admission immutability, one-running-attempt, append-only events, cross-workspace FKs, task-attempt binding, JSONB rejection, migration 0009 backfill, immutable model calls/checkpoints/tool calls/budget reservations/replays. |
| `readiness.test.ts`            |     5 | Silent peer, post-handshake stall/recovery, admission full, saturated app pool, shutdown cleanup.                                                                                                                                                 |
| `schema-invariants.test.ts`    |     8 | Normalized emails, last-owner trigger, scopes, workflow/version immutability, cascade deletion, run scope check.                                                                                                                                  |

### Engine suite — 61 tests

| File                 | Tests | Behaviors verified                                                                                                                                                                                         |
| -------------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `validation.test.ts` |    41 | Valid DAGs, duplicate IDs, unknown/self dependencies, cycles, deterministic ordering, limits, configs, duplicate outputs/inputs/dependencies, references, JSON/malformed input, assertion API.             |
| `execution.test.ts`  |    13 | State transitions, runtime input/output validation (NUL/surrogate/non-JSON/depth), normalized 68,015-byte budget, reference resolution, retry delay, built-in executors, output cloning, LLM/agent config. |
| `properties.test.ts` |     5 | fast-check generated DAGs validate and topologically respect edges; generated cycles/self-dependencies never pass.                                                                                         |
| `example.test.ts`    |     1 | Committed branching/convergence example validates with expected graph metadata.                                                                                                                            |

### LLM suite — 15 tests

| File             | Tests | Behaviors verified                                                                                                                                                                                                                             |
| ---------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openai.test.ts` |     8 | Text/usage/request-id normalization, request shape, tools/structured output, auth/rate-limit/quota/server errors, malformed/oversized bodies, timeout, abort, request limits, credential redaction, safe base URLs/redirects, malformed usage. |
| `gemini.test.ts` |     4 | Contents/system instructions/tools/responseJsonSchema, function-call IDs, parallel-function-response grouping, usage/modelVersion/responseId, auth/quota/server errors.                                                                        |
| `mock.test.ts`   |     3 | Deterministic text/JSON/tool/error modes, usage/request IDs, provider registry names and duplicate/unconfigured rejection.                                                                                                                     |

The LLM suite uses real loopback HTTP fixture servers and the deterministic mock provider. It makes no paid provider request.

### Agent suite — 7 tests

| File            | Tests | Behaviors verified                                                                                                                                                                |
| --------------- | ----: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tools.test.ts` |     7 | Calculator arithmetic/safety, transform/lookup determinism, simulated side-effect modes, registry allowlisting/names, argument schema/size checks, declared output-schema checks. |

The agent suite is deterministic and performs no network or provider request.

### Execution suite — 98 tests

| File                         | Tests | Behaviors verified                                                                                                                                                                                                                                                                                                                |
| ---------------------------- | ----: | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `execution.test.ts`          |    16 | Linear/parallel/fan-in scheduling, concurrent upstream completion, invalid input, idempotency, rollback, failure, cancellation before/after admission, admission-before-executor observation, sibling closure, lease renewal, stale claims, JSONB-invalid output rejection, tenancy.                                              |
| `worker.test.ts`             |     7 | Two worker runtimes, concurrency limit, non-cooperative unsafe effect, recoverable in-flight shutdown, early stop, lost database connection.                                                                                                                                                                                      |
| `recovery.test.ts`           |    19 | Retry success/backoff/exhaustion, permanent failure, lease recovery, stale completion, concurrent recovery, cancellation evidence, unknown outcomes, original failure-code preservation, reconciliation, fresh-store durability.                                                                                                  |
| `worker-db-outage.test.ts`   |     1 | Live worker survives PostgreSQL outage, stops cleanly, fresh client reconnects after restart, durable output remains, new worker completes another run.                                                                                                                                                                           |
| `llm-execution.test.ts`      |     6 | Durable LLM admission/model-call persistence, structured mapping, definitive auth failure, ambiguous timeout, provider-not-configured, dispatched-call recovery.                                                                                                                                                                  |
| `approval-execution.test.ts` |    13 | Approval wait/restart, idempotent and conflicting decisions (including concurrent), cancellation/expiry, owner termination, evidence preservation, unsafe/terminal-agent resume rejection, concurrent resolutions, cancelled-run guard, safe-resume and attested multi-level chains.                                              |
| `agent-execution.test.ts`    |    18 | Single-step/multi-tool/repeated agents, invalid/unauthorized tools, output-schema failure, iteration/model/tool/duration/context limits, run model/tool budgets, model-admission crash, stale checkpoint writes, checkpoint resume, safe-tool retry, unsafe-tool no-repeat, cancellation after admission, stale worker rejection. |
| `budget-execution.test.ts`   |    11 | Atomic concurrent reservations, token exhaustion, pricing, exact/overage usage reconciliation, duplicate reconciliation, release, unknown charge, crash recovery, standalone tool budget/expiry.                                                                                                                                  |
| `replay.test.ts`             |     7 | Flight-recorder redaction/bounds, successful replay, missing recordings, truncation, output divergence, agent tool transcript, source immutability, workspace isolation.                                                                                                                                                          |

The execution suite uses a real PostgreSQL Testcontainer and the shared `ExecutionStore`/`TaskRunner`/`WorkerRuntime` used by API and workers.

### Worker suite — 14 tests

| File                       | Tests | Behaviors verified                                                                                                                                       |
| -------------------------- | ----: | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `config.test.ts`           |     4 | Worker ID PostgreSQL-text rejection, cross-field bounds, safe provider URLs, valid bounded settings, provider names without credential exposure.         |
| `worker-process.test.ts`   |     2 | Sequential child workers complete six-task runs with one attempt per task and exit on SIGTERM; two simultaneous workers claim distinct tasks in one run. |
| `worker-crash.test.ts`     |     1 | SIGKILL mid-run; a replacement worker recovers the expired lease, retries, preserves completed task/run outputs, and exits cleanly.                      |
| `github.test.ts`           |     6 | PR/files pagination, patch/response bounds, credential isolation, rate limits/404/redirects, traversal and `.github` validation, fixture risk.           |
| `pr-risk-workflow.test.ts` |     1 | Real PostgreSQL fetch->fixture analysis->approval->final assessment.                                                                                     |

### API/SSE, SDK, CLI, and web suites

- API: 17 files, 88 tests including approval decisions/scopes/workspace isolation, SSE revocation/cursor/reconnect, and real SDK/CLI integration.
- Web: 4 files, 10 tests for labels/text safety/DAG/auth/approval validation, stale-data clearing/refresh retention, stream dedupe/revocation, and secure/development CSRF cookie names.
- SDK: 3 files, 10 tests for URL/transport policy, bearer auth, request IDs, errors, timeout/abort, oversized bodies, redirect refusal, no mutation retry, workflow helpers, SSE cursor/reconnect/dedupe/terminal stop/auth revocation.
- CLI: 1 file, 10 tests for help/version, JSON output, init/config credential rejection, key-file permissions, unknown flags, doctor, publish/start via SDK, exit codes/redaction, sensitive confirmation, SSE watch.
- Integration: 3 API tests validate all seven example definitions, publish/stream/inspect/replay, and approval continuation through the real SDK/CLI.
- Packaged stack: `tests/selfhosted/verify.mjs` builds isolated images, runs migrations, starts the proxy stack, runs the credential-free quickstart, retry/budget/GitHub/approval/replay, proxy SSE, worker-only credentials, non-published ports, restart persistence, and no-op migration.
- Playwright: 4 flows (registration/workflow/run/replay, approval decision, PR-risk approval, one-time API key), with screenshots; optional packaged-proxy run uses `RUN_PLAYWRIGHT=1`.
- Playwright API setup uses `RESUMABLE_E2E_API_URL` (default `http://127.0.0.1:4000/api/v1`); the packaged verifier points it at the nginx proxy.

### Audit 03 regressions

| Regression                                                                         | Where                                                                                       |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Durable admission is committed before the executor runs                            | `packages/execution/test/execution.test.ts`                                                 |
| Cancellation before admission refuses to start; after admission preserves evidence | `packages/execution/test/execution.test.ts`, `apps/api/test/runs.http.test.ts`              |
| Exact 68,015-byte normalized input is rejected                                     | `packages/engine/test/execution.test.ts`                                                    |
| NUL/lone-surrogate outputs are rejected before persistence and by raw JSONB        | `packages/engine/test/execution.test.ts`, `packages/database/test/execution-schema.test.ts` |
| Non-idempotent crash/lease expiry becomes `unknown_outcome`/`needs_attention`      | `packages/execution/test/recovery.test.ts`, `packages/execution/test/worker.test.ts`        |
| Worker ID cannot carry NUL/lone surrogates into logs/text columns                  | `apps/worker/test/config.test.ts`                                                           |
| Attempt effect class is immutable after admission                                  | `packages/database/test/execution-schema.test.ts`                                           |

### Stage 8 regressions

| Regression                                                            | Where                                             |
| --------------------------------------------------------------------- | ------------------------------------------------- |
| Provider request/response normalization and credential redaction      | `packages/llm/test/*.test.ts`                     |
| Definitive provider error fails rather than becoming unknown          | `packages/execution/test/llm-execution.test.ts`   |
| Ambiguous timeout becomes `unknown_outcome`/`needs_attention`         | `packages/execution/test/llm-execution.test.ts`   |
| Dispatched model call survives as unknown evidence after lease expiry | `packages/execution/test/llm-execution.test.ts`   |
| Model-call records are immutable and terminal updates are rejected    | `packages/database/test/execution-schema.test.ts` |
| Provider names are configured without exposing keys                   | `apps/worker/test/config.test.ts`                 |

### Stage 9 regressions

| Regression                                                                | Where                                             |
| ------------------------------------------------------------------------- | ------------------------------------------------- |
| Successful `void` tool completion is not misread as a persistence failure | `packages/execution/test/agent-execution.test.ts` |
| A second tool call in one model turn is not skipped                       | `packages/execution/test/agent-execution.test.ts` |
| Stable tool identity survives checkpoint resume                           | `packages/execution/test/agent-execution.test.ts` |
| Crash after committed model response resumes without repeating it         | `packages/execution/test/agent-execution.test.ts` |
| Crash after safe-tool execution retries; unsafe tool does not repeat      | `packages/execution/test/agent-execution.test.ts` |
| Iteration/model/tool/duration/context limits terminate deterministically  | `packages/execution/test/agent-execution.test.ts` |
| Invalid/unauthorized tool calls are recorded and returned to the model    | `packages/execution/test/agent-execution.test.ts` |
| Agent checkpoints/tool calls are append-only and terminal rows immutable  | `packages/database/test/execution-schema.test.ts` |
| Worker registers the durable agent executor                               | `apps/worker/test/config.test.ts`                 |

### Audit 04 regressions

| Regression                                                                           | Where                                                                 |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Provider URLs reject credentials/query/non-loopback HTTP; redirects are not followed | `packages/llm/test/openai.test.ts`, `apps/worker/test/config.test.ts` |
| Malformed/inconsistent usage is clamped and cannot undercount input+output           | `packages/llm/test/openai.test.ts`                                    |
| Gemini parallel function responses share one user turn with IDs                      | `packages/llm/test/gemini.test.ts`                                    |
| Standalone tool nodes reserve/finalize the run tool-call budget                      | `packages/execution/test/budget-execution.test.ts`                    |
| Standalone tool reservations are released on lease expiry                            | `packages/execution/test/budget-execution.test.ts`                    |
| Model call admitted before a crash is not repeated                                   | `packages/execution/test/agent-execution.test.ts`                     |
| Stale agent checkpoint writes are rejected                                           | `packages/execution/test/agent-execution.test.ts`                     |
| Provider usage overage is recorded, not hidden                                       | `packages/execution/test/budget-execution.test.ts`                    |
| Replay truncation is reported as missing recordings                                  | `packages/execution/test/replay.test.ts`                              |

### Stage 10 regressions

| Regression                                                             | Where                                              |
| ---------------------------------------------------------------------- | -------------------------------------------------- |
| Concurrent model calls cannot overspend one run budget                 | `packages/execution/test/budget-execution.test.ts` |
| Token exhaustion rejects before provider invocation                    | `packages/execution/test/budget-execution.test.ts` |
| Monetary budgets require active versioned pricing                      | `packages/execution/test/budget-execution.test.ts` |
| Provider usage reconciles exactly in integer micros                    | `packages/execution/test/budget-execution.test.ts` |
| Duplicate reconciliation does not double count                         | `packages/execution/test/budget-execution.test.ts` |
| Definitive failure releases a reservation                              | `packages/execution/test/budget-execution.test.ts` |
| Unknown/crash charges consume a conservative estimate                  | `packages/execution/test/budget-execution.test.ts` |
| Agent model/tool call budgets enforce before invocation                | `packages/execution/test/agent-execution.test.ts`  |
| Replay makes no provider/tool calls and does not mutate source history | `packages/execution/test/replay.test.ts`           |
| Missing recordings and output divergence are reported                  | `packages/execution/test/replay.test.ts`           |
| Flight-recorder payloads are bounded and key-redacted                  | `packages/execution/test/replay.test.ts`           |
| Budget/replay rows are immutable                                       | `packages/database/test/execution-schema.test.ts`  |
| Budget, history, and replay APIs are workspace-scoped                  | `apps/api/test/runs.http.test.ts`                  |

### Stage 11–13 regressions

| Regression                                                                     | Where                                                                                        |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Approval wait releases worker slot/lease and survives restart                  | `packages/execution/test/approval-execution.test.ts`                                         |
| Concurrent/duplicate approval decisions are idempotent; conflict is rejected   | `packages/execution/test/approval-execution.test.ts`, `apps/api/test/approvals.http.test.ts` |
| Approval cancellation/expiry and owner-only operator resolution                | `packages/execution/test/approval-execution.test.ts`, `apps/api/test/approvals.http.test.ts` |
| GitHub rate limits, pagination, redirect refusal, diff bounds, token isolation | `apps/worker/test/github.test.ts`                                                            |
| Malicious repository instruction text is reported as untrusted data            | `apps/worker/test/github.test.ts`                                                            |
| Fixture PR-risk workflow runs through approval without credentials             | `apps/worker/test/pr-risk-workflow.test.ts`                                                  |
| SSE snapshot/events/cursor/reconnect and cross-workspace denial                | `apps/api/test/runs-stream.http.test.ts`                                                     |
| Browser auth/workflow/run/approval/replay/API-key flows                        | `apps/web/e2e/app.spec.ts`                                                                   |
| Same approval key with a conflicting decision returns 409                      | `packages/execution/test/approval-execution.test.ts`, `apps/api/test/approvals.http.test.ts` |
| Operator safe resume grants an attempt and completes multi-level chains        | `packages/execution/test/approval-execution.test.ts`                                         |
| Concurrent event appends preserve advisory-before-row lock ordering            | `packages/execution/test/worker.test.ts`                                                     |
| Operator resolution duplicate keys conflict after run-lock serialization       | `packages/execution/test/approval-execution.test.ts`                                         |
| SSE logout/expiry/membership revoke with distinct codes and cleanup            | `apps/api/test/runs-stream.http.test.ts`                                                     |
| GitHub traversal, `.github`, credentialed Link, and oversized body bounds      | `apps/worker/test/github.test.ts`                                                            |
| Frontend stale state, refresh retention, dedupe, and auth event routing        | `apps/web/test/hooks.test.tsx`, `apps/web/test/run-stream.test.tsx`                          |

## Teardown and isolation

| Resource                         | Cleanup mechanism                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| HTTP applications                | `afterAll` closes each app with an initialization guard; temporary apps close in `finally`.           |
| PostgreSQL pools                 | `DatabaseClient.close()` calls `pool.end()`; API `OnApplicationShutdown` invokes it.                  |
| Readiness probe                  | Dedicated `pg.Client` is closed/destroyed; `DatabaseReadinessProbe.close()` cancels in-flight probes. |
| API Testcontainers instance      | Vitest global teardown stops the container. The run context is in memory.                             |
| Database Testcontainers instance | `afterAll` closes the pool, then stops the container.                                                 |
| Environment stubs                | `vi.unstubAllEnvs()` restores each worker's environment.                                              |
| Reflection metadata              | Loaded once per worker through `test/setup.ts`.                                                       |
| Ports                            | Ephemeral host ports assigned by Docker/OS; HTTP uses OS-assigned ports.                              |
| Test-only modules                | Defined under `test/` and excluded from the production TypeScript build.                              |

### Concurrency and containers

- The API suite starts one PostgreSQL container in Vitest `globalSetup`. Each project receives its own
  URL through Vitest `provide` and workers read it through `inject`. No marker file or inherited
  path is used.
- The database suite starts its own container in `beforeAll`.
- API, execution, database, and worker Vitest projects set `fileParallelism: false` so container-backed
  files do not starve each other's timing-sensitive recovery tests. Every test still runs.
- Container and HTTP ports are ephemeral, so files do not collide.
- No test depends on a fixed host port or on Compose PostgreSQL.
- Testcontainers reuse is not enabled locally; CI sets `TESTCONTAINERS_REUSE_ENABLE=false`.

## Commands

```bash
nvm use
corepack pnpm install --frozen-lockfile

# Individual suites
corepack pnpm --filter @resumable/database test   # 5 files, 43 tests
corepack pnpm --filter @resumable/api test        # 17 files, 88 tests
corepack pnpm --filter @resumable/execution test  # 9 files, 98 tests
corepack pnpm --filter @resumable/worker test     # 5 files, 14 tests
corepack pnpm --filter @resumable/web test        # 4 files, 10 tests

# All workspace tests: 53 files, 356 tests
corepack pnpm test

# SDK, CLI, and packaged self-hosted verification
corepack pnpm --filter @resumable/sdk test
corepack pnpm --filter @resumable/cli test
corepack pnpm test:selfhosted
RUN_PLAYWRIGHT=1 corepack pnpm test:selfhosted

# Browser flows (requires local PostgreSQL/API/worker/web)
corepack pnpm --filter @resumable/web exec playwright test

# Full gate: format, lint, build, typecheck, tests
corepack pnpm verify

# Watch modes
corepack pnpm --filter @resumable/database test:watch
corepack pnpm --filter @resumable/api test:watch
```

`verify` now runs the production build before type checking and tests. It still does not run live
server smoke tests or a remote CI job.

## What the suite proves

- Real PostgreSQL connectivity, dedicated one-shot readiness, and bounded `SELECT 1`.
- Real migration execution, repeated migration behavior, status, down, and reapply.
- Typed Kysely insert/select/update.
- Transaction commit and rollback.
- Pool cleanup, including Kysely's lazy-initialization case.
- Unreachable PostgreSQL failure and API readiness 503.
- Readiness 200 with real PostgreSQL, 503 under unreachable/silent/stalled peers, liveness 200 during failure.
- HTTP 503 body contains no connection string or driver error.
- Health shapes, config validation/redaction, request IDs, safe errors, and Stage 1 regressions.
- Framework parser/URL normalization and stable error codes.
- Argon2id registration/login, duplicate registration races, expiry, logout, CSRF, rate limiting.
- API-key lifecycle, scope enforcement, workspace binding, and revocation.
- Workspace membership authorization, cross-workspace denial, concurrent ownership changes, last-owner protection.
- Production cookie attributes and explicit CORS behavior.
- Sentinel credentials absent from HTTP bodies and captured logs, including nested causes.
- Run-scoped test contexts and overlapping-run isolation.
- Concurrent migration serialization.
- Workflow schema/graph validation, deterministic ordering, cycle/reference rejection, limits.
- Immutable workflow versions, concurrent version numbering, canonical hashes, exact retrieval.
- Workflow workspace isolation and API-key scope enforcement.
- Durable run/task/attempt state machines, idempotent creation, scheduling, cancellation, event atomicity.
- Provider-agnostic OpenAI-compatible/Gemini/mock adapters, structured outputs, tool-call normalization, usage, request IDs, and safe errors.
- Durable model-call admission/evidence and conservative ambiguous-outcome handling.
- Durable multi-step agent checkpoints, tool allowlisting, limits, crash resume, and unsafe-effect gating.
- Concurrency-safe run budgets, exact integer cost accounting, redacted flight-recorder history, and recorded-output replay without provider/tool invocation.
- Fenced duplicate/stale completion rejection and cross-workspace execution relationships.
- Multi-worker concurrent claims, concurrency limits, fan-in, graceful shutdown, and separate child processes.
- Lease expiry recovery, fenced stale-completion rejection, retry backoff/exhaustion, cancellation, unknown outcomes, and real crash recovery.
- Durable fenced admission before executor invocation and append-only `effect_admitted` evidence.
- Cancellation-before/after-admission races and `unsafe_effect_in_flight` evidence.
- Normalized input budgets and PostgreSQL JSONB-compatible runtime values.
- Nest dependency injection under SWC and application shutdown hooks.

## What the suite does not prove

| Not covered                              | Why / status                                                                           |
| ---------------------------------------- | -------------------------------------------------------------------------------------- |
| PostgreSQL 19 compatibility              | Pinned/tested on PostgreSQL 18.7; 19 is not claimed.                                   |
| Production migration rollout             | No deployment pipeline or remote CI run.                                               |
| Long-running transaction/query behavior  | No load test; readiness has deterministic silent-peer and post-handshake stall tests.  |
| Backup/restore and failover              | Operational procedures not implemented.                                                |
| Connection-pool behavior under load      | No benchmark or load test.                                                             |
| Development-mode exception exposure      | Suite runs with `NODE_ENV=test`; development behavior is documented but not automated. |
| `LOG_LEVEL` runtime behavior             | Manual smoke evidence, not Vitest.                                                     |
| Post-send 5xx logging                    | Code-order review; no dedicated post-send failure test.                                |
| CORS/auth security headers               | CORS and auth are tested; general security headers are not implemented.                |
| Distributed authentication rate limiting | Limiter is process-local; no shared-store test.                                        |
| Email verification, recovery, MFA, SSO   | Deferred.                                                                              |
| Coverage thresholds                      | No coverage target.                                                                    |
| Remote CI                                | Workflow is defined but has not run.                                                   |
| Live mid-query DB reconnect              | Outage test stops the container, stops the worker, restarts, and uses a fresh client.  |
| Unknown-outcome operator resolution      | No operator API/UI exists.                                                             |
| Queue throughput/fairness                | No benchmark or fairness test.                                                         |
| Event-loop-blocking executors            | No worker-thread isolation; heartbeats can be delayed.                                 |
| Live paid provider calls                 | No paid request is made; adapters use local fixtures and official contracts.           |
| Provider idempotency                     | Chat Completions and Gemini generateContent document no idempotency key.               |
| Node HTTP parser-level failures          | No request ID exists; normalization/correlation is out of scope.                       |

## Testcontainers — implemented

```mermaid
flowchart LR
    API["API global setup"] --> TC1["PostgreSQL container<br/>random port"]
    TC1 --> MIG["run real migrations"]
    MIG --> CONTEXT["Vitest project context"]
    CONTEXT --> WORKERS["API test workers"]
    DB["Database suite"] --> TC2["Second PostgreSQL container<br/>random port"]
    TC2 --> DBT["migration/query/transaction tests"]
```

Requirements and behavior:

- Docker daemon must be available locally and in CI.
- Image: `postgres:18.7-alpine` pinned by digest.
- Default Testcontainers PostgreSQL wait strategy plus the image healthcheck.
- Containers stop in teardown; Ryuk cleans leaked containers if a process crashes.
- The API suite uses one container to avoid per-file startup cost.
- Database and API suites use real PostgreSQL, not SQLite or a mock.

The GitHub Actions workflow sets `TESTCONTAINERS_REUSE_ENABLE=false`. It has not been executed
remotely; no CI pass is claimed.

## Related documents

- [Database reference](DATABASE_REFERENCE.md)
- [Development journey](DEVELOPMENT_JOURNEY.md)
- [API reference](API_REFERENCE.md)
- [Request lifecycles](REQUEST_LIFECYCLES.md)
- [Codebase map](CODEBASE_MAP.md)
- [Stage 1 checkpoint](../stages/STAGE_01_NESTJS_BACKEND.md)
- [Stage 2 checkpoint](../stages/STAGE_02_POSTGRESQL_KYSELY.md)
- [ADR 0002: HTTP API Runtime Foundation](../adr/0002-api-runtime-foundation.md)
- [ADR 0003: PostgreSQL and Kysely Database Foundation](../adr/0003-postgresql-kysely.md)
- [ADR 0004: Audit 01 Remediation](../adr/0004-audit-01-remediation.md)
- [ADR 0005: Authentication and Workspaces](../adr/0005-authentication-workspaces.md)
- [ADR 0006: Workflow Definitions and DAG Validation](../adr/0006-workflow-definitions-dag-validation.md)
- [Stage 3 checkpoint](../stages/STAGE_03_AUTH_WORKSPACES.md)
- [Stage 4 checkpoint](../stages/STAGE_04_WORKFLOW_DEFINITIONS.md)
- [ADR 0007: Durable Execution State Machines](../adr/0007-durable-execution-state-machines.md)
- [Stage 5 checkpoint](../stages/STAGE_05_DURABLE_EXECUTION.md)
- [ADR 0008: Distributed Workers and PostgreSQL Queue](../adr/0008-distributed-workers-postgres-queue.md)
- [Stage 6 checkpoint](../stages/STAGE_06_DISTRIBUTED_WORKERS.md)
- [ADR 0009: Leases, Fencing, Retries, and Recovery](../adr/0009-leases-fencing-retries-recovery.md)
- [ADR 0010: Executor Admission and Data Boundaries](../adr/0010-executor-admission-and-data-boundaries.md)
- [ADR 0011: Provider-Agnostic LLM Execution](../adr/0011-provider-agnostic-llm-execution.md)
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
- [Audit 04 checkpoint](../stages/AUDIT_04_AI_RUNTIME.md)
- [Release-audit backlog](RELEASE_AUDIT_BACKLOG.md)
- [Stage 8 checkpoint](../stages/STAGE_08_LLM_PROVIDERS.md)
- [Stage 7 checkpoint](../stages/STAGE_07_LEASES_RECOVERY.md)

## Audit 03 regression coverage

- Durable admission is observed from inside a regression executor; `effect_admitted` is append-only.
- Cancellation before admission refuses to execute; admission before cancellation records
  `unsafe_effect_in_flight` and preserves completion or unknown-outcome evidence.
- An exact 68,015-byte normalized input is rejected after defaults; the API rejects deep, NUL, and
  unknown-field inputs without echoing values.
- NUL and lone-surrogate outputs are rejected before persistence; raw PostgreSQL probes confirm
  JSONB error codes `22P05`/`22P02`.
- Non-idempotent failure/crash/lease expiry becomes `unknown_outcome`/`needs_attention`; the original
  failure code is preserved.
- Worker IDs with NUL/lone surrogates are rejected before reaching PostgreSQL text or logs.
- Migration 0009 enforces terminal/identity/admission immutability, transition legality, event
  binding, attempt bounds, and conservative legacy-running-attempt backfill.

## Audit 02 regression coverage

- Database tests cover commit-time ownership, atomic handoff, user and workspace cascades,
  concurrent owner losses under read committed and repeatable read, and immutable version
  truncation rejection. Migration 0004 rollback refuses a fixture above the earlier JSONB
  text ceiling and preserves the data and migration record.
- API tests cover auth budget capacity, bearer/session precedence, transaction-time session
  revocation, key removal and rejoin, tenant path binding, safe Unicode validation,
  JSONB text expansion, and canonical hash stability after a database round trip.
- Engine tests compare 150 DAGs with independent lexicographic and ancestor references.
  A 100-node case checks the high bits of the ancestor masks. Output-reference checks
  guarantee structural ancestry and declarations. Runtime output-value validation awaits execution.

## Operation 02 tests

Editor state and inspector coverage lives in `apps/web/test/editor-state.test.ts` and
`apps/web/test/editor-inspector.test.tsx`. Workflow HTTP tests exercise browser-session access,
workspace isolation, concurrency, immutable layouts and hash compatibility. The database
integration and execution-schema suites cover migration and baseline execution schema.

## Operation 02C regressions

- `editor-stabilization.spec.ts` reopens, reloads, and fits empty, saved, and 100-node drafts
  at desktop and mobile widths, then saves, publishes, and executes a renamed and duplicated
  graph.
- `workspace-permissions.spec.ts` verifies owner and member UI independently and exercises
  authentication before and after revocation and direct member authorization denials.
- `workflow-publication.spec.ts` races API publication against an editor, holds an independent
  unsaved edit through conflict, and intercepts a committed response to verify retry.
- `runtime-acceptance.spec.ts` requires `RESUMABLE_OP02C_FIXTURE=1` and the isolated test worker.
  Use `--headed` and `RESUMABLE_OP02C_HEADED=1` for 300 ms slow motion. The test records video
  and attaches actual model-call intervals. Never point the fixture worker at an existing
  application database.
- `agent-execution.test.ts` checks the business agent's tool arguments, accumulated context,
  durable checkpoint order, reconciled reservations, and replay. The recovery case interrupts
  after a committed model response and resumes from the journal.
