# Research Log

- **Scope:** Historical source, library, platform and release decisions through Stage 17.
- **Snapshot:** 2026-12-10.
- **Status:** Audit 03 accepted in Stage 15. Remote CI still requires an actual GitHub run.
- **Rule:** This log records questions, findings, and sources. It does not turn a plausible claim
  into a verified result. The decisive evidence for compatibility was package metadata
  (`npm view`), local builds, tests, and smoke checks.

> **Stage boundary:** Stage 2 research and verification are included. CI execution remains
> unverified because the workflow has not run remotely.

## How to read this log

| Status     | Meaning                                                                         |
| ---------- | ------------------------------------------------------------------------------- |
| `verified` | A command, test, build, or smoke check produced the stated result.              |
| `accepted` | The decision is recorded and in use, even if not independently re-tested today. |
| `rejected` | The alternative was considered and not selected.                                |
| `deferred` | The question is intentionally postponed to a later checkpoint.                  |
| `planned`  | Approved direction with no implementation.                                      |

Official documentation entry points are listed because they framed the questions. Where a page is
generic (for example, a documentation home page), it is cited as an entry point rather than as proof
of a specific version's behavior. Version-specific behavior was verified against the installed
packages and the repository tests.

## Chronology

### R-01 — Which Node.js and package-manager versions are safe to pin? (Stage 0)

**Question:** The host had Node `24.4.1`, no pnpm, and Corepack `0.33.0`. Which versions could be
pinned reproducibly without modifying unrelated projects?

**Findings:**

- Node `24.23.0` was available, its checksum matched, and it was the latest patch on the Node 24 LTS
  line.
- NestJS requires Node >= 20, so Node 24 is within range.
- Node 24 remains supported until April 2028. Node 26 is the active LTS line; moving to it is a
  future decision.
- Corepack `0.33.0` could not run the cached pnpm `12.26.0` because it expects `bin/pnpm.cjs`, while
  newer pnpm releases use a different launcher layout.
- pnpm `10.34.9` was the newest line compatible with the approved setup and could be invoked through
  Corepack.
- After the Node upgrade, Corepack `0.36.0` existed, but the conservative pnpm pin was retained to
  avoid an unverified package-manager major jump.

**Decision:** Node `24.23.0` through nvm; pnpm `10.34.9` through Corepack; no global install.

**Rejected:** Global pnpm install; pnpm 11/12 through the incompatible original Corepack; defaulting
the host to Node 26.

**References considered:**

- Node.js releases: <https://nodejs.org/en/about/previous-releases>
- Node.js ESM documentation: <https://nodejs.org/api/esm.html>
- pnpm installation and Corepack: <https://pnpm.io/installation#using-corepack>
- pnpm workspaces: <https://pnpm.io/workspaces>

### R-02 — Can TypeScript 6 compile this stack, and what breaks? (Stage 0)

**Question:** TypeScript `6.0.3` was a candidate. Is it compatible with the NestJS 12 CLI and
TypeScript ESLint, and does it preserve Nest decorator metadata?

**Findings:**

- The NestJS 12 CLI depends on TypeScript `~6.0.2`, so `6.0.3` is inside the framework's own range.
- `typescript-eslint@8.74.0` supports TypeScript `>=4.8.4 <6.1.0`.
- A temporary NestJS 12 fixture under `/tmp/opencode/resumable-tscheck` compiled with
  `experimentalDecorators` and `emitDecoratorMetadata` and emitted `design:paramtypes`.
- A deliberate strictness violation failed with `TS18048`, proving `strict` was active.
- TypeScript 6 required an explicit `rootDir` when `outDir` was used.
- TypeScript 6 did not automatically discover `@types/node` in the fixture; `"types": ["node"]` was
  required, matching NestJS 12's generated configuration.

**Decision:** TypeScript `6.0.3`; strict shared base; application-level `rootDir`, `outDir`,
`types`, and decorator settings.

**Rejected:** A TypeScript 5.x fallback was prepared conceptually but not needed.

**References considered:**

- TypeScript module reference (NodeNext): <https://www.typescriptlang.org/docs/handbook/modules/reference.html>
- TypeScript `tsconfig` reference: <https://www.typescriptlang.org/tsconfig>
- NestJS first steps: <https://docs.nestjs.com/first-steps>

### R-03 — What architecture should the MVP target? (Stage 0)

**Question:** Should Resumable adopt an existing workflow platform, a separate queue, or a
microservice/Kubernetes architecture before the MVP?

**Findings and decision:** ADR 0001 selected a modular monolith with separate API and worker
processes, PostgreSQL as initial state store and task queue, and execution algorithms outside
NestJS/HTTP. The system must not claim exactly-once external effects. Self-hosting is a first-class
feature.

**Rejected:**

- Temporal or another workflow platform — would hide the durable-execution engineering the project
  is meant to demonstrate.
- Redis/BullMQ as the first queue — a second stateful system before PostgreSQL limits are measured.
- Kafka — operationally heavy for the MVP.
- Microservices — extra deployment/debugging complexity without a demonstrated boundary.
- Kubernetes-first — conflicts with a simple self-hosted release.
- Hosted credential storage — a security/trust burden outside initial scope.
- Exactly-once external effects — not honestly achievable with arbitrary external systems.

**References considered:** ADR 0001; PostgreSQL documentation <https://www.postgresql.org/docs/>.

### R-04 — Is NestJS 12 compatible with the Fastify adapter and Fastify 5.12.8? (Stage 1)

**Question:** NestJS 12, `@nestjs/platform-fastify` 12, and Fastify 5 are separate packages. Do
their module formats, engines, and peers line up?

**Findings:**

- `@nestjs/common` and `@nestjs/core` 12.6.3 are ESM packages, require Node >= 20, and declare RxJS 7
  and reflect-metadata peers that the workspace satisfies.
- `@nestjs/platform-fastify` 12.6.3 peers with NestJS 12 and pins `fastify@5.12.8` exactly.
- Fastify `5.12.8` was therefore declared directly at the adapter's pinned version.
- Nest's Express adapter was not required; Fastify supplies routing, JSON handling, and request
  logging through Pino.

**Decision:** NestJS 12.6.3 + official Fastify adapter + Fastify 5.12.8.

**Rejected:** Express adapter (unnecessary middleware overhead, no Express-specific requirement);
standalone Fastify (would require building module/DI/lifecycle/testing conventions that later stages
need).

**References considered:**

- NestJS documentation: <https://docs.nestjs.com/>
- NestJS Fastify adapter: <https://docs.nestjs.com/techniques/performance>
- Fastify server reference: <https://fastify.dev/docs/latest/Reference/Server/>
- npm registry metadata: <https://registry.npmjs.org/>

### R-05 — What does ESM/NodeNext require in source and output? (Stage 1)

**Question:** NestJS 12 is ESM and the root is ESM. How should imports, `package.json`, and
TypeScript resolution be configured?

