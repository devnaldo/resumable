# ADR 0003: PostgreSQL and Kysely Database Foundation

- **Status:** Accepted
- **Date:** 2026-12-07
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 2
- **Audit 01 remediation:** See [ADR 0004](0004-audit-01-remediation.md) for the dedicated readiness
  probe, project-scoped volume, digest/SHA pins, and concurrent-migration coverage.

## Context

Stage 1 established an HTTP API with no persistence. Stage 2 must add the first durable state
boundary without implementing authentication, workflow definitions, or execution semantics that
belong to later checkpoints.

The database foundation must be framework-independent, strictly typed, testable against real
PostgreSQL, safe when the database is unavailable, and explicit about migrations and connection
lifecycle.

## Decisions

### 1. Use PostgreSQL 18.7

PostgreSQL is the state store and initial task-queue candidate recorded in ADR 0001. Compose and
Testcontainers use `postgres:18.7-alpine` pinned to the same multi-architecture digest. PostgreSQL
18.7 is the current minor of a supported major; PostgreSQL 19.0 is too new to adopt for an
infrastructure-only checkpoint.

Local Docker Compose binds the service to `127.0.0.1:5434`, uses a named volume mounted at
`/var/lib/postgresql` for PostgreSQL 18's version-specific data layout, and has a `pg_isready`
healthcheck. The local password is a documented non-production default; real credentials stay
outside version control.

### 2. Use Kysely with `pg`, not an ORM

Kysely provides typed SQL construction without a large runtime or hidden query behavior. The
`pg` driver supplies the PostgreSQL connection pool. Kysely 0.29.9 is ESM-only and compatible with
TypeScript 6; `pg` 8.23.1 and `@types/pg` 8.23.1 are the verified matching pair.

Prisma, Drizzle, TypeORM, and a hand-written query layer were rejected for this checkpoint:
Prisma introduces a separate schema/generation model, Drizzle adds a second query abstraction, and
an ORM hides SQL and migration behavior that Resumable needs to understand and test. A repository
layer can be introduced later if domain complexity justifies it.

### 3. Keep the database package independent of NestJS

`packages/database` owns configuration parsing, pool creation, typed database interfaces, migration
execution, and connectivity checks. It imports no NestJS code. The API adapts the package through a
Nest module and lifecycle provider.

This preserves the architecture rule that infrastructure and execution concerns remain testable
without HTTP or NestJS.

### 4. Start the API without requiring a reachable database

`DATABASE_URL` is required and validated, but the `pg` pool opens connections lazily. An
unreachable PostgreSQL instance therefore does not prevent the HTTP process from starting.
Liveness remains independent. Readiness performs a bounded `SELECT 1`, returns HTTP 200 when it
succeeds, and returns HTTP 503 with a safe `checks` body when it fails. Connection strings and
driver messages are never returned to clients.

### 5. Do not run migrations during API startup

Migrations are explicit commands. API startup never executes DDL. This prevents an accidental
schema change or destructive rollback from being coupled to process start and avoids multiple
replicas racing to migrate during deployment.

On PostgreSQL, Kysely's migrator uses a transaction for a migration batch and an advisory lock to
serialize concurrent migrators. Kysely reports errors in its result object rather than throwing; the
package converts any `error` into a thrown error so callers cannot accidentally report success.

### 6. Use a static migration provider

The package uses an explicit `StaticMigrationProvider` rather than scanning a folder at runtime.
Adding a migration requires adding its import to `src/migrations/index.ts`. This keeps ESM/NodeNext
resolution deterministic, works identically from compiled output and Vitest, and avoids a dynamic
file-import path that differs between source and build.

### 7. Create only operational metadata initially

The first migration creates `app_metadata`, a small key/value table used to establish a real typed
query surface and migration baseline. Authentication, workflow, execution, budget, and approval
tables are deliberately deferred. The migration is the minimum needed to prove DDL, typed queries,
transactions, and migration state without pre-empting later domain design.

### 8. Use Testcontainers for PostgreSQL tests

Database and API integration tests start real PostgreSQL containers. SQLite and mocked drivers are
not substituted. Containers use random host ports, run the same migration code as production, and
are stopped in teardown. The API suite uses one container across its test files through Vitest
global setup; the database package starts its own container.

### 9. Add CI with Testcontainers

A GitHub Actions workflow runs Node 24.23.0, pnpm 10.34.9, frozen installation, Compose
configuration validation, build, typecheck, and all tests on Ubuntu with Docker available.
Testcontainers reuse is disabled in CI. The workflow has not been executed remotely in this
checkpoint and no CI pass is claimed.

## Consequences

### Positive

- Durable PostgreSQL access with explicit SQL and typed results.
- The execution engine remains independent of NestJS and HTTP.
- The API can stay live while the database is unavailable and accurately reports readiness.
- Migrations are explicit, transactional on PostgreSQL, and concurrency-safe through Kysely's
  advisory lock.
- Tests exercise real PostgreSQL behavior, including transactions and pool shutdown.
- Local infrastructure is loopback-bound and uses a persistent named volume.

Verified result: 13 database tests and 21 API tests pass (34 total). Compose migration apply,
status, and idempotence pass. Readiness returned 200, 503 when PostgreSQL stopped, and 200 after
restart; liveness stayed 200. SIGTERM released the pool and HTTP port in 19 ms.

### Negative and limiting

- The API requires a valid `DATABASE_URL` even though connectivity is lazy.
- Readiness can report 503 until an operator starts or recovers PostgreSQL.
- A single database remains a shared failure domain.
- The static migration provider requires manually registering each migration.
- Kysely exposes SQL and requires deliberate typing rather than generated models.
- Testcontainers requires a Docker daemon and increases test startup time.
- The initial `app_metadata` table is operational only; no workflow schema exists.

## Rejected alternatives

- **Prisma:** heavy generation/runtime model and less direct SQL control.
- **Drizzle:** second query abstraction; Kysely already provides typed SQL.
- **TypeORM:** active-record/data-mapper behavior and migration semantics are less explicit.
- **SQLite for tests:** does not verify PostgreSQL-specific behavior, locking, or types.
- **Mocked database tests:** cannot prove transactions, pool lifecycle, or migration behavior.
- **Automatic migrations at API startup:** couples deployment/startup to DDL and complicates
  multi-replica rollouts.
- **Floating `postgres:latest`:** not reproducible.
- **Redis or another queue:** no measured requirement; PostgreSQL remains the initial state store.

## Follow-up decisions

- Workflow, run, step, checkpoint, lease, and approval schemas.
- Authentication and authorization tables.
- Migration rollout policy for production.
- Query/transaction conventions for the execution engine.
- Observability and database metrics.
- Backup, restore, and upgrade procedures.
