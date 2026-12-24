# Stage 2 — PostgreSQL and Kysely Database Foundation

- **Date:** 2026-12-07
- **Status:** Implemented, verified, and independently accepted after Audit 01
- **Owner:** Kartik Mohan
- **Next checkpoint:** Stage 3 — authentication and workflow definitions
- **Stage 1 commit:** `5f26ee0 feat(api): establish NestJS HTTP runtime foundation`

## Objective

Add the first durable state boundary to Resumable: repository-scoped PostgreSQL, a framework-independent typed database package, explicit migrations, safe connection-pool lifecycle, database-aware readiness, and real PostgreSQL integration tests.

No authentication, workflow, execution, worker, budget, approval, frontend, CLI, or SDK functionality is implemented.

## Scope

### In scope

- PostgreSQL 18.7 Compose service on loopback host port 5434.
- `packages/database` with Kysely, `pg`, Zod configuration, typed schema, pool lifecycle, migrations, and connectivity checks.
- NestJS database module, pool shutdown, readiness 200/503, and liveness independence.
- Testcontainers PostgreSQL tests for database and API behavior.
- Compose config validation and a GitHub Actions workflow definition.
- ADR, checkpoint, living references, and engineering book updates.

### Out of scope

- Authentication, authorization, workflow definitions, execution engine, workers, checkpoints, leases, retries, budgets, replay, approvals, frontend, CLI, and SDK.
- Prisma, Redis, another queue, or additional infrastructure.
- Automatic migrations during API startup.
- Schema changes beyond the minimal operational `app_metadata` table.
- A remote CI run.

## Infrastructure

`compose.yaml` defines one service:

| Item           | Value                                                                                          |
| -------------- | ---------------------------------------------------------------------------------------------- |
| Image          | `postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71` |
| Host binding   | `127.0.0.1:${POSTGRES_PORT:-5434}`                                                             |
| Container port | `5432`                                                                                         |
| Volume         | `resumable_postgres_data` mounted at `/var/lib/postgresql`                                     |
| Healthcheck    | `pg_isready -U $POSTGRES_USER -d $POSTGRES_DB`                                                 |
| Restart policy | `unless-stopped`                                                                               |

PostgreSQL 18 uses a version-specific data directory below `/var/lib/postgresql`; mounting the older `/var/lib/postgresql/data` path would not persist this version correctly.

Port 5434 was rechecked before startup and is used. Ports 5432 and 5433 remain owned by unrelated projects. No unrelated container, network, or volume was modified or removed.

Local credentials are non-production defaults in `.env.example`. A real `.env` is gitignored. Compose reads `.env` from the repository root; API package scripts read `.env` from `apps/api`.

## Compatibility verification

| Component                  | Version       | Finding                                                                |
| -------------------------- | ------------- | ---------------------------------------------------------------------- |
| PostgreSQL                 | `18.7-alpine` | Supported stable minor; image present locally and started successfully |
| Kysely                     | `0.29.9`      | ESM-only, Node >=22, TypeScript 6 compatible, no runtime dependencies  |
| pg                         | `8.23.1`      | Node >=16, ESM export condition, pool driver                           |
| @types/pg                  | `8.23.1`      | Matching type definitions                                              |
| testcontainers             | `12.2.2`      | Node >=22.22; real PostgreSQL container worked                         |
| @testcontainers/postgresql | `12.2.2`      | PostgreSQL module; depends on testcontainers `^12.2.2`                 |

Kysely 0.29.9's own upstream test setup pins `pg@8.23.1` and `@types/pg@8.23.1`. PostgreSQL 19.0 was released recently and was not adopted for an infrastructure-only checkpoint.