**Findings:**

- The API declares `"type": "module"`.
- `module` and `moduleResolution` are `NodeNext`.
- Relative source imports use `.js` specifiers even though the files are `.ts`; Node's runtime
  resolution expects the emitted extension.
- The Nest CLI built ESM output; `dist/main.js` imports `./bootstrap.js`.
- Compiled output contains `__decorate` and `__metadata` calls, including `design:paramtypes` for
  `HealthController`.
- `reflect-metadata` must load before decorated modules are evaluated. It is imported by `main.ts`,
  `bootstrap.ts`, and `test/setup.ts`.

**Decision:** Native ESM with NodeNext and explicit `.js` relative imports.

**Rejected:** A CommonJS-first layout; no concrete incompatibility justified it.

**References considered:**

- TypeScript modules reference: <https://www.typescriptlang.org/docs/handbook/modules/reference.html>
- Node.js ESM: <https://nodejs.org/api/esm.html>
- Node.js packages (`"type"`): <https://nodejs.org/api/packages.html>

### R-06 — Does `@nestjs/config` 12 support async `forRoot()` and Zod? (Stage 1)

**Question:** Can `ConfigModule.forRoot()` validate with a Zod schema, and does its asynchronous
module import work in NestJS 12?

**Findings:**

- `@nestjs/config` 12.1.1 peers with NestJS 11 or 12.
- It supports Standard Schema through `validationSchema`.
- Zod 4.6.7 implements Standard Schema and is accepted.
- `forRoot()` is asynchronous in v12. NestJS 12's module scanner resolves promise-valued module
  imports, so `imports: [ConfigModule.forRoot(...)]` works.
- Application startup exercised the path; invalid configuration rejection was verified separately.
- Process environment variables override `.env`; package scripts run with `apps/api` as cwd, so they
  load `apps/api/.env`.
- The schema defaults `HOST=127.0.0.1`, `PORT=4000`, `LOG_LEVEL=info`, and (after Audit 01)
  `NODE_ENV=production`; the Stage 1 default was `development`.

**Decision:** Zod Standard Schema with `ConfigModule.forRoot({ isGlobal: true, cache: true,
validationSchema })`.

**Rejected:** Joi (valid, but would add a second validation abstraction; Zod already provides typed
inference and Standard Schema).

**References considered:**

- NestJS configuration: <https://docs.nestjs.com/techniques/configuration>
- NestJS configuration schema validation: <https://docs.nestjs.com/techniques/configuration#schema-validation>
- Zod: <https://zod.dev/>
- Standard Schema: <https://standardschema.dev/>

### R-07 — Why can't Vitest's default transform run Nest tests? (Stage 1)

**Question:** Vitest is fast, but does its default transform preserve the constructor metadata Nest
needs?

**Findings:**

- Vitest's default esbuild transform does not emit `design:paramtypes`.
- Nest constructor injection would fail unless DI were bypassed with explicit tokens.
- `unplugin-swc` 2.0.0 with `@swc/core` 1.16.30 reads the API `tsconfig.json` and emits legacy
  decorators plus decorator metadata.
- Real HTTP tests resolve `HealthService` through constructor injection, proving metadata survived
  the transform.
- `tsx` was not used for development because its esbuild transform has the same metadata limitation.
- pnpm reported that `@swc/core`'s install script was ignored. The prebuilt platform binding still
  loaded and transformed the suite; no global configuration or build-script approval was added.

**Decision:** `unplugin-swc` + `@swc/core` for Vitest only.

**Rejected:** Vitest default transform; `tsx` for development; explicit `@Inject()` tokens to dodge
the metadata gap; a custom transformer (unnecessary after SWC worked).

**References considered:**

- Vitest config: <https://vitest.dev/config/>
- Vitest guide: <https://vitest.dev/guide/>
- SWC compilation: <https://swc.rs/docs/configuration/compilation>
- `unplugin-swc`: <https://www.npmjs.com/package/unplugin-swc>
- NestJS SWC recipe: <https://docs.nestjs.com/recipes/swc>

### R-08 — Should SWC build production code too? (Stage 1)

**Question:** If SWC works for tests, should it also replace the Nest CLI TypeScript builder?

**Findings:**

- `nest-cli.json` explicitly selects the `tsc` builder.
- `nest build` uses `tsconfig.build.json`, includes only `src`, and excludes tests and Vitest config.
- The TypeScript build was verified to emit ESM and decorator metadata.
- Using two compilers adds a compatibility surface, but each has a clear job: `tsc` for production
  and development builds, SWC for test transformation.

**Decision:** Nest CLI `tsc` for development/production; SWC only for Vitest.

**Rejected:** SWC as the production builder in this checkpoint. Slower `tsc` output is acceptable at
this scale, and one production compiler reduces build behaviors that need independent verification.

**References considered:** Nest CLI overview <https://docs.nestjs.com/cli/overview>; TypeScript
compiler options <https://www.typescriptlang.org/tsconfig>.

### R-09 — How should request IDs and request logs behave? (Stage 1)

**Question:** Should clients supply correlation IDs, and what should Fastify log by default?

**Findings:**

- Fastify supports `genReqId` and `requestIdHeader`.
- `genReqId: () => randomUUID()` gives every request a server UUID v4.
- `requestIdHeader: false` ignores a client-supplied `x-request-id`, preventing correlation spoofing.
- An `onRequest` hook writes `request.id` to the response header.
- A custom request serializer logs method, pathname, host, remote address, and remote port, and
  strips query strings.
- Pino adds `reqId`; bodies, cookies, authorization headers, and arbitrary headers are not logged.
- Fastify owns HTTP request logging; Nest lifecycle logs remain separate. `LOG_LEVEL` controls the
  Fastify/Pino logger, not Nest's logger.

**Decision:** Server-generated UUIDs, ignored client IDs, query-stripped request logging.

**Rejected:** Trusting client request IDs (spoofing/collisions); logging full URLs (query-string
secrets); logging headers/bodies by default.

**References considered:**

- Fastify server (`genReqId`, `requestIdHeader`): <https://fastify.dev/docs/latest/Reference/Server/>
- Fastify logging: <https://fastify.dev/docs/latest/Reference/Logging/>
- Node `crypto.randomUUID`: <https://nodejs.org/api/crypto.html#cryptorandomuuidoptions>
- NestJS logger: <https://docs.nestjs.com/techniques/logger>

### R-10 — How should errors be shaped and sanitized? (Stage 1)

**Question:** Nest's default error response is not the desired contract. How can one global filter
preserve status codes while hiding internals and avoiding double responses?

**Findings:**

- A global `@Catch()` filter receives all exceptions.
- `HttpException.getStatus()` preserves Nest status codes; unknown exceptions map to 500.
- Node's `http.STATUS_CODES` provides standard titles such as `Not Found` and
  `Internal Server Error`.
