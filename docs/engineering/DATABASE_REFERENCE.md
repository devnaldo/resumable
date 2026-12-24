# Database Reference

- **Status:** Schema through migration 0016; Stage 15 hardened application transactions without a schema migration
- **Database:** PostgreSQL 18.7
- **Access layer:** Kysely 0.29.9 with `pg` 8.23.1
- **Package:** `packages/database`
- **API integration:** `apps/api/src/database`

This document describes the implemented database foundation, authentication/workspace tables,
workflow definitions, durable execution, model-call evidence, the Stage 9 agent journal, and the
Stage 10 budget/replay tables, and approval and operator-resolution tables. Model budgets handle
over-range reports within the existing integer and bigint columns and record saturation. The
[Audit 03 checkpoint](../stages/AUDIT_03_DISTRIBUTED_EXECUTION.md) records the verified lock order.

## PostgreSQL infrastructure

| Item           | Value                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------ |
| Image          | `postgres:18.7-alpine` pinned by digest                                                                            |
| Compose file   | `compose.yaml`                                                                                                     |
| Service        | `postgres`                                                                                                         |
| Host binding   | `127.0.0.1:${POSTGRES_PORT:-5434}`                                                                                 |
| Container port | `5432`                                                                                                             |
| Volume         | project-scoped `postgres_data` volume; default project resolves `resumable_postgres_data` at `/var/lib/postgresql` |
| Healthcheck    | `pg_isready -U $POSTGRES_USER -d $POSTGRES_DB`                                                                     |

PostgreSQL 18 uses a version-specific data directory below `/var/lib/postgresql`. Mounting the
named volume at `/var/lib/postgresql` is required for persistence; mounting the older
`/var/lib/postgresql/data` path does not persist an 18.x database correctly.

The Compose volume key is `postgres_data` with no explicit global name. Under the default project
`resumable`, Compose derives the existing physical volume `resumable_postgres_data`, so existing local
data is preserved. Distinct project names derive distinct volumes, e.g.
`audit-a_postgres_data` and `audit-b_postgres_data`. Do not run `docker compose down -v` while
migrating a development setup.

Local defaults are deliberately non-production values. A real `.env` is gitignored. Compose reads
`.env` from the repository root; the API reads `.env` from its process working directory
(`apps/api` when using package scripts).

## Configuration

| Variable                            | Required | Default | Meaning                                 |
| ----------------------------------- | -------- | ------- | --------------------------------------- |
| `DATABASE_URL`                      | yes      | none    | PostgreSQL connection URL               |
| `DATABASE_POOL_MAX`                 | no       | `10`    | Maximum pooled clients                  |
| `DATABASE_CONNECTION_TIMEOUT_MS`    | no       | `5000`  | Time to wait for a new connection       |
| `DATABASE_IDLE_TIMEOUT_MS`          | no       | `30000` | Idle client lifetime                    |
| `DATABASE_READINESS_TIMEOUT_MS`     | no       | `2000`  | Bound for the dedicated readiness probe |
| `DATABASE_READINESS_MAX_CONCURRENT` | no       | `1`     | Concurrent readiness probe admission    |

`DATABASE_URL` must use the `postgres:` or `postgresql:` protocol. Validation errors identify the
field without echoing the rejected value.

Pool sizing guidance: total connections across API replicas must stay below PostgreSQL's
`max_connections`. The default of 10 is intentionally conservative and should not be raised without
measurement.

## Local commands

```bash
# Start PostgreSQL (loopback host port 5434)
docker compose up -d postgres

# Validate the Compose model without starting containers
docker compose config --quiet

# Build the database package (required before migrations/API build)
corepack pnpm --filter @resumable/database build

# Apply all pending migrations
DATABASE_URL=postgres://resumable:resumable_local_only@127.0.0.1:5434/resumable \
  corepack pnpm --filter @resumable/database migrate:latest

# Show migration state
DATABASE_URL=... corepack pnpm --filter @resumable/database migrate:status

# Roll back one migration (manual, destructive; not used at API startup)
DATABASE_URL=... corepack pnpm --filter @resumable/database migrate:down

# Stop the container; the named volume is preserved
docker compose down
```

The migration package scripts load the repository-root `.env` when present via Node's
`--env-file-if-exists`. An explicitly set process environment variable takes precedence. The
examples above use inline URLs for clarity.

