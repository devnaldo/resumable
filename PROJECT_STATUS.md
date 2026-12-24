# Resumable Project Status

The portfolio release uses the Resumable name. The [rename and publication record](docs/engineering/DEVELOPMENT_JOURNEY.md#resumable-rename-and-public-repository) describes compatibility with earlier installations.

- **Last updated:** 2026-12-24
- **Current checkpoint:** Operation 02C — Visual builder stabilization
- **V1 checkpoint history:** Stage 17 local release candidate acceptance passed 381 automated tests, 4 development browser flows, and 34 packaged checks including 4 more browser flows.
- **Checkpoint history:** `0ef2f2c` Stage 15, `97ef804` Stage 16. Earlier commit and audit history remains below and in the engineering book.
- **Release proposal:** `v1.0.0-rc.1` for owner review.
- **Release boundary:** Local-first single host. Remote CI, public TLS, live paid providers and multi-architecture builds remain unverified.

[Stage 17 checkpoint](docs/stages/STAGE_17_RELEASE_CANDIDATE.md) · [V1 feature matrix](docs/release/FEATURE_MATRIX.md) · [Release checklist](docs/release/RELEASE_CHECKLIST.md)

## Completed in Stage 2

- Rechecked host ports and Docker containers without modifying unrelated services.
- Added a repository-scoped PostgreSQL 18.7 Compose service on loopback port `5434` with a pinned
  image digest, persistent named volume, and healthcheck.
- Created `packages/database` with Kysely 0.29.9, `pg` 8.23.1, Zod configuration, a typed database
  interface, pool factory, bounded connectivity check, explicit migrations, migration status/down
  commands, and clean pool shutdown.
- Added `apps/api/src/database` with a global Nest database module, lifecycle service, and bounded
  readiness indicator.
- Changed readiness to probe PostgreSQL, return HTTP 200 when up, HTTP 503 when down, and keep
  liveness independent.
- Added a failure/recovery smoke check: readiness 200 → stop PostgreSQL → 503 with liveness 200 →
  start PostgreSQL → 200.
- Added 20 real-PostgreSQL Testcontainers tests in `packages/database` and 7 additional API tests,
  including a database-unavailable HTTP 503 test and pool-cleanup lifecycle test.
- Added a GitHub Actions workflow definition for frozen install, Compose config validation, build,
  typecheck, and Testcontainers tests. Actions are SHA-pinned, the runner is `ubuntu-24.04`, and the
  test PostgreSQL image is digest-pinned; remote execution remains unverified.
- Added ADR 0003, the Stage 2 checkpoint, a database reference, and reconciled living documentation
  and engineering book entries.
- Stage 1 was committed as `5f26ee0` after independent internal review fixes.

## Audit 01 remediation

- Replaced shared-pool readiness with an admitted one-shot `pg.Client` using connection/statement
  deadlines, a hard socket deadline, and forced disposal; app pool saturation cannot starve it.
- Added deterministic silent-peer, post-handshake stall, admission, saturated-pool, recovery, and
  in-flight shutdown tests.
- Made `NODE_ENV=production` the default and logs metadata-only; `SafeNestLogger` excludes error
  message/cause/stack; sentinel-credential tests cover HTTP and startup logs.
- Normalized malformed JSON/media/URL errors; malformed URL now has request correlation and safe
  path; Node parser-level correlation remains out of scope.
- Uses Vitest project-scoped context without marker files; overlapping runs verified.
- Made Compose volumes project-scoped while reusing the default `resumable_postgres_data` volume.
- SHA-pinned Actions, pinned `ubuntu-24.04`, digest-pinned test images, added concurrent-migration
  coverage, and investigated dev-only advisories without unsafe overrides.

## Completed in Stage 3

- Added migrations for users, workspaces, memberships, auth sessions, and API keys with unique,
  foreign-key, role, scope, and normalized-email constraints.
- Added Argon2id password hashing with OWASP baseline parameters and dummy-hash unknown-user
  verification.
- Added opaque server-side sessions with SHA-256 token storage, expiry, revocation, logout, and
  HTTP-only cookies.
- Added session-bound CSRF double-submit protection for cookie-authenticated mutations.
- Added scoped API keys with public prefixes, hashed secrets, one-time display, listing, revocation,
  workspace binding, and current-role resolution.
- Added authentication, workspace-role, scope, and session-only guards.
- Added workspace creation, listing, details, membership add/update/remove, and last-owner
  protection with transactional row locks plus a PostgreSQL trigger.
- Added registration, login, logout, current-user, workspace, membership, and API-key endpoints.
- Added process-local login and registration rate limiting, explicit CORS allowlisting, and safe
  production cookie configuration.
- Added real PostgreSQL/HTTP tests for races, sessions, CSRF, rate limits, API keys, cross-workspace
  denial, and concurrent ownership changes.

## Completed in Stage 4

- Added `packages/engine`, a framework-independent workflow schema, graph validator, and reference
  resolver with no NestJS/HTTP/PostgreSQL imports.
- Added strict declarative node types for LLM, tool, agent, human approval, and transform nodes,
  plus inputs, retry/timeout config, and upstream output references.
- Added iterative cycle detection, deterministic topological ordering, roots/terminals, adjacency,
  ancestor checks, graph-size limits, and payload limits.
- Added `workflows` and immutable `workflow_versions` persistence with unique per-workspace names,
  unique version numbering, canonical SHA-256 hashes, JSON/size checks, and an immutability trigger.
- Added transactional concurrent version creation using a workspace workflow row lock.
- Added workflow metadata/version/validation endpoints with authentication, workspace isolation, and
  API-key scope enforcement.
- Added engine unit/property tests, database schema/concurrency tests, HTTP integration tests, and a
  branching/convergence example.

## Audit 02

- Deferred owner checks and workspace row serialization cover the last-owner invariant in PostgreSQL.
- Session and key revocation are rechecked at write boundaries. Membership loss permanently revokes
  the issuer's workspace keys.
- Rate limits preserve active buckets and admit at most four simultaneous Argon2 jobs per process.
- Workflow validation enforces compact and PostgreSQL JSONB text budgets. Version immutability is
  enforced by migration 0006. The original version numbering remains transactionally serialized.
- Independent graph reference checks, real concurrency tests, and all Audit 01 regressions passed.
  See the [Stage 4 checkpoint](docs/stages/STAGE_04_WORKFLOW_DEFINITIONS.md#audit-02-independent-acceptance).

## Completed in Stage 5

- Added execution migrations for runs, tasks, dependencies, attempts, events, and idempotency keys with terminal-state protections and composite workspace FKs.
- Added `@resumable/execution` with transactional run creation/materialization, root scheduling, dependency-aware readiness, fenced claims, completion/failure/cancellation, and append-only events.
- Added explicit run/task/attempt state machines, runtime input/output validation, safe reference resolution, and deterministic built-in executors.
- Added idempotent run creation with durable request hashes.
- Added authenticated, workspace-authorized run APIs with bounded pagination, task/attempt/event inspection, cancellation, and `runs:read`/`runs:write` API-key scopes.
- Added engine, execution-store, execution-schema, and HTTP regression tests against real PostgreSQL.

## Completed in Stage 6

- Added `apps/worker` as a separate executable with validated worker/database configuration.
- Added `WorkerRuntime` with bounded concurrency slots, `FOR UPDATE SKIP LOCKED` claims, lease renewal, exponential polling backoff/jitter, safe structured logs, and graceful signal shutdown.
- Workers execute through the shared registry/runtime with no transaction open during execution.
- Added multi-worker in-process tests and a real two-child-process worker integration test.
- Verified one attempt per task and no duplicate processing under concurrent workers.

## Completed in Stage 7

- Added retry scheduling with persisted attempt counters, exponential backoff/jitter, exhaustion, and permanent-vs-retryable handling.
- Added lease-expiry recovery/reassignment with clock_timestamp deadlines, run/attempt/task locking, and stale-completion fencing.
- Added run reconciliation for all-terminal runs and periodic worker recovery loops.
- Added unknown-outcome `needs_attention` handling with no automatic retry.
- Added executor effect-safety/idempotency-key context and at-least-once documentation.
- Added deterministic retry/recovery/cancellation/stale-completion tests and a real SIGKILL child-process crash/reassignment test.

## Audit 03 recovery

Codex's Audit 03 stopped after reporting four correctness gaps. The working tree was inspected,
partial Codex changes were preserved, and all four findings were reproduced and fixed by the
orchestrator. Audit 03 is **not** represented as independently completed; final Audit 03 acceptance
is deferred to the release audit by owner decision.

1. **Missing durable fenced admission.** Migration 0009 adds `task_attempts.effect_started_at` and an immutable per-attempt effect class;
   the admission timestamp and effect safety are persisted in a fenced transaction, and an
   `effect_admitted` event is appended before the executor runs.
2. **Cancellation could erase uncertain-effect evidence.** Admission and cancellation now share a
   run-row linearization point. Cancellation that wins before admission prevents starting; admission
   that wins is preserved. Cancellation records `unsafe_effect_in_flight` events and admitted unsafe
   attempts become `unknown_outcome`/`needs_attention` on failure, crash, or lease expiry.
3. **Normalized input budget bypass.** Validation checks the submitted payload and the normalized
   payload (including workflow defaults) against 65,536 bytes. The exact 68,015-byte reproduction is
   a regression test.
4. **JSONB-unstorable output.** Runtime validation rejects NUL, lone surrogates, non-finite numbers,
   bigint/functions/symbols/undefined, accessors, non-plain objects, excessive depth/size, and
   PostgreSQL decimal expansion. Accepted outputs are cloned before persistence.

Migration 0009 also enforces run/task transition legality, terminal immutability, immutable
identity/input, monotonic attempt counts, event-to-attempt/task binding, and a claim-ordered ready
index. See ADR 0010 and the Stage 7 checkpoint's Audit 03 section.

## Completed in Stage 8

- Added `packages/llm`: typed provider/message/tool/response contracts, provider registry, normalized errors, bounded HTTP, and OpenAI-compatible, Gemini, and deterministic mock adapters.
- Added worker-only bring-your-own-key configuration. Provider keys are never persisted, logged, or included in model-call evidence.
- Added `LlmNodeExecutor` and worker registry integration; LLM nodes use fenced effect admission before provider calls.
- Added migration 0010 `execution_model_calls` with dispatched/succeeded/failed/unknown status, request/response, provider request id, token usage, latency, and append-only events.
- Ambiguous provider outcomes become `unknown_outcome`/`needs_attention`; definitive auth/invalid-request/rate-limit errors may fail or retry safely. Dispatched calls are preserved as unknown after lease expiry.
- Added deterministic local HTTP fixture tests and mock-provider durable execution tests. No paid provider request is made.

## Completed in Stage 9

- Added `packages/agent`: durable `AgentNodeExecutor`, typed allowlisted `AgentToolRegistry`, deterministic demonstration tools, schema validation, and test-only crash fault hooks.
- Added bounded agent node configuration: provider/model, tools, system prompt, response format, iteration/model/tool/duration/context limits.
- Added migration 0011 `agent_executions`, append-only `agent_checkpoints`, and immutable `agent_tool_calls`, with terminal/counter/identity triggers and cross-workspace FKs.
- Model and tool calls are journaled through fenced attempts; every completed call and checkpoint is committed in one transaction with append-only events.
- Agents resume from the latest checkpoint. Unresolved model calls and unsafe tool calls become `unknown_outcome` and are never automatically repeated; safe tool calls may retry under stable logical identities.
- Added limit/cancellation/stale-worker/crash-resume coverage and fixed the void-completion, pending-call indexing, and cancellation-admission defects found during implementation.
- Added ADR 0012, the Stage 9 checkpoint, and release-audit backlog.

## Completed in Stage 10

- Added migration 0012 `run_budgets`, append-only `run_budget_reservations`, and versioned `model_pricing`; every run has a budget row and existing runs are backfilled as unlimited.
- Added atomic model/tool-call budget admission under a run-budget row lock, conservative byte-based token estimates, integer-micro pricing, provider-usage reconciliation, definitive release, and unknown-charge consumption.
- Added agent per-run model-call and tool-call budget enforcement.
- Added `GET .../runs/:id/budget`, `/budget/reservations`, and `GET .../runs/:id/history` with bounded, redacted model/tool/checkpoint/attempt/event/budget evidence.
- Added migration 0013 `execution_replays` and recorded-output replay APIs. Replay references the exact workflow version, uses recorded model/tool outputs, invokes no provider/tool, detects missing/divergent data, and never mutates source history.
- Added concurrent-reservation, exhaustion, pricing, duplicate reconciliation, crash recovery, agent budget, replay, redaction, immutability, and workspace-isolation tests.
- Added ADR 0013, the Stage 10 checkpoint, and updated the release-audit backlog.

## Audit 04 remediation

Audit 04 reviewed provider integration, durable agents, budgets, flight recorder, and replay. Five
material findings were fixed with regression tests:

- Provider base URLs are constrained to HTTPS (or loopback HTTP) without credentials/query/fragment,
  and redirects are refused so API keys are not forwarded.
- Provider usage is clamped to safe non-negative integers and totals cannot undercount input+output.
- Gemini parallel function responses are grouped into one user turn with matching function-call IDs.
- Standalone tool workflow nodes now consume the run tool-call budget, with source/attempt-aware
  reservation recovery; the previous bypass is closed.
- Replay detects transcript truncation and reports `missing_recordings` instead of claiming success.

The audit checkpoint is [`docs/stages/AUDIT_04_AI_RUNTIME.md`](docs/stages/AUDIT_04_AI_RUNTIME.md);
the decision is [ADR 0014](docs/adr/0014-audit-04-ai-runtime-hardening.md).

Audit 05 remediation is recorded in
[`docs/stages/AUDIT_05_APPROVALS_GITHUB_FRONTEND.md`](docs/stages/AUDIT_05_APPROVALS_GITHUB_FRONTEND.md)
and [ADR 0018](docs/adr/0018-audit-05-platform-hardening.md).

## Completed in Stage 11

- Added durable `human_approvals`/append-only events and `waiting_approval` task state. A waiting approval releases the worker slot, attempt lease, and transaction.
- Added approval list/detail/decision APIs with owner/member access, `approvals:read`/`write` API-key scopes, expiry, cancellation, idempotent decisions, and cross-workspace isolation.
- Added restricted operator resolutions (`terminate`, `confirm_failure`, `attest_task_outcome`, `resume_safe`) with owner/`runs:resolve` authorization, evidence preservation, and unsafe-resume rejection.
- Added worker-local read-only GitHub PR fetch with official REST endpoints, Link pagination, rate-limit handling, bounded diffs/files, redirect refusal, and prompt-injection boundaries.
- Added deterministic `fixture-risk` provider and `examples/workflows/github-pr-risk.json`; no paid credentials required.

## Completed in Stage 12

- Added `apps/web` with React 19.3.1, Vite 8.4.1, TypeScript 6.0.3, Tailwind 4.3.5, React Router 8.5.3, and React Flow 13.0.3.
- Implemented login/registration, workspace selection/creation, overview, workflow library/detail, read-only DAG, run creation/history/detail, approval inbox, PR-risk demo, API keys, settings/membership, and failure playground.
- Added typed API client, cookie/CSRF-safe auth context, workspace URL context, loading/error/empty states, dark-first accessible styling, and one-time secret display.
- Added component tests; production Vite build verified.

## Completed in Stage 13

- Added authenticated workspace-scoped SSE `/runs/:id/stream` with initial snapshot, durable event polling/cursor, heartbeats, reconnect, 100/20 connection bounds, slow-client cutoff, authorization revalidation, and cleanup.
- Added live DAG/task states, budget visualization, flight-recorder timeline, replay inspection, owner resolution UI, and failure-playground scenarios.
- Added Playwright browser flows and screenshots under `docs/screenshots/`.

## Completed in Audit 05

- Rejected conflicting approval idempotency-key reuse with HTTP 409 and covered same-key conflicts at store and API layers.
- Added `operator_attempt_allowance` and migration `0016`; safe resume/attestation can execute an extra attempt and re-arm eligible cancelled descendants while preserving history and dependency order.
- Fixed a real PostgreSQL advisory/row-lock deadlock in event appends by acquiring the per-run event lock before authorization and row locks; the concurrent worker stress test now passes repeatedly.
- Serialized operator-resolution idempotency and rejected reused keys with a different action/task/outcome.
- Split SSE authentication revocation from workspace authorization revocation, added a guarded 5-second recheck, bounded cursors to `bigint`, and guaranteed cleanup.
- Bounded GitHub response streaming, rejected traversal segments and credentialed pagination links, and preserved valid `.github` repository support.
- Scoped frontend state to the active workspace/run; query refresh no longer blanks data; one-time secrets and replay/approval selections are cleared on route changes.
- Attached the pool error handler to checked-out clients and serialized container-backed test files for deterministic runs.

## Completed in Stage 14

- Added `packages/sdk`: zero-runtime-dependency ESM TypeScript client with typed API contracts, API-key/workspace auth, structured errors/request IDs, timeouts/abort, secure URL/redirect policy, bounded response bodies, idempotency-aware usage, and durable SSE reconnect/cursor handling.
- Added `packages/cli`: `resumable` commands for init/doctor, workflow validation/publication/listing, run start/list/status/watch/cancel/history/budget, approval decisions, replay create/inspect, and operator resolution inspect/submit. Human/JSON output, stable exit codes, credential-file rules, sensitive-action confirmation, and Ctrl+C handling are included.
- Added `examples/sdk`: tested basic, mock-LLM, agent, approval, budget, GitHub fixture risk, and replay definitions/scripts using deterministic providers.
- Added production-oriented multi-stage API/worker/web images, non-root runtime users, unprivileged nginx same-origin proxy with SSE-safe buffering/timeouts, loopback-only web publishing, internal PostgreSQL/API/worker, persistent volume, health checks, restart policies, resource limits, and explicit migration service.
- Added `COOKIE_SECURE` and `TRUST_PROXY` configuration for loopback self-hosting and trusted reverse proxies.
- Added `.env.selfhosted.example`, deployment/configuration/SDK/CLI references, distribution diagrams, and an automated packaged-stack verifier covering migrations, quickstart, retries, budgets, GitHub fixture, approval, replay, proxy SSE, worker credential isolation, restart persistence, and repeated migration.
- Focused review hardened proxy forwarding/rate limits, blocked remote project-config API-key redirection, added secure CSRF cookie support, covered stalled response-body timeouts, mapped stream failures to exit 6, and sanitized verifier credentials.

## Not implemented yet

- Owner release review.
- External approval integrations, GitHub write-back, pricing-management UI/API, provider-invoice reconciliation, cursor history export, npm publication, and production deployment.
- Throughput/fairness benchmarks and live mid-query database reconnection.
- Automatic backup/restore, production migration rollout, read replicas, or a connection pooler.
- Metrics, tracing, and general security headers; CORS and authentication rate limiting are implemented.
- Remote CI execution.

## Verification summary

| Check                             | Result                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------- |
| Frozen-lockfile installation      | Passed                                                                                |
| Formatting                        | Passed                                                                                |
| Lint                              | Passed                                                                                |
| Database package typecheck/build  | Passed                                                                                |
| API typecheck/build               | Passed                                                                                |
| Workspace build                   | Passed; database, engine, llm, agent, and execution built before API/worker typecheck |
| Engine tests                      | 5 files, 61 passed, 0 failed, 0 skipped                                               |
| Database tests                    | 5 files, 43 passed, 0 failed, 0 skipped                                               |
| LLM tests                         | 3 files, 15 passed, 0 failed, 0 skipped                                               |
| Agent tests                       | 1 file, 7 passed, 0 failed, 0 skipped                                                 |
| Execution tests                   | 9 files, 98 passed, 0 failed, 0 skipped                                               |
| Worker tests                      | 5 files, 14 passed, 0 failed, 0 skipped                                               |
| API tests                         | 17 files, 88 passed, 0 failed, 0 skipped                                              |
| SDK tests                         | 3 files, 10 passed, 0 failed, 0 skipped                                               |
| CLI tests                         | 1 file, 10 passed, 0 failed, 0 skipped                                                |
| Web tests                         | 4 files, 10 passed, 0 failed, 0 skipped                                               |
| Browser tests                     | 4 Playwright flows passed; same flows pass against the packaged proxy when enabled    |
| Total tests                       | 53 files, 356 passed, 0 failed, 0 skipped                                             |
| Packaged self-hosted verification | 27 checks passed; build/migrate/start/quickstart/restart/cleanup                      |
| Docker Compose config             | Valid                                                                                 |
| PostgreSQL 18.7 startup           | Healthy on `127.0.0.1:5434`                                                           |
| Migration apply                   | `0001`–`0016` applied by real PostgreSQL test containers and local PostgreSQL         |
| Migration status                  | Applied timestamp recorded                                                            |
| Repeated migration                | `No migrations to execute`                                                            |
| Readiness with database           | HTTP 200, database up                                                                 |
| Readiness without database        | HTTP 503, database down                                                               |
| Liveness without database         | HTTP 200                                                                              |
| Readiness recovery                | HTTP 200 after PostgreSQL restart                                                     |
| Readiness resource cleanup        | Silent peer, post-handshake stall, admission, pool saturation, shutdown tests passed  |
| Authentication                    | Registration/login/duplicate race, Argon2id verification, expiry, logout              |
| Session/CSRF security             | HTTP-only cookie, session-bound CSRF, production `__Host-` cookie tests               |
| API keys                          | Create/list/revoke, one-time secret, scope and workspace binding                      |
| Workspace authorization           | Member/owner roles, cross-workspace denial, last-owner concurrency                    |
| Authentication rate limiting      | Repeated failures return 429; registration bucket not reset on success                |
| Workflow validation               | Cycles, self/unknown deps, bad configs, bad references, size/invalid JSON tests       |
| Deterministic graph               | Unit + property-based topological/root/terminal/adjacency tests                       |
| Immutable versions                | Unique version numbers, immutability trigger, exact retrieval, canonical hash         |
| Concurrent version creation       | Five simultaneous versions produced unique sequential numbering                       |
| Workflow workspace isolation      | Known-ID cross-workspace denial; API-key workspace/scope checks                       |
| Framework HTTP errors             | Malformed JSON 400, unsupported media 415, malformed URL 400 with correlation         |
| Safe logs                         | Sentinel credentials absent from HTTP and startup logs                                |
| Test isolation                    | Two overlapping Vitest runs passed with run-scoped contexts                           |
| Compose volume isolation          | Default volume preserved; distinct project names derive distinct volumes              |
| Concurrent migrations             | Exactly one applied migration and one migration row                                   |
| API graceful shutdown             | Exit 143 in 19 ms; port released; pool closed                                         |
| Production dependency audit       | No known vulnerabilities                                                              |
| Full audit                        | 4 moderate dev-only Testcontainers transitive findings                                |
| Leftover containers/ports         | None; ports 4000 and 5434 free                                                        |
| Engineering book JSON             | Parsed and structurally validated                                                     |
| Remote CI run                     | Not performed; no CI pass claimed                                                     |
| Codex re-audit                    | Accepted after independent experiments and the full gate                              |
| Audit 01 regression suite         | 51 tests passed; includes active HTTP shutdown regression                             |
| Approval/resolution idempotency   | Same-key conflicts return 409; concurrent decisions/resolutions serialize             |
| Operator recovery chains          | Safe resume and attestation complete multi-level cancelled descendant chains          |
| Concurrent worker deadlock        | Advisory-before-row lock order; stress test passed 10 consecutive runs                |
| SSE revocation                    | Logout/expiry/membership revocation tested with distinct codes and cleanup            |
| GitHub bounds                     | Traversal rejected, `.github` accepted, credentialed Link rejected, body bounded      |
| Frontend stale state              | Dependency clearing, route-identity guards, refresh retention, stream dedupe tested   |

## Known limitations

- At-least-once execution; exactly-once external effects are not claimed. Fencing protects database
  state, not an old worker's external call. Event-loop-blocking executors can delay heartbeats.
- Operator resolution exists for `unknown_outcome`/`needs_attention`; safe resume grants one extra attempt per explicit action and cannot reset history.
- Live mid-query database reconnection is not proven. The verified outage test covers a live worker
  surviving a PostgreSQL stop/error, a stopped worker, PostgreSQL restart, and a fresh client on the
  new mapped port.
- Queue fairness and throughput are not benchmarked. Run recovery/finalization serializes per run.
- Retry backoff is capped at 300 seconds and configured per node.
- Unknown-outcome evidence is durable and owner-resolvable. A cancelled approval in an unrelated parallel branch cannot be re-approved; terminate or start a new run.
- Durable agents, budgets, replay, approvals, React frontend, SSE, SDK, CLI, and self-hosted Compose distribution exist.
- No provider idempotency; ambiguous chargeable calls require operator reconciliation.
- No live paid provider integration test; adapters were verified against local mock HTTP fixtures and official contracts.
- No workflow editing/deletion endpoint; changes require a new immutable version.
- 100-node V1 graph limit; no large-graph benchmark.
- No email verification, password recovery, MFA, OAuth/OIDC, SSO, or hosted identity.
- Rate limiting is process-local and uses the immediate client IP; trusted-proxy behavior is not defined.
- Expired/revoked session rows are retained until a cleanup policy exists.
- No workspace deletion or explicit ownership-transfer endpoint.
- One PostgreSQL database is a shared failure domain.
- Migrations are explicit and never run at API startup. Down migration is manual and may be destructive.
- The static migration provider requires manually registering each migration.
- Readiness has no retry/backoff; each admitted probe is independent and busy probes return 503.
- No connection pooler, read replicas, partitioning, backup automation, or production migration rollout policy.
- Testcontainers requires Docker and adds test startup time.
- Four moderate dev-only advisories remain in Testcontainers' archive dependencies; production
  dependencies audit clean. No unsafe major-version override was introduced.
- `LOG_LEVEL` controls Fastify/Pino and worker events, not Nest lifecycle logs.
- API startup requires a valid `DATABASE_URL`; a reachable database is not required for startup.
- Node HTTP parser-level failures occur before request correlation and are not normalized.
- No performance, scale, or production-readiness claim is made from local smoke tests.
- CI has not run remotely.
- Hard readiness disposal uses the version-sensitive `pg.Client.connection.stream` interface.
  Rerun [transport and shutdown checks](docs/engineering/DATABASE_REFERENCE.md#readiness) on driver upgrades.

## Host environment snapshot

- WSL2, Ubuntu 24.04.3 LTS, x86_64, 16 vCPU.
- Node.js `24.23.0`, pnpm `10.34.9` through Corepack.
- Docker `29.1.3`, Docker Compose `2.40.3`.
- Ports `5432` and `5433` remain owned by unrelated PostgreSQL containers.
- Ports `6379` and `6380` remain owned by unrelated Redis containers.
- Resumable PostgreSQL uses loopback port `5434`; no unrelated container or volume was modified.
- The Resumable named volume `resumable_postgres_data` remains after `docker compose down`.

## How to verify this checkpoint

```bash
nvm use
corepack pnpm install --frozen-lockfile
corepack pnpm verify
corepack pnpm audit --prod
docker compose -f compose.yaml config --quiet
cp .env.example .env
cp apps/api/.env.example apps/api/.env
corepack pnpm db:up
corepack pnpm db:migrate
DATABASE_URL=postgres://resumable:resumable_local_only@127.0.0.1:5434/resumable \
  corepack pnpm --filter @resumable/database migrate:status
corepack pnpm build
```

Then follow the Stage 2 checkpoint's live readiness/failure/recovery smoke commands. `verify`
requires Docker because the database and API suites use real Testcontainers PostgreSQL. It runs the
build, typecheck, and all 356 Vitest tests, plus 4 Playwright browser flows.

## Recommended next checkpoint

Stages 0–14 and Audit 04/05 remediation are committed locally. No Stage 15–17 scope is approved.
The next checkpoint is the owner release review. Audit 03 acceptance and the limitations in
[`docs/engineering/RELEASE_AUDIT_BACKLOG.md`](docs/engineering/RELEASE_AUDIT_BACKLOG.md) remain
deferred to that review.

## Operation 02 — Visual workflow builder

The approved operation adds a visual authoring path over the existing immutable workflow versions.
Implementation and verification evidence is recorded in the
[development journey](docs/engineering/DEVELOPMENT_JOURNEY.md#operation-02--visual-workflow-builder).

## Operation 02C — Visual builder stabilization

The operation passed 395 repository tests and 11 distinct Chromium scenarios. It addresses
canvas restore, node editing, mobile navigation, API key presentation, and role-aware controls. The verification record tracks the simulated agent, concurrent model
calls, and publication races on a separate loopback test stack. Operation 03 owns provider
credential administration and availability information.
[Operation 02C checkpoint](docs/stages/OPERATION_02C_BUILDER_STABILIZATION.md)