- Outside development, every 5xx response must force a standard title and generic message,
  regardless of whether the exception is a plain `Error` or an `HttpException`.
- A `reply.sent` / `reply.raw.headersSent` check prevents a second response.
- 5xx errors must be logged **before** that check so post-send failures are visible.
- Query strings must be removed from `path`, the default 404 message, and log `url`.
- Development intentionally exposes exception messages; stack traces are never returned.

**Decision:** One global `AllExceptionsFilter` with a fixed envelope and 5xx sanitization.

**Rejected:** Framework-default error bodies; exposing stack traces in production; trusting
`HttpException` messages for 5xx; artificial message rewriting without tests.

**References considered:**

- NestJS exception filters: <https://docs.nestjs.com/exception-filters>
- Node HTTP status codes: <https://nodejs.org/api/http.html#httpstatus_codes>
- Fastify reply: <https://fastify.dev/docs/latest/Reference/Reply/>

### R-11 — What does graceful shutdown actually guarantee? (Stage 1)

**Question:** Does enabling Nest shutdown hooks close the Fastify socket and run provider hooks, and
what does exit code 143 mean?

**Findings:**

- `app.enableShutdownHooks()` is called in the shared configuration.
- A real integration test serves a request, calls `app.close()`, and verifies the socket no longer
  accepts connections.
- A test-only `OnApplicationShutdown` provider confirms Nest executes shutdown hooks.
- A compiled production process received `SIGTERM`, released port 4000, and exited in 14 ms with
  code 143. Code 143 is the conventional result of Nest re-raising the termination signal after
  closing; it is not a crash.
- No worker or execution state exists, so no distributed task recovery is claimed.
- There is no explicit drain deadline or forced connection close.

**Decision:** Nest shutdown hooks; document the current limits.

**Deferred:** Drain deadlines, forced connection closure, and worker recovery until long-running
requests or workers exist.

**References considered:**

- NestJS lifecycle events: <https://docs.nestjs.com/fundamentals/lifecycle-events>
- Node process signals: <https://nodejs.org/api/process.html#process_signal_events>

### R-12 — What did the independent review need to verify? (2026-12-07)

**Question:** After the first green test run, which security and correctness edge cases were still
unproven?

**Findings and fixes:**

| Finding                                                           | Research conclusion                                                                                                | Evidence                                                                |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| 5xx `HttpException` messages bypassed sanitization.               | Sanitization must depend on status, not exception class. A future `InternalServerErrorException` is a leak vector. | New real HTTP test with a PostgreSQL connection string.                 |
| Query strings were reflected in 404 bodies and request logs.      | Pathname-only handling is required in three places: `path`, message rewrite, and log serializer.                   | Strengthened 404 test with `?token=SECRET-QUERY-TOKEN`; live log check. |
| Post-send 5xx failures were not logged.                           | Logging must happen before the no-second-response guard.                                                           | Code-order review; no dedicated automated post-send test.               |
| String `HttpException` used the class name as the title.          | Use Node `STATUS_CODES` as the fallback title.                                                                     | Covered indirectly by the 5xx sanitization test.                        |
| `reflect-metadata` was imported only by `main.ts` and test setup. | The reusable bootstrap must also load it for harnesses that call `createApplication()` directly.                   | Import added to `bootstrap.ts`.                                         |
| Test teardown could mask a startup failure.                       | Guard `afterAll` before closing an application.                                                                    | `if (testApplication)` guards in HTTP suites.                           |

**Result:** 5 files, 17 tests passing. The review found no blocker.

### R-13 — Dependency audit and the `minimatch` advisory

**Question:** Did the Stage 1 dependency graph contain known vulnerabilities, and should a dev-only
advisory be overridden?

**Findings at backfill:**

- Production dependency audit is clean.
- The review identified a low-severity, dev-only `minimatch` advisory through `@nestjs/cli`.
- A scoped override now pins `@nestjs/cli>minimatch` to patched `11.0.10` in the same major line.
- `pnpm audit` reported `No known vulnerabilities found` when checked during this backfill.
- Full and production audits are recorded as clean in the current Stage 1 checkpoint.

**Decision:** Use a narrow, documented override rather than a blanket dependency override or an
unverified major upgrade.

**Rejected:** Ignoring the advisory without a decision; applying a broad override; forcing an
unverified CLI major upgrade.

**Discrepancy note:** The brief for this documentation backfill stated that the advisory remained
documented and **not** overridden. The actual working tree contains the scoped override and a clean
audit. This log follows the repository. If the override is later removed, record that change rather
than rewriting this history.

**References considered:** pnpm audit <https://pnpm.io/cli/audit>; npm advisory database
<https://github.com/advisories>.

### R-14 — Which PostgreSQL/Kysely/pg versions are compatible? (Stage 2)

**Question:** Which supported stack works with Node 24, TypeScript 6, and ESM/NodeNext?

**Findings (verified with `npm view` and install/build/tests):**

- PostgreSQL `18.7-alpine` is a current supported minor. PostgreSQL 19.0 was released days before
  the checkpoint and was not adopted for an infrastructure-only change.
- Kysely `0.29.9` is stable, ESM-only, requires Node >=22, has no runtime dependencies, and tests
  TypeScript 6 upstream.
- `pg` `8.23.1` with matching `@types/pg` `8.23.1` worked under NodeNext. Kysely 0.29.9's
  own upstream setup pins the same pair.
- Kysely imports migration APIs from `kysely/migration`.
- The image and dependencies started real PostgreSQL and ran migrations.

**Decision:** pin Kysely 0.29.9, pg 8.23.1, @types/pg 8.23.1, PostgreSQL 18.7-alpine digest.

**Rejected:** Kysely 0.30 beta, PostgreSQL 19.0 for this checkpoint, ORMs, SQLite.

### R-15 — How should PostgreSQL run locally? (Stage 2)

**Question:** How should the repository-scoped service avoid unrelated host services and persist
data safely?

**Findings:**

- Host ports 5432 and 5433 were occupied by unrelated PostgreSQL containers; 5434 was free.
- PostgreSQL 18 stores data below `/var/lib/postgresql`, not the older
  `/var/lib/postgresql/data` path.
- A loopback port mapping, named volume, and `pg_isready` healthcheck worked.
- Compose config validation passed and the service started healthy on `127.0.0.1:5434`.
- `docker compose down` preserved `resumable_postgres_data`.

**Decision:** Compose service with pinned image digest, loopback binding, named volume at
`/var/lib/postgresql`, and healthcheck. Local credentials are non-production defaults in examples.

**Rejected:** fixed 5432/5433, host networking, floating `latest`, bind-writing an existing database
path, or removing unrelated containers.

### R-16 — How do Kysely migrations behave? (Stage 2)

**Question:** Are migrations transactional, repeatable, ordered, and safe under concurrency?

**Findings (verified with a real container):**