`docker compose down -v` destroys the local volume and all data. Do not run it without explicit
approval.

## Package layout

| Path                                         | Responsibility                                         |
| -------------------------------------------- | ------------------------------------------------------ |
| `src/config.ts`                              | Zod database environment schema and config mapping     |
| `src/client.ts`                              | `pg` pool + Kysely client factory and idempotent close |
| `src/readiness.ts`                           | admitted one-shot readiness client, deadlines, cleanup |
| `src/errors.ts`                              | safe error metadata and CLI formatting                 |
| `src/timeout.ts`                             | `DatabaseTimeoutError` used as the abort reason        |
| `src/types.ts`                               | Typed `Database` interface                             |
| `src/migrations/0001_create_app_metadata.ts` | Initial migration                                      |
| `src/migrations/index.ts`                    | Static migration registry                              |
| `src/migrator.ts`                            | Kysely migrator wrappers and status                    |
| `src/cli.ts`                                 | `latest`, `status`, and `down` commands                |
| `src/index.ts`                               | Public package exports                                 |

## Schema

### `app_metadata`

| Column       | Type          | Constraints               |
| ------------ | ------------- | ------------------------- |
| `key`        | `text`        | primary key               |
| `value`      | `text`        | not null                  |
| `updated_at` | `timestamptz` | not null, default `now()` |

The initial migration inserts `schema_owner = resumable`. This table is operational metadata, not a
domain model. It provides a real typed query and transaction surface without pre-empting later
workflow design.

### Authentication and workspace tables

Migration `0002_create_auth_tables` adds:

| Table                   | Columns and constraints                                                                                                                                                                   |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                 | `id uuid` PK default `gen_random_uuid()`; `email text` unique, lowercase/trimmed and 3–320 chars; `password_hash text`; `display_name text` 1–100; timestamps.                            |
| `workspaces`            | `id uuid` PK; `name text` 1–100 after trim; `created_by uuid` FK users; timestamps.                                                                                                       |
| `workspace_memberships` | PK `(workspace_id, user_id)`; FKs; `role` in `owner/member`; `user_id` index; timestamps.                                                                                                 |
| `auth_sessions`         | `id uuid` PK; `user_id` FK; unique `token_hash`; `csrf_token_hash`; `expires_at`; `revoked_at`; `last_used_at`; user/expiry indexes.                                                      |
| `api_keys`              | `id uuid` PK; workspace/creator FKs; unique `key_prefix` and `key_hash`; `scopes text[]` restricted to `workflows:read`, `workflows:write`; workspace index; `revoked_at`/`last_used_at`. |

`prevent_last_owner_removal()` is a `BEFORE UPDATE OR DELETE` trigger on `workspace_memberships`.
It locks the workspace row, counts remaining owners, and raises an exception when the operation would
leave zero owners. The API service performs the same check inside a transaction; the trigger is the
database backstop for concurrent or direct writes.

Raw session tokens and API-key secrets are never stored. Session/CSRF tokens and API keys are stored
as SHA-256 digests; password hashes are Argon2id strings.

### Workflow tables

Migration `0003_create_workflow_tables` adds the tables. Migration `0004_adjust_workflow_definition_size` raises the JSONB text-size backstop to 131,072 bytes while the engine/API limit remains 65,536.