## Database package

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
```

Key responsibilities:

- `config.ts`: Zod schema for `DATABASE_URL`, pool max, connection/idle timeouts, readiness timeout, and readiness concurrency. Validates that the URL is PostgreSQL, has a host, and has a database path. Errors identify fields without echoing values.
- `client.ts`: creates `pg.Pool` and `Kysely<Database>`, attaches an idle-error handler, and exposes idempotent `close()`.
- `readiness.ts`: admitted one-shot `pg.Client` readiness check with driver deadlines and forced socket disposal.
- `migrator.ts`: Kysely `Migrator` wrappers that throw on `error` and expose latest/down/status.
- `migrations/index.ts`: explicit `StaticMigrationProvider`.
- `cli.ts`: manual `latest`, `status`, and `down` commands.
- `types.ts`: typed `Database` and `app_metadata` table.

The package imports no NestJS code.

### Pool cleanup correction

Kysely initializes its driver lazily. If no query has run, `db.destroy()` does nothing because the driver has no pool yet. An early implementation called only `db.destroy()`, so an unused pool survived application shutdown; the API lifecycle test exposed this. The factory now owns the pool and `close()` calls `pool.end()` exactly once. This closes initialized and uninitialized pools. The regression is covered by database and API lifecycle tests.

## Schema and migrations

Initial migration `0001_create_app_metadata` creates:

| Column       | Type          | Constraints               |
| ------------ | ------------- | ------------------------- |
| `key`        | `text`        | primary key               |
| `value`      | `text`        | not null                  |
| `updated_at` | `timestamptz` | not null, default `now()` |

It inserts `schema_owner = resumable`. This is operational metadata, not a domain model. It provides a real typed query and transaction surface without pre-empting workflow or authentication schemas.

Kysely creates `kysely_migration` and `kysely_migration_lock`. Migrations run through a static provider; adding a migration requires adding its import to `src/migrations/index.ts`. This is deterministic under ESM/NodeNext.

Actual Compose migration output:

```text
Up 0001_create_app_metadata: Success
0001_create_app_metadata: 2026-12-07T17:47:22.695Z
No migrations to execute.
```

Migration safety:

- Kysely runs a migration batch in a PostgreSQL transaction and uses an advisory lock to serialize concurrent migrators.
- `migrateToLatest()` never throws; the package throws when the returned `error` is present.
- API startup does not run migrations.
- `migrate:down` is a manual command. Production rollback is not automatic and may lose data.
- Statements that cannot run in a transaction need a separate deliberate strategy.
- Development and production use the same migration code; production execution should be a controlled deployment step.

## API integration

New API files:

```text
apps/api/src/database/
├── database.constants.ts
├── database-health.indicator.ts
├── database-lifecycle.service.ts
└── database.module.ts
```

- `DatabaseModule.forRoot()` is global and reads validated configuration through `ConfigService`.
- `DATABASE_CLIENT` provides the Kysely client and pool.
- `DatabaseLifecycleService` implements `OnApplicationShutdown` and closes the pool.
- `DatabaseHealthIndicator` runs the bounded readiness query and catches failures without exposing driver details.
- `HealthService.getReadiness()` returns `ready` or `not_ready` with a database check.
- `HealthController` sets HTTP 503 on `not_ready` with a passthrough Fastify reply; it does not throw through the exception filter.
- Liveness remains independent and returns 200 during database failure.

API environment schema extends the database schema, so startup requires a valid `DATABASE_URL` and validates pool settings. The pool is lazy: a valid but unreachable database does not prevent the HTTP server from starting.

Actual readiness responses:

```json
{
  "status": "ready",
  "service": "resumable-api",
  "timestamp": "2026-12-07T17:47:33.892Z",
  "uptimeSeconds": 1,
  "checks": [{ "name": "database", "status": "up", "latencyMs": 33 }]
}
```

```json
{
  "status": "not_ready",
  "service": "resumable-api",
  "timestamp": "2026-12-07T17:47:35.602Z",
  "uptimeSeconds": 3,
  "checks": [{ "name": "database", "status": "down", "latencyMs": 5 }]
}
```

The failure body contains no connection string, SQL, or driver error. Liveness returned 200 during the same failure.

## Failure and recovery verification

With the compiled API running against Compose PostgreSQL:

1. PostgreSQL healthy: readiness `200`, database up.
2. PostgreSQL stopped: readiness `503`, database down, liveness `200`.
3. PostgreSQL restarted and healthy: readiness recovered to `200`, database up.
4. SIGTERM: process exited in 19 ms with code 143; HTTP port released; pool closed.

## Tests

| Package             | Files  | Tests  | Result                         |
| ------------------- | ------ | ------ | ------------------------------ |
| `packages/database` | 3      | 20     | 21 passed, 0 failed, 0 skipped |
| `apps/api`          | 8      | 28     | 29 passed, 0 failed, 0 skipped |
| **Total**           | **11** | **50** | **50 passed**                  |

Database tests use a real digest-pinned `postgres:18.7-alpine` Testcontainers instance:

- configuration defaults/readiness concurrency, invalid values, redaction, and safe errors;
- dedicated readiness connection and admission;
- initial migration and metadata row;
- repeated migration is a no-op;
- typed insert/select/update;
- transaction commit;
- transaction rollback;
- closed-pool query rejection;
- unreachable PostgreSQL failure;
- concurrent migrators;
- silent peer, post-handshake stall, saturated pool, recovery, and shutdown;
- migration down and reapply.

API tests use one Testcontainers PostgreSQL instance through Vitest global setup:

- real database-aware readiness 200;
- HTTP 503 with a safe body when PostgreSQL is unreachable;
- liveness 200 during database failure;
- pool and readiness-probe cleanup on API shutdown;
- malformed JSON, unsupported media type, malformed URL, and sentinel log/body checks;
- all Stage 1 regression tests.

Global setup provides the ephemeral connection URL through Vitest project context and stops the
container in teardown.

## Commands executed

```bash
nvm use
corepack pnpm install
corepack pnpm --filter @resumable/database build
corepack pnpm --filter @resumable/database typecheck
corepack pnpm --filter @resumable/database test
corepack pnpm --filter @resumable/api typecheck
corepack pnpm --filter @resumable/api build
corepack pnpm --filter @resumable/api test
corepack pnpm format
corepack pnpm lint
corepack pnpm build
corepack pnpm verify
corepack pnpm audit --prod
corepack pnpm audit
docker compose -f compose.yaml config --quiet
docker compose up -d postgres
docker compose ps
DATABASE_URL=... corepack pnpm --filter @resumable/database migrate:latest
DATABASE_URL=... corepack pnpm --filter @resumable/database migrate:status
DATABASE_URL=... corepack pnpm --filter @resumable/database migrate:latest  # idempotence
DATABASE_URL=... NODE_ENV=production HOST=127.0.0.1 PORT=4000 node dist/main.js
curl .../api/v1/health/live
curl .../api/v1/health/ready
docker compose stop postgres
curl .../api/v1/health/ready   # 503
curl .../api/v1/health/live    # 200
docker compose start postgres
curl .../api/v1/health/ready   # 200
kill -TERM <api-pid>
docker compose down
```

The database package migration scripts load the repository-root `.env` via
`--env-file-if-exists`; explicit process environment variables still take precedence.

## Verification results

| Check                            | Result                                          |
| -------------------------------- | ----------------------------------------------- |
| Frozen install                   | Passed                                          |
| Database package typecheck/build | Passed                                          |
| API typecheck/build              | Passed                                          |
| Workspace build                  | Passed; database built before API               |
| Formatting                       | Passed                                          |
| ESLint                           | Passed                                          |
| Database tests                   | 21 passed                                       |
| API tests                        | 29 passed                                       |
| Total tests                      | 50 passed, 0 failed, 0 skipped                  |
| Compose config validation        | Passed                                          |
| PostgreSQL startup               | Healthy on `127.0.0.1:5434`                     |
| Migration apply/status/re-run    | Passed; second run no-op                        |
| Readiness with database          | 200                                             |
| Readiness without database       | 503                                             |
| Liveness without database        | 200                                             |
| Readiness recovery               | 200 after PostgreSQL restart                    |
| Graceful API shutdown            | Exit 143 in 19 ms; port released; pool closed   |
| Production audit                 | No known vulnerabilities                        |
| Full audit                       | 4 moderate dev-only findings via Testcontainers |
| Leftover containers/ports        | None; ports 4000/5434 free                      |
| CI executed remotely             | Not run; workflow is defined only               |
| Independent Stage 2 review       | Completed; no high; medium/low findings fixed   |

## Problems and resolutions

1. **Kysely lazy initialization left a pool open.** `db.destroy()` did nothing before the first query, so an API that never touched the database leaked its pool. Fixed by making `pool.end()` the authoritative idempotent cleanup; database and API lifecycle tests now prove closed pools reject queries.
2. **Initial copy created `packages/` contents without the `database` directory.** Detected by pnpm's workspace package lookup error. Corrected the directory layout before installation.
3. **API typecheck raced the database build in a parallel command.** The first run could not resolve `@resumable/database` types before `dist/index.d.ts` existed. The build-then-typecheck sequence is now used; root verification builds before typechecking.
4. **Strict Node environment index-signature access.** `process.env.DATABASE_URL` in test setup required bracket access under `noPropertyAccessFromIndexSignature`.
5. **pnpm ignored optional native build scripts** for `cpu-features`, `protobufjs`, and `ssh2` from Testcontainers dependencies. The installed test path works; no global build approval or override was added.
6. **Full audit reports four moderate dev-only Testcontainers transitive advisories.** Production audit is clean. No unsafe major-version override was introduced; the risk is documented and should be revisited when Testcontainers updates its archive dependencies.

## Security

- PostgreSQL binds to loopback in the repository Compose file.
- Local credentials are non-production defaults; real credentials stay in an ignored `.env` or deployment secret store.
- `DATABASE_URL` is validated and never returned in HTTP responses.
- Readiness failure bodies contain only check name/status/latency.
- Database health logs a generic warning; pool errors log only safe error-name/code metadata.
- API startup does not run DDL.
- Pool size and timeouts are bounded and configurable.
- The API and database are not production-hardened; no TLS, backup automation, or production migration rollout policy exists.

## Independent Stage 2 review

A delegated read-only review found **no high-severity code defect**. It identified one medium
onboarding issue and three low-risk improvements:

1. **Medium: migration quick-start could fail without an exported `DATABASE_URL`.** The review
   observed package scripts reading only process environment. Fixed by running migration scripts
   with Node `--env-file-if-exists=../../.env`; the documented root `.env` workflow now works, and
   explicit process environment still takes precedence. Verified with
   `pnpm --filter @resumable/database migrate:status`.
2. **Low: `CODEBASE_MAP.md` was stale** about `verify` including the build, current Vitest
   timeouts, database env variables, and scripts. Corrected.
3. **Low: test containers used an exact tag while the ADR implied digest pinning everywhere.**
   Compose remains digest-pinned; the ADR now states that Testcontainers uses the exact
   `18.7-alpine` tag.
4. **Low: readiness timeout did not cancel the underlying `pg` query.** Audit 01 replaced the
   shared-pool AbortSignal approach with a dedicated admitted `pg.Client`, hard deadlines, and
   forced socket disposal. See the Audit 01 remediation section below.

No unrelated refactor was performed.

## Audit 01 remediation

The independent Codex audit was accepted as authoritative. Both P1 and all P2 areas were remediated:

### P1 readiness/resource lifecycle

Pre-fix reproduction: a silent-peer probe returned a `DatabaseTimeoutError` in 252 ms, but a
connection was still open after 750 ms and pg emitted a background `driver.acquireConnection`
failure. A response deadline did not release resources.

The shared Kysely pool probe was replaced with a dedicated one-shot `pg.Client`:

- admission limited by `DATABASE_READINESS_MAX_CONCURRENT` (default 1); busy probes return a safe 503;
- `connectionTimeoutMillis` covers TCP/TLS/startup/auth;
- `statement_timeout` bounds server execution;
- a hard outer deadline destroys the socket for post-handshake stalls;
- `client.on('error')` prevents uncaught idle/client errors;
- cleanup destroys `client.connection.stream` instead of awaiting a potentially infinite
  `client.end()`;
- `DatabaseReadinessProbe.close()` cancels in-flight probes;
- app Kysely pool is not used for readiness, so saturation cannot starve it;
- `main.ts` arms a 5-second unref'd last-resort shutdown deadline.

Regression tests cover silent peer, post-handshake stall via TCP proxy, admission, saturated pool,
recovery, and in-flight shutdown. No Promise-only timeout is claimed as cleanup.

### P1 production errors and credentials

- `NODE_ENV` now defaults to `production`; `.env.example` opts into development locally.
- The exception filter logs only `errorName`, `errorCode`, status, method, pathname, and request ID.
- `SafeNestLogger` reduces Error objects to metadata and never serializes message/cause/stack.
- String lifecycle logs redact connection strings, passwords, tokens, and Bearer values.
- Startup failures use `SafeNestLogger`; main logs only a stable classification.
- Database pool and migration CLI errors use safe metadata.
- Error bodies include stable `code` values (`HTTP_<status>` / `INTERNAL_ERROR`).

Tests inject sentinel credentials into exception messages, nested causes, HTTP logs/bodies, and a
real Nest initialization failure; none appear in output.

### P2 framework errors

Malformed JSON and unsupported media types are normalized through the Nest filter using stable
messages/codes. Malformed URL targets use Fastify `frameworkErrors`, now returning `x-request-id`,
pathname-only `path`, and the standard envelope. Node HTTP parser failures occur before a Fastify
request ID exists; universal correlation is explicitly not claimed. Tests cover 400 malformed JSON,
415 media type, 400 malformed URL, and sentinel logs.

### P2 test isolation

The shared `.tmp` URL marker was replaced with a per-run
`.tmp/resumable-vitest-<uuid>/database.json` context passed through
`RESUMABLE_TEST_CONTEXT_FILE`. Global setup removes it on success, failure, or teardown. Two
overlapping Vitest processes passed with distinct contexts. Lifecycle assertions now require a
successful query, the exact pool-ended error, ECONNREFUSED, and readiness-probe closure.

### P2 Compose isolation

The volume is now project-scoped (`postgres_data` without an explicit global `name`). The default
project `resumable` still resolves the existing `resumable_postgres_data` volume, so local data is
preserved. `audit-a` and `audit-b` projects resolve distinct volumes. No volume was deleted or reset.

### P2 CI reproducibility

- Actions pinned to verified commit SHAs: checkout `11d5960...` v4.4.0, pnpm/action-setup
  `fc06bc1...` v4.4.0, setup-node `49933ea...` v4.4.0.
- Runner pinned to `ubuntu-24.04`.
- Testcontainers uses the same digest-pinned PostgreSQL image as Compose.
- `contents: read` preserved; remote CI still unverified.

### Advisories and migration concurrency

- Scoped `@nestjs/cli>minimatch` override retained.
- Testcontainers 12.2.2 is latest; four moderate dev-only archive/glob/minimatch advisories remain.
  Production audit is clean; no unsafe major override was added.
- A real two-migrator test proves exactly one successful migration and one `kysely_migration` row on
  an empty database. Destructive down remains operator-controlled.

### Why 34 tests missed these defects

The original suite never held a silent peer, stalled after handshake, saturated the shared pool,
flooded admission, inspected sockets after a deadline, captured logs with nested causes, exercised
malformed URLs/media, overlapped two test runs, checked Compose under two project names, or ran two
migrators concurrently. Those gaps are now explicit regression tests.

### Remediation verification

Database suite: 3 files, 21 tests. API suite: 8 files, 29 tests. Total: 11 files, 50 passed, 0 failed,
0 skipped. Readiness 200/503/200 recovery remains verified. The Codex re-audit is still pending.

## Independent Audit 01 acceptance

- Reproduced silent TCP startup, stalled TLS negotiation, post-handshake stalls, and saturated
  pool behavior using a separate loopback fixture. Probe sockets closed on time and no app pool
  waiters accumulated. Admission, later recovery, and process survival were verified.
- Fixed shutdown ordering so Nest cancels active readiness before Fastify drains requests.
  A compiled API with a 10-second probe budget returned 503, closed the peer socket and pool,
  and exited on SIGTERM in 25 ms.
- Restricted logged diagnostic codes and configuration fields to known values and added safe
  handling for Fastify error serialization and Nest startup exceptions. Verified safe 500 and
  startup/migration failures with synthetic secret sentinels, plus correlated framework 400.
- Replaced the disk marker with Vitest project context. Overlapping lifecycle runs passed 3
  tests each. Confirmed the default Compose volume, project-specific volumes, Action SHAs, and
  shared image digest. Two PostgreSQL advisory lock waiters serialized into one migration and
  one no-op.
- Frozen offline installation, Compose configuration validation, and `corepack pnpm verify`
  passed with Node 24.23.0 and pnpm 10.34.9. The final gate ran 21 database tests and 30 API
  tests across 11 files, with zero failures and zero skips. Remote CI remains unverified.

See the [development journey](../engineering/DEVELOPMENT_JOURNEY.md#audit-01-independent-acceptance)
for the independent experiments and the [database reference](../engineering/DATABASE_REFERENCE.md#readiness)
for driver-upgrade regression requirements.

## Known limitations

- No authentication, workflows, execution, workers, budgets, approvals, frontend, CLI, or SDK.
- One PostgreSQL database remains a shared failure domain.
- Migration down is manual and may be destructive.
- Static migration registration must be updated for every migration.
- No automatic retry/backoff for readiness; each probe is independent.
- No read replicas, partitioning, connection pooler, or queue tuning.
- Testcontainers adds Docker and startup-time requirements to tests.
- Four moderate advisories remain in dev-only Testcontainers transitive dependencies; production dependencies audit clean.
- CI has not been executed remotely.
- Node HTTP parser-level failures cannot be correlated.
- The 5-second shutdown deadline is a last-resort bound, not cleanup proof.
- Hard readiness disposal depends on the driver connection stream. Upgrades require the
  [transport and shutdown checks](../engineering/DATABASE_REFERENCE.md#readiness).

## Recommended next checkpoint

Stage 3 covers authentication and workflow definitions. It has not started.

1. Define the authentication/authorization model and persistence.
2. Add workflow definition schema and versioning.
3. Add validated workflow API boundaries.
4. Keep execution-engine semantics for the following checkpoint.
5. Preserve the database readiness and migration discipline established here.