- Kysely creates `kysely_migration` and `kysely_migration_lock`.
- Migration names sort alphanumerically; zero-padded names are used.
- PostgreSQL batches run in a transaction. A failing later migration rolls the batch back.
- Kysely returns `{ error, results }` and does not throw; the package throws on `error`.
- PostgreSQL uses an advisory lock to serialize migrators.
- Re-running `migrateToLatest` after the initial migration returned no migrations.
- A manual `migrateDown` and reapply passed against the test container.
- Non-transactional statements such as `CREATE INDEX CONCURRENTLY` need separate handling.

**Decision:** static migration provider, explicit CLI, no automatic migrations at startup, no
rollback claims beyond the provided manual down migration.

### R-17 — How should the pool close, and what does Kysely lazy init change? (Stage 2)

**Question:** Does `db.destroy()` always close an externally supplied `pg.Pool`?

**Findings:**

- Kysely initializes its driver lazily.
- If no query has run, `db.destroy()` has no pool reference and does nothing.
- The API lifecycle test exposed this: a query after shutdown still succeeded against the open pool.
- `pool.end()` closes initialized and uninitialized pools and makes later queries fail.

**Decision:** the database factory owns the pool; `close()` calls `pool.end()` once. API shutdown
uses `OnApplicationShutdown`. Regression tests cover database and API cleanup.

**Rejected:** calling both `db.destroy()` and `pool.end()` without ownership semantics, or relying on
lazy driver state.

### R-18 — How should Testcontainers and CI work? (Stage 2)

**Question:** How can tests use real PostgreSQL without fixed ports or shared state?

**Findings:**

- `testcontainers@12.2.2` and `@testcontainers/postgresql@12.2.2` worked with Node 24.
- The API suite starts one container in Vitest global setup, migrates it, writes an ignored marker,
  and stops it in teardown.
- The database suite starts its own container in `beforeAll`.
- Container ports are random; no Compose database is required for tests.
- Testcontainers needs Docker in CI. GitHub-hosted Ubuntu provides it.
- Full audit reports four moderate dev-only advisories through Testcontainers archive dependencies;
  production audit is clean. No unsafe major override was added.
- The GitHub Actions workflow is defined but has not run remotely.

**Decision:** Testcontainers for both suites; CI workflow with reuse disabled; no remote CI pass
claimed.

## Stage 2 verification snapshot

- Database tests: 3 files, 21 passed.
- API tests: 8 files, 29 passed.
- Total: 11 files, 50 passed, 0 failed, 0 skipped.
- Compose migration apply/status/re-run passed.
- Live readiness: 200 up, 503 down, 200 recovered after PostgreSQL restart.
- Liveness: 200 during database failure.
- SIGTERM: exit 143 in 19 ms; pool and HTTP port released.

### Stage 2 review outcome

The independent read-only review found no high-severity defect. It identified one medium onboarding
issue (migration commands and root .env loading) and low issues in stale codebase-map documentation,
image-pinning wording, and readiness timeout cancellation. Those fixes were applied; the later
Audit 01 then superseded the shared-pool AbortSignal readiness with a dedicated probe. Both real
PostgreSQL suites pass (21 database, 29 API). Codex re-audit is still pending.

### Audit 01 remediation research outcome

The independent Codex audit changed the readiness architecture and widened the research scope:

- pg `connectionTimeoutMillis` covers TCP/TLS/startup/auth and the initial ReadyForQuery, but not
  query execution.
- pg `query_timeout` can report a read timeout while the connection remains busy; it is not a
  cleanup guarantee.
- `statement_timeout` is server-side and cannot cover handshake or pre-statement stalls.
- `client.end()` can wait indefinitely on a silent peer. Forced stream disposal is the deterministic
  last resort; it is a narrow, typed escape hatch also used by pg-pool.
- Kysely AbortSignal bounds the caller, not pool waiters or connection release; `cancel query`
  requires a control connection and can strand the main connection under saturation.
- Fastify malformed URLs bypass Nest hooks; the documented `frameworkErrors` hook is required.
  Malformed JSON/media errors are mapped through Nest and can be normalized in the filter.
- Node HTTP parser failures occur before a request ID exists and cannot be universally correlated.
- Testcontainers 12.2.2 is latest; its archiver/glob/minimatch advisories have no compatible fixed
  release. Production audit is clean.
- Compose project-scoped volumes preserve existing data by dropping the explicit volume name and
  keeping the default project derivation.

Decision: dedicated admitted one-shot pg readiness client with hard socket cleanup; metadata-only
error logs; production-safe default; frameworkErrors; run-scoped test context; digest/SHA pins; and a
concurrent-migration test.

### R-19 — Which authentication and workspace model fits Stage 3? (2026-12-07)

**Questions:** opaque sessions versus JWTs, password hashing parameters, cookie/CSRF design, API-key
storage, workspace invariants, rate limiting, and CORS defaults.

**Findings and decisions:**

- `@node-rs/argon2` 2.2.2 publishes prebuilt Linux/macOS/Windows binaries and exports Argon2id.
  A local verification produced an `$argon2id$v=19$m=19456,t=2,p=1` hash and correct
  accept/reject results. Selected Argon2id with 19 MiB memory, 2 iterations, parallelism 1, and a
  32-byte output (OWASP Password Storage Cheat Sheet baseline).
- Server-side opaque sessions were selected over JWTs because logout/revocation and membership
  changes must take effect immediately without a blocklist/refresh design. Session tokens are
  256-bit random values; only SHA-256 digests are stored.
- `@fastify/cookie` 11.1.5 and `@fastify/cors` 11.4.3 are the Fastify 5-compatible plugins. Cookies
  use `__Host-`, `Secure`, `HttpOnly` for the session, `SameSite=Lax`, and no `Domain` in production.
- CSRF uses a double-submit token bound to the server-side session: the header must match the CSRF
  cookie and the session's stored digest. `SameSite` alone was rejected as the security boundary.
- API keys use a public prefix plus a 256-bit secret; SHA-256 is appropriate because the secret is
  high-entropy, not a user password. Keys are workspace-scoped and carry `workflows:read` /
  `workflows:write` scopes.
- Workspace last-owner protection uses a transactional workspace row lock plus a PostgreSQL trigger.
  Two concurrent owner demotions therefore produce one success and one conflict, not zero owners.
- Authentication rate limiting is an in-memory fixed window keyed by IP plus hashed email for login
  and by IP for registration. This is intentionally local-first; distributed deployments need a
  shared store and trusted-proxy configuration.
- CORS is disabled by default. When enabled, only exact http(s) origins are accepted and credentials
  are scoped to that allowlist.

**Deferred:** email verification, password recovery, MFA, OAuth/OIDC, SSO, session-management UI,
API-key expiration, distributed rate limiting, and workspace deletion/ownership transfer.

### R-20 — How should workflow definitions, graphs, and immutable versions work? (2026-12-07)

**Questions:** declarative schema shape, graph algorithms, limits, reference validation, version
numbering, and framework boundaries.