| Table               | Columns and constraints                                                                                                                                                                                                                                       |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflows`         | `id uuid` PK; `workspace_id` FK cascade; `created_by` FK restrict; `name text` 1–100; unique `(workspace_id, name)`; `description text` ≤2000; timestamps.                                                                                                    |
| `workflow_versions` | `id uuid` PK; `workflow_id` FK cascade; `version integer > 0`; `definition jsonb` object; `definition_hash` 64 hex; unique `(workflow_id, version)`; JSON object and 131,072-byte database checks (engine limit 65,536); `created_by` FK restrict; timestamp. |

A trigger rejects direct `UPDATE`/`DELETE` of `workflow_versions`. Cascaded workflow deletion is
allowed by trigger-depth handling; direct version mutation remains blocked. Version creation locks
the workflow row, computes `max(version) + 1`, inserts, and updates the workflow timestamp inside a
transaction. The unique constraint is a concurrency backstop.

`definition_hash` is SHA-256 over canonical JSON with sorted keys. Future runs must reference the
exact immutable version ID; no run/task/lease tables exist yet.

### Execution tables

Migration `0007_create_execution_tables` adds current-state execution plus append-only history:

| Table                  | Key constraints                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `workflow_runs`        | Composite FKs to workflow/version/workspace; status check; terminal-reopen trigger; workspace/created and status indexes.                 |
| `run_idempotency_keys` | PK `(workspace_id, idempotency_key)`, request hash, FK to run.                                                                            |
| `tasks`                | Run/workspace FK, unique `(run_id, node_id)`, status/attempt checks, ready/retry partial index, current attempt FK.                       |
| `task_dependencies`    | `(task_id, depends_on_task_id)` PK, self-edge check, composite same-run/workspace FKs, parent index.                                      |
| `task_attempts`        | Task/run/workspace FK, unique `(task_id, attempt_number)`, identity `fence_token`, one-running-attempt partial unique index, lease index. |
| `execution_events`     | Run/task/attempt FKs, identity PK, payload size check, `(run_id,id)` index, append-only triggers.                                         |

Run/task terminal states cannot be reopened. Attempts cannot change state after leaving `running`.
Migration `0008_add_task_effect_safety` adds persisted executor effect safety
(pure/idempotent/non-idempotent/unknown) used by recovery to avoid retrying unsafe effects.

Migration `0010_create_execution_model_calls` adds durable LLM call evidence:
`execution_model_calls` (workspace/run/task/attempt, call key, provider/model, dispatched/succeeded/
failed/unknown status, request/response, provider request id, token usage, latency, safe error), with
composite FKs, size checks, append-only events, terminal/identity/request immutability, and dispatch
indexes.

Migration `0011_create_agent_tables` adds the durable agent journal:

| Table               | Key constraints                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent_executions`  | One per `(run_id, task_id)`; workspace/run/task FKs; bounded config/status; terminal/identity/counter triggers; unique id/run/workspace.          |
| `agent_checkpoints` | Unique `(agent_execution_id, sequence)`; bounded JSON state; append-only update/delete/truncate trigger; execution/task FKs.                      |
| `agent_tool_calls`  | Unique `call_key`; dispatching and completing attempt FKs; effect class/status checks; bounded args/result/error; terminal/identity immutability. |

`execution_model_calls.agent_execution_id` gains a composite foreign key to
`agent_executions (id, run_id, workspace_id)`. Agent checkpoints capture model responses/errors and
tool results; tool-call identity and arguments cannot change after dispatch, and terminal rows cannot
change.

Migration `0012_create_budget_tables` adds:

