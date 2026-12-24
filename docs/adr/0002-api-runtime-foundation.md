# ADR 0002: HTTP API Runtime Foundation

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 1
- **Audit 01 remediation:** See [ADR 0004](0004-audit-01-remediation.md) for the production-safe
  error default, metadata-only logging, and framework error boundary changes.

## Context

Stage 0 established the repository, toolchain, strict TypeScript configuration, and documentation.
Stage 1 must create the first executable Resumable process: an HTTP API that later checkpoints can
extend with a database, authentication, workflow definitions, and execution features.

The API foundation must be small, testable, observable, and honest about what it does not yet
provide. It must not imply database or worker readiness before those components exist.

## Decisions

### 1. Use NestJS 12 with the official Fastify adapter

NestJS provides modules, dependency injection, controller routing, lifecycle hooks, exception
filters, and a testable application abstraction. The project already depends on those structural
properties to keep future HTTP and worker concerns separate.

Fastify is used through `@nestjs/platform-fastify`. Fastify supplies a small, fast HTTP server,
native JSON handling, request-scoped logging through Pino, and a mature Node.js runtime. The Nest
abstraction prevents the API's domain structure from being coupled to Fastify-specific request
handling.

Standalone Fastify was rejected. It is a good HTTP framework, but adopting it alone would require
Resumable to build or choose separate conventions for modules, dependency injection, lifecycle
management, and integration testing. Express was rejected because Nest's Express adapter adds
middleware overhead and Resumable does not need Express-specific middleware.

### 2. Keep the application in ESM with NodeNext resolution

The root workspace is ESM and NestJS 12 packages are ESM. The API therefore declares
`"type": "module"`, uses `module` and `moduleResolution` set to `NodeNext`, and uses explicit `.js`
extensions for relative imports. This matches Node.js runtime resolution rather than relying on a
bundler-only import model.

### 3. Build and run with the Nest CLI and `tsc`; use SWC only for Vitest

The Nest CLI uses the TypeScript compiler for development watches and production builds. This is
the simplest path that preserves `experimentalDecorators`, `emitDecoratorMetadata`, and Nest's
required `design:paramtypes` metadata.

Vitest is fast but its default esbuild transform does not emit decorator metadata. The test runner
uses `unplugin-swc` with `@swc/core`, which reads the API `tsconfig.json` and emits both legacy
decorators and decorator metadata. Tests exercise real Nest dependency injection rather than
bypassing it with explicit token injection.

Using SWC for the production builder as well was not selected in this checkpoint. The TypeScript
build is verified, slower output is acceptable at this scale, and a single production compiler
reduces the number of build behaviours that need independent verification.

### 4. Validate environment configuration with a Zod Standard Schema

`@nestjs/config` 12 accepts a Standard Schema through `validationSchema`. The API uses a small Zod
object for `NODE_ENV`, `HOST`, `PORT`, and `LOG_LEVEL`. Validation runs while Nest initializes the
application, before the HTTP listener starts.

Process environment variables take precedence over values loaded from an optional `.env` file in
the current working directory. Local development binds to `127.0.0.1` by default. Container
deployments must explicitly set `HOST=0.0.0.0`; Resumable does not widen the default binding.

Invalid configuration rejects startup with the invalid field name and a value-redacted message.

### 5. Serve a versioned API namespace

Nest URI versioning is enabled with a default version of `1`, and the global prefix is `api`.
The resulting health paths are `/api/v1/health/live` and `/api/v1/health/ready`. Future API
versions can be introduced without renaming the current routes.

### 6. Generate request IDs on the server and log requests with Fastify

Fastify generates a UUID v4 for every request. Client-supplied `x-request-id` headers are not
trusted because `requestIdHeader` is disabled. The generated value is returned in the
`x-request-id` response header, included in error responses, and present as `reqId` in Fastify's
structured request and error logs.

Fastify owns HTTP request logging so Nest does not produce a duplicate request log. Nest continues
to own human-readable application lifecycle messages. Request bodies, cookies, authorization
headers, and arbitrary request headers are not logged by default. Request method and URL are
logged for correlation; query strings must not contain secrets.

### 7. Use one safe HTTP error contract

A global `AllExceptionsFilter` implements Nest's `@Catch()` filter. It preserves Nest's HTTP status
codes, returns a consistent JSON envelope, and includes the request ID. Unexpected 500 errors are
logged through the request-scoped Fastify logger. Outside development, the response message is
generic and does not contain stack traces, internal paths, or implementation details.

The filter checks both `reply.sent` and the underlying raw response headers before replying, so it
does not attempt a second response after a response has already started.

### 8. Keep liveness and readiness distinct

Liveness reports that the API process can serve HTTP. Readiness reports only dependencies that
actually exist. No database, queue, or worker check exists yet, so the readiness response returns
an empty `checks` array rather than inventing a dependency check. Future required dependencies
must produce HTTP 503 when unavailable.

### 9. Use Nest shutdown hooks

`app.enableShutdownHooks()` is enabled in the shared application configuration. Nest listens for
`SIGTERM` and `SIGINT`, closes the HTTP server, and runs registered shutdown hooks. A separate
compiled process was sent `SIGTERM` during verification; the socket was released promptly. This
does not provide durable recovery for workflow tasks, because no workflow execution exists yet.

## Consequences

### Positive

- The API has a clear module, controller, service, and provider structure without business
  placeholders.
- Real Nest dependency injection is tested through the SWC transform.
- Startup fails before listening when configuration is invalid.
- Requests and errors are correlated through a server-generated request ID.
- Production error responses are consistent and do not leak internals.
- The health contract does not overstate readiness.
- The same bootstrap path is used by production and integration tests.

### Negative and limiting

- The application has two logging styles: structured Fastify/Pino request logs and conventional
  Nest lifecycle logs. `LOG_LEVEL` controls the Fastify logger, not Nest's lifecycle logger.
- No database, authentication, CORS policy, worker, or workflow endpoint exists yet.
- Readiness is necessarily shallow until real dependencies are introduced.
- Request IDs are not propagated to downstream services because there are no downstream services.
- The application is not yet a production deployment: it has no TLS termination guidance, rate
  limiting, security headers, metrics, or CI pipeline.

## Rejected alternatives

- **Express adapter:** unnecessary middleware overhead and no Express-specific requirement.
- **Standalone Fastify:** would discard Nest's module, dependency injection, lifecycle, and testing
  structure that later stages rely on.
- **`tsx` for development:** fast, but its esbuild transform does not emit decorator metadata, so
  Nest constructor injection would fail unless DI were bypassed.
- **Explicit `@Inject()` tokens to avoid decorator metadata:** would hide a tooling problem rather
  than solve it and would weaken the default Nest development model.
- **Joi environment validation:** valid, but Zod already provides a Standard Schema and typed
  inference, avoiding a second validation abstraction.
- **Trusting client request IDs:** permits log correlation spoofing and collisions between clients.
- **Exposing stack traces in production responses:** leaks internal implementation details.
- **Artificial readiness checks:** would claim dependencies that do not exist.
- **Adding authentication or CORS before a consumer exists:** expands scope without an approved
  requirement.

## Follow-up decisions

- PostgreSQL connection, migrations, and database readiness checks.
- Authentication and authorization model.
- Workflow definition schema and versioning.
- Worker process and durable checkpoint semantics.
- Observability export, metrics, and CI.
- CORS and security-header policy when a browser client exists.