**Findings and decisions:**

- Zod 4.6.7 provides strict objects, discriminated unions, JSON values, and runtime validation. A
  schema version field (`"1"`) keeps future definitions explicit.
- Node types `llm`, `tool`, `agent`, `human_approval`, and `transform` cover the planned execution
  categories without executing them. `transform` is descriptive only; no eval or arbitrary code.
- Kahn's algorithm detects cycles and produces a topological order in O(V + E). A binary min-heap
  makes lexicographic ordering deterministic in O(V log V), avoiding recursive DFS stack risk.
- Ancestor checks use BigInt bitmasks for the 100-node limit; adjacency/dependents maps are built
  iteratively. Roots and terminals are sorted.
- Limits: 65,536 serialized bytes, 100 nodes, 50 workflow inputs, 20 outputs/node, 50
  dependencies/node, 30 input references/node. Unknown keys are rejected.
- Version numbering uses a workflow-row `SELECT ... FOR UPDATE` then `max(version) + 1`; the unique
  `(workflow_id, version)` constraint is a backstop. This was verified with five concurrent HTTP
  version creations.
- Definitions are stored as JSONB with 64-hex SHA-256 hashes over canonical key-sorted JSON. A
  PostgreSQL trigger rejects direct version UPDATE/DELETE and permits cascaded parent deletion.
- The engine package depends only on Zod/Node; the API adapts it with workspace guards, scopes, and
  persistence. No run/task/lease tables were introduced.

**Deferred:** execution semantics, run/task schema, leases, checkpoints, replay, AI/provider calls,
graph editor, and large-graph benchmarking.

### R-21 — How should PostgreSQL serve as a durable execution queue? (2026-12-08)

**Findings from PostgreSQL 18.7 experiments and official documentation:**

- `FOR UPDATE SKIP LOCKED` only skips rows that cannot be locked immediately. Locks vanish at
  transaction end; durability comes from the committed claim/state update, not the lock.
- A claim must be a short transaction; no transaction may stay open during task execution.
- `now()` is transaction-start time and stays frozen for the whole transaction. Lease, heartbeat,
  retry, and completion decisions must use `clock_timestamp()` so a long transaction cannot accept
  an expired lease.
- `SKIP LOCKED` provides no FIFO/fairness guarantee. A zero-row claim does not prove the queue is
  empty; bounded polling must continue with backoff/jitter.
- Attempt rows with a monotonic fence token plus conditional completion
  (`id + fence + worker + state=running + lease > clock_timestamp()`) are required. Fencing protects
  database writes only, not external calls.
- A partial unique index on `(task_id) WHERE state='running'` enforces at most one live attempt.
- Event IDs from identities are not gap-free or commit-ordered. Keyset pagination by ID is safe;
  `max(id)` is not a count.
- Run idempotency needs a unique `(workspace_id, idempotency_key)` plus request hash; concurrent
  insert conflicts require a follow-up read.
- Exactly-once external effects are not generally possible. The honest model is at-least-once with
  fenced database state; unknown external outcomes require explicit unresolved state/intervention.

**Selected Stage 5 foundation:** short run→task→attempt transactions, `SKIP LOCKED` claim, identity
fence tokens, `clock_timestamp()` leases, partial one-running-attempt index, append-only events, and
idempotency records. Stage 7 adds heartbeat/recovery/retry behavior on this base.

**Sources:** PostgreSQL 18 SELECT/locking, explicit locking, date/time functions, INSERT ON CONFLICT,
transaction isolation, WAL reliability, NOTIFY, and CREATE INDEX documentation; local PostgreSQL
experiments on skip-locked claims, transaction-frozen `now()`, stale fence completion, and one-running
attempt uniqueness.

### R-22 — How should multiple workers claim and execute PostgreSQL tasks? (2026-12-08)

**Findings and decisions:**

- A worker claim is a short transaction: run share lock + task `FOR UPDATE SKIP LOCKED`, fenced
  attempt/lease insert, task running update, event, commit. Execution happens with no transaction.
- `SKIP LOCKED` prevents lock contention but is not durability/fairness. A zero-row claim can mean
  empty or fully locked; workers poll with bounded exponential backoff and jitter.
- Worker concurrency should be bounded by explicit slots and database pool capacity. The default is
  4; configuration bounds are 1–32.
- Attempt leases are renewed while executing; lease loss aborts the cooperative AbortSignal. The
  runtime does not claim it can stop non-cooperative external work.
- Graceful shutdown stops claiming, aborts in-flight cooperative work, waits a bounded deadline,
  closes the pool, and relies on a hard process deadline for a hung close. Expired leases remain for
  Stage 7 recovery.
- Structured worker logs include only IDs/event/error metadata; inputs, outputs, and credentials are
  not logged.
- Two independent child processes completed a six-task run with exactly six attempts, validating
  separate-process claiming and SIGTERM cleanup.

**Not claimed:** FIFO fairness, throughput, exactly-once external effects, or forced termination of
non-cooperative operations.

### R-23 — How should leases, fencing, retries, and crash recovery work? (2026-12-08)

**Findings and decisions:**

- `clock_timestamp()` is required for lease expiry/heartbeat/retry decisions; `now()` freezes at
  transaction start and can accept expired leases.
- Fenced attempt rows plus conditional completion are required. Leases without fencing allow stale
  workers to overwrite replacement results; fencing without leases leave crashed owners stuck.
- Expired attempts should be closed and a new attempt created, preserving history. A partial unique
  index on one running attempt per task prevents overlap.
- Recovery must lock run → attempt/task, recheck running/expired state, and be safe under concurrent
  recovery processes. Recovery never touches succeeded attempts.
- Retry scheduling must persist attempt counters, max attempts, backoff, and `next_attempt_at`.
  In-memory counters/timers are lost on restart.
- Retry backoff uses exponential growth plus bounded jitter; current cap is 300s.
- Unknown external outcomes must become explicit `needs_attention`/`unknown_outcome`, not automatic
  retries. Exactly-once external execution is impossible; at-least-once with idempotency keys or
  operator reconciliation is the honest model.
- A real SIGKILL child-process experiment verified lease-reassignment and preservation of a completed
  upstream task output.

**Not claimed:** exactly-once external effects, stopping old workers' external calls, full database
outage/reconnect chaos, or throughput/fairness.

### R-24 — What is the admission/cancellation linearization point for external effects? (2026-12-08)

**Question:** How can Resumable distinguish "claimed but not started" from "an external effect may
have started", especially while cancellation or lease expiry races?

**Findings and decisions:**

- A claim is ownership, not execution. The executor must not be called until a second durable fact is
  committed: the fenced admission (`effect_started_at` + immutable per-attempt effect safety +
  `effect_admitted` event).
- Admission and cancellation both lock the run row. A run `FOR UPDATE` cancellation that commits
  first makes admission fail; admission that commits first must survive cancellation.