| Table                     | Key constraints                                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model_pricing`           | Unique `(provider, model, version)`; one active row per provider/model; non-negative integer micros; append-oriented versions.                                                     |
| `run_budgets`             | One row per run; non-negative optional token/cost/call limits; reserved/used/call counters; composite run/workspace FK.                                                            |
| `run_budget_reservations` | Unique reservation key; model/tool kind; reserved/reconciled/released/unknown status; bounded estimate/actual usage/cost; pricing FK; terminal immutability and no-delete trigger. |

Existing runs are backfilled with unlimited budget rows. Monetary values are PostgreSQL `bigint`
integer micro-units; token counters are `integer`.

Migration `0016_allow_operator_task_rearm` adds `tasks.operator_attempt_allowance` (non-negative,
default 0), changes the attempt constraint to
`attempt_count <= max_attempts + operator_attempt_allowance`, and allows `cancelled -> pending` for
operator re-arm. Event-producing transactions take the per-run advisory lock before authorization
and row locks. The database client also attaches the configured error handler to checked-out clients.

Migration `0015_create_approvals_and_resolutions` adds `human_approvals` (durable request context,
status, expiration, decider/decision reason/timestamps), append-only `human_approval_events`, and
append-only `operator_resolutions` (action, task/outcome, reason, bounded evidence, operator,
idempotency). It adds the `waiting_approval` task status/transition, owner-resolution transitions for
`needs_attention` runs and unknown tasks, and the `runs:resolve`, `approvals:read`,
`approvals:write` API-key scopes.

Migration `0014_budget_reservation_source` adds `source` (`model`/`agent_tool`/`node_tool`), `task_id`,
and `attempt_id` to budget reservations, backfills existing rows, and adds lookup indexes/FKs. It lets
standalone tool-node reservations be released on lease expiry or orphan recovery without affecting
agent-tool reservations.

Migration `0013_create_execution_replays` adds immutable `execution_replays`: workspace/source-run
composite FK, exact workflow-version FK, mode `recorded_output`, status
`succeeded`/`missing_recordings`/`diverged`/`failed`, bounded transcript (≤1 MiB), divergence JSONB,
SHA-256 digest, creator FK, and timestamps. Update/delete/truncate are rejected.

Migration `0009_harden_execution_invariants` adds `task_attempts.effect_started_at` and an immutable
per-attempt `effect_safety` class, backfills legacy running attempts conservatively as unknown
admitted effects, enforces the attempt limit (extended by migration 0016 for operator grants),
binds events to an attempt of their stated task, reorders the ready/retry index by claim order, and
replaces terminal-only triggers with full run/task transition, identity/input immutability, monotonic
attempt-count, and attempt identity/admission triggers. `effect_started_at` is immutable once set.

A partial unique index permits one live attempt per task. Execution leases/retry deadlines use
`clock_timestamp()` so a long transaction cannot accept an expired lease.

### Kysely migration tables

Kysely creates and owns:

- `kysely_migration` — applied migration names and timestamps.
- `kysely_migration_lock` — migration lock state.

Do not rename these tables after the first migration. Kysely would see a new empty migration history.

## Migration architecture

- Migrations are TypeScript modules exporting `up` and optional `down`.
- `StaticMigrationProvider` registers migrations explicitly in `src/migrations/index.ts`.
- Migration names sort alphanumerically; use zero-padded prefixes.
- Kysely creates its migration tables automatically.
- On PostgreSQL, a migration batch runs in a transaction on one pooled connection.
- Kysely uses a PostgreSQL advisory lock so concurrent migrators serialize. Other migrators wait
  and re-read state.
- `migrateToLatest()` returns `{ error, results }` and never throws. The package throws when
  `error` is present; callers must not trust partial `Success` results.
- A failed transactional batch rolls back the whole batch. With `disableTransactions`, partial DDL
  can remain; Resumable does not disable transactions by default.
- Statements such as `CREATE INDEX CONCURRENTLY` cannot run in the default transaction. They need a
  deliberate separate migration strategy.
- API startup never runs migrations. Deployment/operator execution is explicit.
- Development uses the same migration code against a local Compose database. Production must run
  migrations as a controlled deployment step before starting new API replicas.
- `down` exists for local development and controlled recovery. Production rollback is not automatic
  and may lose data when a migration drops or rewrites columns.
- Migration CLI failures log only a stable error name/code, never driver messages or connection
  strings.

## Connection lifecycle

- `createDatabase()` creates a `pg.Pool` and a `Kysely<Database>`.
- `pool.on('error')` is mandatory; an idle client error would otherwise become an uncaught
  exception.
- Kysely initializes its driver lazily. Before the first query, `db.destroy()` does nothing and
  would leave an externally supplied pool open.
- `close()` therefore calls `pool.end()` exactly once. It is idempotent through a closed flag and
  works whether or not Kysely has initialized.
- `DatabaseLifecycleService` closes readiness in `BeforeApplicationShutdown`, before Fastify
  drains active requests. It closes the application pool in `OnApplicationShutdown` after drain.
- The API starts even when PostgreSQL is unreachable because no connection is opened until the
  first query.

## Readiness

`GET /api/v1/health/ready` runs a dedicated, one-shot `pg.Client` with admission limited by
`DATABASE_READINESS_MAX_CONCURRENT`. It applies `connectionTimeoutMillis`, `statement_timeout`, a
hard outer deadline, and forced socket disposal. It does not consume the application Kysely pool.

The hard deadline uses `client.connection.stream.destroy()`. This is a version-sensitive driver
interface. `pg` 8.23.1 and `pg-pool` 3.14.0 use it for their own connection deadlines, and
`@types/pg` 8.23.1 exposes the stream. After TLS negotiation, disposal must reach the active TLS
stream. Before changing these versions, inspect stream ownership and error delivery, then rerun
silent TCP and TLS startup, post-handshake stalls, admission and pool isolation, recovery, and
in-flight HTTP shutdown. Check peer socket closure and process survival as well as response timing.

- Success: HTTP 200, `status: "ready"`, `checks` includes `{ name: "database", status: "up" }`.
- Failure/timeout/admission busy: HTTP 503, `status: "not_ready"`, database `down`.
- Error text, SQL, connection strings, and driver errors are not returned to clients.
- Liveness does not query PostgreSQL and remains available during database failure.

## Tests

`packages/database/test` uses Testcontainers with `postgres:18.7-alpine` pinned by digest (5 files,
43 tests):

- configuration defaults/readiness concurrency, invalid values, redaction, mapping, safe errors;
- connection and bounded readiness query;
- schema invariants: auth/workflow constraints, terminal/identity/admission immutability, one-running-attempt, append-only events, cross-workspace execution/agent/budget/replay FKs, JSONB rejection, migration 0009 backfill, immutable model calls/checkpoints/tool calls/budget reservations/replays;
- initial migration applied and metadata row present;
- repeated migration is a no-op;
- typed insert/select/update;
- transaction commit;
- transaction rollback;
- closed-pool query rejection;
- unreachable PostgreSQL failure;
- concurrent migrators serialize on an empty database;
- migrate down and re-apply;
- silent peer, post-handshake stall, admission, saturated-pool readiness, and probe shutdown.

`apps/api/test` uses one Testcontainers PostgreSQL instance through Vitest global setup (16 files,
84 tests):

- readiness 200 against real PostgreSQL;
- readiness 503 against an unreachable real endpoint;
- registration/login/duplicate races, Argon2id verification, session expiry/revocation/logout;
- CSRF and authentication rate limiting;
- API-key create/list/revoke, scopes, workspace binding, credential-leak sentinels;
- workspace membership authorization, cross-workspace denial, concurrent ownership changes;
- workflow metadata/version validation, concurrent version numbering, immutability, payload limits, scopes;
- run creation/idempotency, execution inspection, attempts/events, cancellation, run scopes, tenancy;
- liveness 200 during database failure;
- API shutdown cancels active readiness before HTTP drain and then closes the pool;
- malformed JSON, unsupported media type, and malformed URL framework errors;
- safe log/body sentinel checks;
- all Stage 1 regression tests.

Total workspace result: 53 files, 356 tests passed, 0 failed, 0 skipped, plus browser and packaged-stack verification. Testcontainers requires a
Docker daemon. CI sets `TESTCONTAINERS_REUSE_ENABLE=false`; the workflow has not run remotely. The
workflow uses SHA-pinned Actions, `ubuntu-24.04`, and the same digest-pinned PostgreSQL image as
Compose.

Actual Compose verification: migration `0001_create_app_metadata: Success`; status recorded an ISO
timestamp; a second `migrate:latest` reported `No migrations to execute`; readiness returned
200 → 503 → 200 across PostgreSQL stop/start; SIGTERM closed the API in 19 ms with exit 143.

## Security

- PostgreSQL binds to loopback in the repository Compose file.
- Local credentials are documented non-production defaults; real credentials belong in an ignored
  `.env` or deployment secret store.
- The API requires `DATABASE_URL`, validates its protocol, and never prints it in responses.
- Readiness logs only a generic failure message and status; connection strings and SQL are not
  returned.
- The pool limits connections and has a connection timeout to avoid unbounded waits.
- No migrations run automatically at startup.

## Known limitations

- Execution, agent, budget, replay, approval, and operator-resolution schema exists. External approval integration and archival export do not.
- One database is a shared failure domain.
- No automatic retry/backoff for readiness; each probe is independent.
- Readiness uses forced socket disposal after driver deadlines; a connection may still be closing
  briefly after a timeout, but probe clients are not returned to the application pool.
- No read replicas, partitioning, or queue tuning.
- Agent state and call evidence are bounded JSONB; very large conversations require summarization or an external state store.
- Run token counters use `integer`; extremely large lifetime token budgets are not supported.
- Standalone tool call counts count each admitted attempt; retries are not deduplicated by logical effect.
- Pricing is operator-configured and has no HTTP management API; cost is an estimate, not a billed amount.
- Replay transcripts are capped at 1 MiB; larger histories cannot be replayed.
- Approval histories are append-only and operator attestations are not provider-confirmed.
- Streams poll execution events; no LISTEN/NOTIFY fan-out.
- Operator safe resume grants one extra attempt per explicit action and re-arms only the cancelled
  descendant subgraph whose dependencies are satisfied.
- Event-producing transactions serialize per run on an advisory lock before row locks; this avoids
  commit-order/FK deadlocks but bounds per-run write concurrency.
- A cancelled approval in an unrelated parallel branch cannot be re-approved.
- Unknown agent/provider effects require operator reconciliation; no resolution API exists yet.
- No backup/restore automation.
- No PostgreSQL 19 compatibility claim.
- CI has not been executed remotely at the time of writing.
- Four moderate advisories remain in dev-only Testcontainers transitive archive dependencies;
  production dependencies audit clean. No unsafe major override was added.
- Migration concurrency is covered by a real two-migrator test; Kysely's advisory lock serializes
  the batch.
- No production migration rollout or rollback policy is implemented.

## Related documents

- [API reference](API_REFERENCE.md)
- [Request lifecycles](REQUEST_LIFECYCLES.md)
- [Testing reference](TESTING_REFERENCE.md)
- [ADR 0003: PostgreSQL and Kysely Database Foundation](../adr/0003-postgresql-kysely.md)
- [ADR 0004: Audit 01 Remediation](../adr/0004-audit-01-remediation.md)
- [ADR 0005: Authentication and Workspaces](../adr/0005-authentication-workspaces.md)
- [Stage 2 checkpoint](../stages/STAGE_02_POSTGRESQL_KYSELY.md)
- [Stage 3 checkpoint](../stages/STAGE_03_AUTH_WORKSPACES.md)
- [ADR 0006: Workflow Definitions and DAG Validation](../adr/0006-workflow-definitions-dag-validation.md)
- [ADR 0007: Durable Execution State Machines](../adr/0007-durable-execution-state-machines.md)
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
- [Deployment reference](DEPLOYMENT_REFERENCE.md)
- [Audit 05 checkpoint](../stages/AUDIT_05_APPROVALS_GITHUB_FRONTEND.md)
- [Stage 11 checkpoint](../stages/STAGE_11_APPROVALS_GITHUB.md)
- [Stage 13 checkpoint](../stages/STAGE_13_DASHBOARD.md)
- [Audit 04 checkpoint](../stages/AUDIT_04_AI_RUNTIME.md)
- [Release-audit backlog](RELEASE_AUDIT_BACKLOG.md)
- [Stage 6 checkpoint](../stages/STAGE_06_DISTRIBUTED_WORKERS.md)
- [Stage 7 checkpoint](../stages/STAGE_07_LEASES_RECOVERY.md)

## Audit 02 database guarantees

Migration 0005 validates existing workspace ownership, revokes keys without current issuer
membership, and enforces ownership at transaction end. An owner-loss check writes the workspace
row before counting owners. Concurrent snapshots either see the serialized state or fail
serialization. Parent-first workspace service locks keep the normal API path consistent. Direct
SQL writers can still encounter ordinary serialization or deadlock errors and should retry the
whole transaction. Deleting a workspace still cascades. Down restores the earlier trigger and
retains revocations.

Migration 0006 rejects ordinary UPDATE, DELETE, and TRUNCATE of versions. Cascades may remove
versions after their workflow parent is deleted. Database checks cover shape, hash format, size,
ownership, and uniqueness. Application validation covers graph semantics, correct content hashes,
and credential scope. Privileged DDL, table ownership, trigger disabling, backups, and manual
rollback remain operator responsibilities.

The 0004 rollback reinstates a 65,536-byte JSONB text constraint and can fail on existing data.
PostgreSQL rolls the failed migration back and leaves the migration applied. The API checks both the
engine compact limit and the 131,072-byte PostgreSQL text limit before publication, including
decimal expansion of exponent-form numbers.

## Visual editor persistence

Migration `0017_create_workflow_editor_tables` adds workflow drafts and separate immutable
published layout snapshots. Draft definitions are bounded to 65,536 UTF-8 bytes, a depth of 32,
and 131,072 rendered JSONB bytes. Layouts allow up to 100 keys with finite positions within
±1,000,000 and at most 16,384 rendered JSONB bytes. Legacy definitions and runs need no backfill.
Retain additive tables when rolling back binaries to preserve authoring data.
