# ADR 0001: Initial Architecture

- **Status:** Accepted
- **Date:** 2026-12-06
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 0

## Context

Resumable must execute AI workflows that can take a long time, call external tools, spend money, and
fail in the middle of a run. The initial release must be useful to self-hosting developers without
requiring a distributed platform team.

The project is being built through a 14-day MVP sprint. The architecture therefore needs to be small
enough to implement and verify quickly, while leaving room for durable execution semantics that are
not compromised for convenience.

## Decisions

### 1. Modular monolith with separate API and worker processes

The codebase is a modular monolith. The HTTP API and background worker run as independent Node.js
processes but share the same code packages and database.

This keeps deployment and local development simple while preserving the process isolation needed to
demonstrate worker crashes and recovery. It does not require a service mesh, separate repositories,
or independent release pipelines.

### 2. PostgreSQL as the initial state store and task queue

PostgreSQL stores workflow definitions, execution state, checkpoints, step attempts, budgets,
approval requests, and recorded model/tool output. It also acts as the initial task queue using
transactional locking such as `SELECT ... FOR UPDATE SKIP LOCKED`.

This avoids adding Redis or another broker before the workload requires one. The trade-off is that
queue behavior, contention, and operational limits must be measured rather than assumed. A dedicated
queue may be introduced later if evidence shows PostgreSQL is insufficient.

### 3. Core execution algorithms independent of NestJS and HTTP

The execution engine belongs in `packages/engine`, not in controllers or NestJS providers. The API
and worker adapt the engine to their runtime concerns. This keeps engine behavior testable without
an HTTP server and prevents framework coupling from leaking into durability logic.

### 4. Static DAG workflows with checkpointed dynamic agent execution

Workflow definitions are validated as static graphs. Agent steps may make dynamic decisions inside a
checkpointed step, but arbitrary user code is not executed in the public MVP. Every significant
state transition is persisted so a later process can resume.

The exact checkpoint format and replay semantics are deferred to the execution-engine checkpoint and
must be documented and tested there.

### 5. No Redis, Kafka, Kubernetes, or microservices initially

These technologies add operational and failure surface without a demonstrated requirement. They may
be evaluated later, but only with a concrete justification tied to measured behavior.

### 6. Self-hosting is a first-class product feature

The product must be installable and operable by its users. Docker Compose packaging, documented
configuration, database migrations, and local development workflows are part of the product, not an
afterthought.

### 7. No arbitrary user-provided code execution in the public MVP

The public playground must not become a remote code execution service. It will use simulated or
recorded model responses. Tool and workflow behavior is constrained to supported constructs.

### 8. No hosted storage of external users' LLM credentials initially

The initial release is local-first and self-hosted. Real model execution uses credentials owned by
the operator or developer. A hosted credential store is explicitly out of scope until a separate
security and product decision is made.

### 9. No unsupported exactly-once external execution guarantees

Resumable can persist state transactionally, but it cannot atomically commit an external side effect.
The system will use at-least-once delivery with idempotency boundaries and will document where
duplicate side effects remain possible. Claims must match verified behavior.

### 10. Benchmark and reliability claims require verified tests

No performance, recovery, or cost claim will be published without a reproducible test or benchmark.
The public playground must not imply production guarantees that have not been tested.

## Technology baseline

- Node.js 24 LTS, pinned to `24.23.0`.
- TypeScript 6.0.3, the version used by the NestJS 12 CLI.
- pnpm 10.34.9 through Corepack, pinned in `package.json`.
- NestJS 12 with the Fastify adapter planned for Stage 1, subject to verification.
- PostgreSQL and Kysely planned for Stage 1.
- React, Vite, Tailwind CSS, and React Flow planned for the frontend checkpoint.
- Vitest and Testcontainers planned when executable tests are introduced.
- OpenTelemetry and k6 planned for the observability and benchmarking checkpoints.

## Consequences

### Positive

- Small operational footprint and a straightforward local development experience.
- Execution logic can be tested without HTTP or a distributed environment.
- PostgreSQL transactions provide a strong foundation for durable checkpoints.
- Self-hosters can inspect and control their data and model credentials.

### Negative and limiting

- PostgreSQL queue contention and throughput must be measured. It is not assumed to scale
  indefinitely.
- At-least-once execution requires explicit idempotency design for external tools.
- A single database is a shared failure domain until a later architecture decision says otherwise.
- Static workflow definitions may constrain some dynamic use cases; those should be handled inside
  checkpointed agent steps rather than arbitrary code.
- The 14-day schedule may force optional features to be deferred.

## Rejected alternatives

- **Temporal or another workflow platform:** a strong product, but adopting it would hide the core
  durable-execution engineering that Resumable is intended to demonstrate and control.
- **Redis/BullMQ as the first queue:** adds a second stateful system before PostgreSQL limits are
  measured.
- **Kafka:** operationally heavy for the MVP and unnecessary for the expected workload.
- **Microservices:** would increase deployment and debugging complexity without a demonstrated
  boundary.
- **Kubernetes-first deployment:** incompatible with a simple self-hosted initial release.
- **Hosted credential storage:** creates a security and trust burden that is outside the initial
  product scope.
- **Exactly-once external effects:** not honestly achievable with arbitrary external systems.

## Follow-up decisions

The following require their own ADRs or checkpoint records:

- Workflow definition schema and versioning.
- Checkpoint and replay format.
- Lease, retry, and idempotency semantics.
- Model provider abstraction and structured-output validation.
- Budget accounting and enforcement points.
- Approval timeout and escalation behavior.
- Authentication and authorization model.
- Observability and benchmark methodology.
