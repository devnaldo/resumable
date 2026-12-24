# ADR 0004: Audit 01 Remediation — Bounded Readiness and Safe Error Boundary

- **Status:** Accepted
- **Date:** 2026-12-07
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Audit 01 remediation (Stage 2)

## Context

An independent Codex audit found that the Stage 2 implementation passed its 34-test suite while
leaving two material P1 classes unresolved:

1. Readiness returned an HTTP deadline but did not prove socket, connection, waiter, or shutdown
   cleanup. The shared Kysely pool probe could saturate or strand application connections.
2. `NODE_ENV` omitted defaulted to development, and arbitrary exception objects/messages/causes/
   stacks could enter production logs.

Four P2 areas covered framework-level HTTP errors, shared test context, global Compose volumes, and
CI/tag reproducibility. Additional requirements covered dependency advisories and concurrent
migrations.

## Decisions

### 1. Use a dedicated, admitted, one-shot pg readiness client

Readiness does not use the application Kysely pool. `DatabaseReadinessProbe` creates one `pg.Client`
per admitted probe with:

- `DATABASE_READINESS_MAX_CONCURRENT` admission (default 1; busy probes return a safe 503);
- `connectionTimeoutMillis` for TCP/TLS/startup/auth;
- `statement_timeout` for server execution;
- a hard outer deadline that destroys the socket for post-handshake stalls;
- a post-connect `error` listener;
- deterministic cleanup that attempts `client.end()` and then destroys
  `client.connection.stream` because `end()` can wait indefinitely on a silent peer;
- `DatabaseReadinessProbe.close()` for in-flight shutdown cancellation.

The application pool remains independent and keeps its `pool.on('error')` handler. `main.ts` arms a
5-second unref'd shutdown deadline as a last-resort process bound.

Using `connection.stream` is narrow and justified by the installed pg source and types: `@types/pg`
exposes `Client.connection`/`Connection.stream`, and pg-pool uses the same property for its own
connection deadline. A public-API-only solution cannot bound a silent peer.

Rejected: Promise.race alone, Kysely AbortSignal/cancel-query as the primary path, `query_timeout`
alone, awaiting `client.end()` on silent peers, and using the shared app pool.

### 2. Make production-safe errors the default and logs metadata-only

- `NODE_ENV` defaults to `production`; `.env.example` opts into development locally.
- The HTTP filter logs `errorName`, `errorCode`, status, method, pathname, and request ID only.
- `SafeNestLogger` never serializes Error message/cause/stack; it reduces errors to metadata and
  redacts credential-like strings in lifecycle messages.
- Startup failure, database pool, and migration CLI logging use safe metadata.
- HTTP error bodies include stable `code` values (`HTTP_<status>` / `INTERNAL_ERROR`).

Rejected: logging whole exception objects, relying on message redaction, or defaulting to
development when `NODE_ENV` is omitted.

### 3. Normalize framework errors where correlation is possible

- Routed/parser errors continue through Nest's `APP_FILTER`; Fastify `FST_ERR_*` causes receive
  stable safe messages/codes.
- Malformed URL targets use Fastify's documented `frameworkErrors` hook and receive `x-request-id`,
  pathname-only `path`, and the standard envelope.
- Node HTTP parser failures occur before a Fastify request ID exists. Universal correlation is not
  claimed; this boundary is documented.

Rejected: replacing Fastify's error handler after Nest init (warning/override risk) and claiming
correlation for parser-level failures.

### 4. Use run-scoped test context

Each Vitest run gets `.tmp/resumable-vitest-<uuid>/database.json`, communicated via
`RESUMABLE_TEST_CONTEXT_FILE`. Global setup removes it on success, failure, or teardown. Overlapping
runs receive different URLs. The independent re-audit superseded the file transport with Vitest
project-scoped `provide` and worker `inject`, so an inherited environment override cannot alter
run isolation.

### 5. Make Compose volumes project-scoped without deleting data

Remove the explicit global volume name and use key `postgres_data`. Under default project
`resumable`, the derived physical volume remains `resumable_postgres_data`, preserving existing data;
other projects derive distinct volumes. No reset or automatic migration is performed.

### 6. Pin CI and test images

- Actions are pinned to verified commit SHAs and `ubuntu-24.04`.
- Testcontainers uses the same digest-pinned PostgreSQL image as Compose.
- `contents: read` is preserved.
- Remote execution is not claimed.

### 7. Document dev-only advisories without unsafe overrides

Testcontainers 12.2.2 is the latest release and carries four moderate dev-only archive/glob/minimatch
advisories with no compatible fixed release. Production audit is clean. No semver-major override is
introduced merely to silence them.

### 8. Test concurrent migrators

A real two-migrator test creates an empty database and runs `migrateToLatest` concurrently, proving
one successful migration and one `kysely_migration` row. Destructive down remains manual.

## Consequences

### Positive

- HTTP deadlines correlate with actual socket/connection disposal for readiness.
- Readiness cannot exhaust the application pool; busy probes fail fast.
- Silent peers and post-handshake stalls are deterministic regression tests.
- Production logs and responses are safe by default, including omitted `NODE_ENV`.
- Malformed URL errors gain request correlation and lose raw input reflection.
- Overlapping test runs are isolated; Compose projects no longer share volumes.
- CI inputs and test images are reproducible.
- Concurrent migration serialization is verified.

### Negative and limiting

- Readiness opens a dedicated connection per probe; admission/timing must be sized for probe load.
- Using `connection.stream` is a version-sensitive escape hatch.
- Node parser-level failures cannot be correlated.
- The shutdown deadline can force exit if a lower-level cleanup hangs.
- Testcontainers advisories remain dev-only.
- No remote CI run exists yet.
- See the Stage 2 checkpoint for independent acceptance evidence.

## Rejected alternatives

- Shared-pool readiness with Promise.timeout only.
- Kysely cancel-query as a resource-cleanup guarantee.
- `query_timeout` as the sole bound.
- Logging whole exception objects.
- Defaulting `NODE_ENV` to development.
- Shared test marker files.
- Global explicit Compose volume names.
- Moving action tags and mutable test image tags.
- Unsafe Testcontainers dependency overrides.

## Follow-up

- Rerun transport and shutdown regressions on driver upgrades.
- Production migration rollout/backup policy.
- CI remote verification.
- Real workload sizing of readiness probes.
- Revisit Testcontainers when an upstream fixed release lands.