- `effect_started_at` means "authorized to start", not "provider received the request". It is the
  conservative uncertainty boundary.
- Cancellation records `unsafe_effect_in_flight` for admitted non-idempotent/unknown attempts. A later
  failure, crash, or lease expiry must become `unknown_outcome`/`needs_attention`, not a retry.
- Normalized payload budgets must be checked after defaults. The exact reproduced case was 68,015
  bytes against a 65,536-byte limit.
- `JSON.stringify` is not a PostgreSQL JSONB validator. NUL and lone surrogates pass JavaScript but
  fail PostgreSQL (`22P05`/`22P02`); non-finite numbers, bigint, accessors, and non-plain objects also
  need rejection. Exponent-form numbers expand in JSONB text and need a separate bound.
- Database triggers should enforce terminal/identity/admission invariants so a direct SQL write cannot
  silently reopen or rewrite execution history.

**Sources:** PostgreSQL 18 JSON/JSONB input and error behavior, local `22P05`/`22P02` probes, the
Stage 7 execution implementation, and Audit 03 recovery experiments.

### R-25 — What are the documented OpenAI-compatible and Gemini model contracts? (2026-12-08)

**Official sources:** OpenAI Chat Completions (<https://platform.openai.com/docs/api-reference/chat/create>),
structured outputs (<https://platform.openai.com/docs/guides/structured-outputs>), error/rate-limit
guidance (<https://platform.openai.com/docs/guides/error-codes>,
<https://platform.openai.com/docs/guides/rate-limits>); Gemini generateContent
(<https://ai.google.dev/api/generate-content>), function calling
(<https://ai.google.dev/gemini-api/docs/function-calling?generate-content=true>), structured output
(<https://ai.google.dev/gemini-api/docs/structured-output?generate-content=true>), errors
(<https://ai.google.dev/gemini-api/docs/generate-content/api-errors>). No paid completion was made.

**Findings and decisions:**

- OpenAI uses `POST /v1/chat/completions` with bearer auth. Current models use
  `max_completion_tokens`; `max_tokens` is deprecated. Tool arguments are JSON strings in responses;
  structured output uses `response_format.json_schema` and a strict schema subset.
- Gemini uses `POST /v1beta/models/{model}:generateContent` with `x-goog-api-key`. Contents use
  `user`/`model` roles; system text is `systemInstruction`; function calls use object `args` and an
  optional provider `id`; current standard JSON Schema field is `responseJsonSchema`.
- Neither Chat Completions nor `generateContent` documents an idempotency key. Timeouts, aborts,
  connection resets, and 5xx can occur after the provider accepted the request; these are ambiguous
  chargeable outcomes and must not be retried automatically.
- Definitive authentication/invalid-request failures and transient rate limits are safe to classify
  as non-chargeable; quota/billing 429s are not retryable.
- Provider usage is authoritative for tokens. Byte and message limits are not token counts; actual
  context windows are model-specific.
- Tests use real loopback HTTP fixture servers and a deterministic mock provider; no paid request is
  made.

## Compatibility findings summary

| Finding                                                            | Consequence                                                               |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| NestJS 12 packages are ESM-only.                                   | API uses `type: module`, NodeNext, and `.js` relative imports.            |
| `@nestjs/platform-fastify` 12.6.3 pins `fastify@5.12.8`.           | Fastify is declared directly at exactly `5.12.8`.                         |
| `@nestjs/config` 12 `forRoot()` is async.                          | NestJS 12's promise-aware module scanner is required; startup proved it.  |
| NestJS module validation accepts Standard Schema.                  | Zod 4 is the single validation abstraction.                               |
| Vitest's default esbuild transform omits `design:paramtypes`.      | `unplugin-swc` + `@swc/core` is required for real Nest DI tests.          |
| `tsx` shares the esbuild metadata gap.                             | Nest CLI `tsc` is used for development; `tsx` is not used.                |
| NodeNext requires `.js` specifiers in relative imports.            | Source imports use `.js`; compiled output works under Node ESM.           |
| TypeScript 6 requires explicit `rootDir` with `outDir`.            | Application tsconfigs set `rootDir`/`outDir`.                             |
| TypeScript 6 needs `"types": ["node"]` for Node globals.           | API tsconfig declares Node types.                                         |
| `@swc/core`'s install script was ignored by pnpm.                  | The prebuilt native binding still worked; no build-script approval added. |
| Nest's default `abortOnError: true` exits inside Nest.             | `createApplication()` uses `abortOnError: false` for testable failure.    |
| `reply.sent` alone is insufficient for double-response protection. | Filter checks `reply.sent` and `reply.raw.headersSent`.                   |
| 5xx sanitization must be status-based, not class-based.            | All 5xx `HttpException` responses are generic outside development.        |
| Query strings can leak through error bodies and logs.              | Pathname-only `path`, message rewrite, and request serializer.            |
| PostgreSQL 18 persists at `/var/lib/postgresql`.                   | Compose mounts the named volume at that path.                             |
| Kysely 0.29 is ESM-only and uses `kysely/migration`.               | Database package is ESM; migration imports use the subpath.               |
| Kysely's driver initializes lazily.                                | `pool.end()`, not only `db.destroy()`, is authoritative cleanup.          |
| Kysely migrator does not throw on failure.                         | Wrapper throws when `error` is present.                                   |
| Testcontainers needs Docker and random ports.                      | API global setup and database suite use real containers.                  |

## Rejected alternatives

| Alternative                                       | Why rejected                                                                 | Where recorded  |
| ------------------------------------------------- | ---------------------------------------------------------------------------- | --------------- |
| Temporal or another workflow platform             | Would hide the durable-execution engineering Resumable intends to own.       | ADR 0001        |
| Redis/BullMQ as the first queue                   | Adds a second stateful system before PostgreSQL limits are measured.         | ADR 0001        |
| Kafka                                             | Operationally heavy for the MVP.                                             | ADR 0001        |
| Microservices                                     | Increases deployment/debugging complexity without a demonstrated boundary.   | ADR 0001        |
| Kubernetes-first deployment                       | Incompatible with a simple self-hosted initial release.                      | ADR 0001        |
| Hosted LLM credential storage                     | Security/trust burden outside initial product scope.                         | ADR 0001        |
| Exactly-once external effects                     | Not honestly achievable with arbitrary external systems.                     | ADR 0001        |
| Express adapter                                   | No Express-specific middleware requirement; unnecessary overhead.            | ADR 0002        |
| Standalone Fastify                                | Would discard Nest's module, DI, lifecycle, and testing structure.           | ADR 0002        |
| `tsx` for development                             | esbuild transform does not emit decorator metadata.                          | ADR 0002 / R-07 |
| Explicit `@Inject()` tokens to avoid metadata     | Hides a tooling problem and weakens the default Nest model.                  | ADR 0002        |
| Joi for environment validation                    | Would add a second validation abstraction; Zod already fits.                 | ADR 0002 / R-06 |
| Trusting client request IDs                       | Permits log correlation spoofing and collisions.                             | ADR 0002 / R-09 |
| Stack traces in production responses              | Leaks internals.                                                             | ADR 0002 / R-10 |
| Artificial readiness checks                       | Claims dependencies that do not exist.                                       | ADR 0002 / R-11 |
| Adding auth/CORS before a consumer exists         | Expands scope without an approved requirement.                               | ADR 0002        |
| SWC as the production builder                     | Adds a second production compiler behavior to verify; `tsc` is sufficient.   | ADR 0002 / R-08 |
| Global pnpm install / pnpm 11–12 via old Corepack | Reproducibility and launcher incompatibility.                                | Stage 0 / R-01  |
| TypeScript 5.x fallback                           | Not needed after TypeScript 6 compatibility checks passed.                   | Stage 0 / R-02  |
| `@nestjs/testing`                                 | Unused after tests switched to real `NestFactory` applications; removed.     | Stage 1         |
| Testcontainers in Stage 1                         | No database to test; would test an unused container.                         | Stage 1 / R-14  |
| PostgreSQL 19.0 for Stage 2                       | Too new for an infrastructure-only checkpoint.                               | ADR 0003 / R-14 |
| Prisma, Drizzle, or TypeORM                       | Extra abstraction/generation; Kysely gives explicit typed SQL.               | ADR 0003 / R-14 |
| SQLite or mocked database tests                   | Cannot prove PostgreSQL transactions, DDL, locking, or pool lifecycle.       | ADR 0003 / R-18 |
| Automatic migrations at API startup               | Couples process start to DDL and complicates multi-replica rollout.          | ADR 0003 / R-16 |
| Floating PostgreSQL image                         | Not reproducible.                                                            | ADR 0003 / R-15 |
| Unsafe Testcontainers dependency overrides        | Major API changes risk archive behavior; advisories are dev-only.            | R-18            |
| Shared-pool readiness with Promise timeout only   | Caller deadline did not release waiters/connections; Audit 01 replaced it.   | Audit 01 / R-14 |
| Kysely AbortSignal/cancel-query as cleanup proof  | Bounds caller, not pool waiter/connection lifetime; control connection risk. | Audit 01 / R-14 |
| Explicit global Compose volume name               | Shared across project names; project-scoped key preserves default data.      | Audit 01 / R-15 |
| Moving GitHub Action tags                         | Not reproducible; SHAs are verified pins.                                    | Audit 01 / R-18 |
| Forcing archiver 8 to clear dev advisories        | Outside testcontainers range and ESM-only; unsafe.                           | Audit 01 / R-18 |
| Query strings in logs or error bodies             | Leaks tokens into logs and responses; fixed after review.                    | Review / R-12   |
| Broad or unverified dependency overrides          | Risk without evidence; only scoped same-major overrides were considered.     | Review / R-13   |

## Open research questions

- Worker polling fairness and throughput measurements.
- Lease duration/heartbeat tuning under real workloads.
- Unknown-outcome operator reconciliation interface.

- Large-graph performance above the 100-node V1 limit.
- Runtime output-type validation and mapping semantics.
- Workflow deletion/version-retention policy.
- Execution engine, run/task/lease/checkpoint design.

- Trusted-proxy semantics for authentication rate limiting.
- Shared rate-limit store for multi-instance deployment.
- Session cleanup/retention policy.
- Whether V1 needs email verification or password recovery.

These are not commitments:

1. **Codex re-audit:** acceptance of the Audit 01 remediation.
2. **Authentication:** model, token/session format, storage, and authorization boundaries.
3. **Workflow schema:** static DAG format, versioning, validation, and dynamic agent-step boundary.
4. **Durability:** checkpoint format, replay semantics, lease/retry policy, idempotency contract.
5. **Observability:** log schema stability, metrics, tracing, and export format.
6. **Frontend:** CORS policy, security headers, and API shape for a browser client.
7. **Runtime:** when to evaluate Node 26 and future pnpm majors.
8. **Scale:** PostgreSQL queue contention and throughput measurement before any scale claim.

### R-26 — What new external research was required for durable agents? (2026-12-08)

**Finding:** No new provider wire contract was needed. Stage 9 reuses the Stage 8 official
OpenAI-compatible and Gemini message/tool-call contracts recorded in R-25. The agent design questions
were internal durability questions rather than provider-API questions:

- which effects may be repeated after a crash (only `pure`/`idempotent` tool calls with no terminal
  result);
- how to make the conversation state and call identity stable across attempts;
- how to keep model/tool completion and checkpoint writes atomic;
- how to enforce iteration/call/duration/context limits without hiding the loop in one task.

**Decision evidence:** the Stage 9 execution and database tests, ADR 0012, and the real PostgreSQL
schema constraints. No claim is made about external agent frameworks, provider-side idempotency, or
live tool integrations; none were tested.

### R-27 — What prices and replay semantics are authoritative? (2026-12-08)

**Finding:** Resumable does not encode current provider prices. Provider catalogs and prices change
frequently; inventing them would make the ledger misleading. Stage 10 stores versioned
`model_pricing` rows in integer micro-units that an operator supplies, and refuses a monetary-budget
model call when no active pricing exists. Tests insert explicit pricing rows. Provider-reported token
usage comes from the Stage 8 normalized response contract; cost is computed from that usage and the
recorded pricing version. It is not a provider invoice or billed amount.

Replay semantics are internal design, not a provider contract: recorded-output replay reconstructs
the exact workflow version and recorded model/tool/checkpoint evidence without invoking a provider or
tool. No external agent/replay framework was adopted or claimed. There is no claim of deterministic
reproduction of live LLM behavior.

**Sources:** Stage 8 provider usage documentation (R-25) and the Stage 10 budget/replay tests and ADR 0013. No paid provider request was made.

### R-28 — Audit 04 provider contract and security recheck (2026-12-08)

**Official sources:** OpenAI Chat Completions API reference
(<https://platform.openai.com/docs/api-reference/chat/create>) and Gemini function calling
(<https://ai.google.dev/gemini-api/docs/function-calling?generate-content=true>). No paid completion
was made.

**Findings:**

- OpenAI Chat Completions accepts `max_completion_tokens`, tools/tool-choice, `response_format`
  (`json_schema`/`json_object`/`text`), one `tool` message per tool-call id, and provider usage.
  `max_tokens` remains deprecated.
- Gemini parallel function calling returns multiple `functionCall` parts with IDs; the matching
  `functionResponse` parts belong in one user turn and must carry the exact IDs. Gemini 3 thought
  signatures are mandatory for function calling when history is manually constructed; Resumable does
  not preserve them yet and therefore makes no full Gemini 3 function-calling claim.
- Neither API documents credential forwarding through redirects. Resumable refuses redirects and
  restricts provider base URLs to HTTPS or loopback HTTP without credentials/query/fragment.
- Provider usage is not a billed total. Audit 04 clamps malformed token counts and keeps a distinct
  `pricing_estimate` cost source.

**Decision evidence:** ADR 0014, Audit 04 checkpoint, and the provider/budget/replay regression tests.

### R-29 — Audit 04 provider contract and security recheck (2026-12-08)

**Official sources:** OpenAI Chat Completions API reference
(<https://platform.openai.com/docs/api-reference/chat/create>) and Gemini function calling
(<https://ai.google.dev/gemini-api/docs/function-calling?generate-content=true>). No paid completion
was made.

**Findings:** OpenAI Chat Completions accepts `max_completion_tokens`, tools/tool-choice,
`response_format` (`json_schema`/`json_object`/`text`), one tool message per tool-call id, and usage.
Gemini parallel function calling returns multiple `functionCall` parts with ids; matching
`functionResponse` parts belong in one user turn and must carry exact ids. Gemini 3 thought signatures
are mandatory for manually constructed function-calling history; Resumable does not preserve them yet
and makes no full Gemini 3 function-calling claim. Neither API documents credential forwarding through
redirects; Resumable refuses redirects and restricts base URLs.

**GitHub sources (Stage 11):** GitHub REST pull request/files docs, pagination, rate limits,
authentication, and diff limits. Findings: `/repos/{owner}/{repo}/pulls/{n}` and
`/pulls/{n}/files`; `per_page` max 100, use Link `rel=next`; files max 3000, patch optional; 404 may
mean unauthorized; retry 403/429 using retry-after/x-ratelimit-reset; use a fine-grained PAT with
Pull requests: Read + Contents: Read. No paid API call was made.

**Frontend sources (Stage 12):** Vite/Tailwind/React Router/React Flow/Testing Library/Playwright
docs and `npm view` metadata. Selected React 19.3.1, Vite 8.4.1, Tailwind 4.3.5, React Router 8.5.3,
React Flow 13.0.3, Vitest 5.1.2, jsdom 31.0.1, Playwright 1.65.2. Verified with a throwaway install,
TypeScript compile, Vite build, Vitest, and browser run.

### R-30 — Audit 05 internal concurrency investigation (2026-12-09, no external fetch)

**Questions:** Why did concurrent workers intermittently leave tasks `running`? Why did a resumed
unknown task never execute? Why did SSE revocation not arrive?

**Findings:** PostgreSQL reported `40P01` with an advisory-lock wait against a transaction row lock,
proving a lock-ordering cycle between event appends and row/FK locks. Testcontainers and query timing
were ruled out by repeated isolated runs and instrumented error capture. `resume_safe` was blocked by
`attempt_count == max_attempts`, and only direct dependents were re-armed. The SSE regression test
was sending an empty JSON logout body, which Fastify rejected before revocation.

**Sources:** direct source inspection, PostgreSQL error metadata, execution/API tests, and local
browser traces. No external service or paid provider was contacted for this investigation.

### R-31 — Stage 14 SDK, CLI, and container distribution decisions (2026-12-09, internal)

**Questions:** How should the SDK derive contracts without OpenAPI? Which transport defaults preserve
credential safety? How should SSE reconnect work outside a browser? What is the smallest reliable
self-hosted distribution?

**Findings:** The API has no OpenAPI artifact, so contracts were derived from controllers, schemas,
execution types, and HTTP tests. Node >=20 native fetch/streams remove runtime dependencies. Remote
plain HTTP, URL credentials, query/fragment base URLs, and redirects must be rejected; loopback HTTP
is retained for development. SSE needs a fetch parser, string cursors, bounded reconnect, and
non-reconnecting auth revocation. `pnpm deploy --prod --legacy` produces a compact app bundle;
unprivileged nginx with buffering off and long read timeouts proxies SSE; PostgreSQL/API/worker must
stay internal; explicit migrations and a named volume provide repeatable installs. Compose 2.40 on
the verification host requires buildx >=0.17 for `compose build`, so a direct `docker build` fallback
script is documented.

**Sources:** source/tests, Docker builds, Compose runs, SDK/CLI integration tests, and the packaged
quickstart. No paid service or external deployment was used.

## Research method notes for future checkpoints

- Check `npm view <pkg> version type engines peerDependencies peerDependenciesMeta --json` before
  installing a new framework or adapter.
- Prefer a small local fixture over prose assumptions when decorators, module formats, or metadata
  are involved.
- Record the exact command and actual output; do not convert a successful install into a successful
  runtime claim.
- Distinguish package metadata from behavior. A peer range can allow a version that still fails at
  runtime; run the real path.
- Preserve failed or superseded findings. They explain why later decisions are not arbitrary.
- Reconcile the engineering book and `PROJECT_STATUS.md` at each checkpoint; both may trail the
  working tree between passes.

## Related documents

- [Database reference](DATABASE_REFERENCE.md)
- [ADR 0003: PostgreSQL and Kysely Database Foundation](../adr/0003-postgresql-kysely.md)
- [ADR 0004: Audit 01 Remediation](../adr/0004-audit-01-remediation.md)
- [Stage 2 checkpoint](../stages/STAGE_02_POSTGRESQL_KYSELY.md)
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
- [Audit 04 checkpoint](../stages/AUDIT_04_AI_RUNTIME.md)
- [Release-audit backlog](RELEASE_AUDIT_BACKLOG.md)

- [Development journey](DEVELOPMENT_JOURNEY.md)
- [API reference](API_REFERENCE.md)
- [Request lifecycles](REQUEST_LIFECYCLES.md)
- [Codebase map](CODEBASE_MAP.md)
- [Testing reference](TESTING_REFERENCE.md)
- [ADR 0001: Initial Architecture](../adr/0001-initial-architecture.md)
- [ADR 0002: HTTP API Runtime Foundation](../adr/0002-api-runtime-foundation.md)
- [Stage 1 checkpoint](../stages/STAGE_01_NESTJS_BACKEND.md)

### Audit 02 observations

Read committed and repeatable read exercise different visibility rules. Owner checks use a write to
a shared parent row so competing fixed snapshots cannot both make incompatible owner changes.
PostgreSQL JSONB may expand decimal exponents in text output. A compact JSON limit alone therefore
cannot replace the PostgreSQL text limit. Independent reference traversal and tie-break algorithms
checked the production ancestor masks and heap order. See the
[Audit 02 record](DEVELOPMENT_JOURNEY.md#audit-02--independent-authentication-and-workflow-review).

### R-32 — How do bundled artifacts retain attribution?

The pinned Vite installation supports a generated license file for bundled dependencies. Stage 17
uses it for the web image and adds the project MIT text to API, worker, web, and package archives.
The dashboard restores React Flow's default visible attribution. The source repository uses the
existing MIT license and standalone package copies.
[React Flow documentation](https://reactflow.dev/api-reference/types/pro-options) · [Third-party notices](../../THIRD_PARTY_NOTICES.md)
