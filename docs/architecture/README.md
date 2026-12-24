# Architecture Documentation

This directory contains the durable architecture record for Resumable. Architectural decisions are
first recorded as ADRs in [`docs/adr`](../adr/), then explained here when the system needs a
longer-form reference.

## Planned documents

- Execution model: runs, steps, checkpoints, and state transitions.
- Queueing and recovery: claiming work, retries, and idempotency.
- AI runtime: model calls, tool calling, structured output, budgets, and replay.
- API and worker boundaries.
- Security and self-hosting model.

## Current documents

- [ADR 0001: Initial Architecture](../adr/0001-initial-architecture.md)
- [ADR 0002: HTTP API Runtime Foundation](../adr/0002-api-runtime-foundation.md)
- [ADR 0003: PostgreSQL and Kysely Database Foundation](../adr/0003-postgresql-kysely.md)
- [ADR 0004: Audit 01 Remediation](../adr/0004-audit-01-remediation.md)
- [ADR 0005: Authentication and Workspaces](../adr/0005-authentication-workspaces.md)
- [ADR 0006: Workflow Definitions and DAG Validation](../adr/0006-workflow-definitions-dag-validation.md)
- [ADR 0007: Durable Execution State Machines](../adr/0007-durable-execution-state-machines.md)
- [ADR 0008: Distributed Workers and PostgreSQL Queue](../adr/0008-distributed-workers-postgres-queue.md)
- [ADR 0009: Leases, Fencing, Retries, and Recovery](../adr/0009-leases-fencing-retries-recovery.md)
- [ADR 0010: Executor Admission and Data Boundaries](../adr/0010-executor-admission-and-data-boundaries.md)
- [ADR 0011: Provider-Agnostic LLM Execution](../adr/0011-provider-agnostic-llm-execution.md)
- [ADR 0012: Durable Agent Execution](../adr/0012-durable-agent-execution.md)
- [ADR 0013: Budgets, Flight Recorder, and Replay](../adr/0013-budgets-flight-recorder-replay.md)
- [ADR 0014: Audit 04 AI Runtime Hardening](../adr/0014-audit-04-ai-runtime-hardening.md)
- [ADR 0015: Human Approvals, Operator Resolution, and GitHub](../adr/0015-human-approvals-operator-resolution-github.md)
- [ADR 0016: React Frontend Architecture](../adr/0016-react-frontend-architecture.md)
- [ADR 0017: Live Execution Dashboard and SSE](../adr/0017-live-execution-dashboard-sse.md)
- [ADR 0018: Audit 05 Platform Hardening](../adr/0018-audit-05-platform-hardening.md)
- [ADR 0019: TypeScript SDK, CLI, and Self-Hosted Distribution](../adr/0019-cli-sdk-self-hosting.md)
- [Stage 0 checkpoint](../stages/STAGE_00_FOUNDATION.md)
- [Stage 1 checkpoint](../stages/STAGE_01_NESTJS_BACKEND.md)
- [Stage 2 checkpoint](../stages/STAGE_02_POSTGRESQL_KYSELY.md)
- [Stage 3 checkpoint](../stages/STAGE_03_AUTH_WORKSPACES.md)
- [Stage 4 checkpoint](../stages/STAGE_04_WORKFLOW_DEFINITIONS.md)
- [Stage 5 checkpoint](../stages/STAGE_05_DURABLE_EXECUTION.md)
- [Stage 6 checkpoint](../stages/STAGE_06_DISTRIBUTED_WORKERS.md)
- [Stage 7 checkpoint](../stages/STAGE_07_LEASES_RECOVERY.md)
- [Stage 8 checkpoint](../stages/STAGE_08_LLM_PROVIDERS.md)
- [Stage 9 checkpoint](../stages/STAGE_09_AGENTS.md)
- [Stage 10 checkpoint](../stages/STAGE_10_BUDGETS_REPLAY.md)
- [Audit 04 checkpoint](../stages/AUDIT_04_AI_RUNTIME.md)
- [Stage 11 checkpoint](../stages/STAGE_11_APPROVALS_GITHUB.md)
- [Stage 12 checkpoint](../stages/STAGE_12_FRONTEND.md)
- [Stage 13 checkpoint](../stages/STAGE_13_DASHBOARD.md)
- [Audit 05 checkpoint](../stages/AUDIT_05_APPROVALS_GITHUB_FRONTEND.md)
- [Stage 14 checkpoint](../stages/STAGE_14_DISTRIBUTION.md)
- [Distribution architecture](../engineering/DISTRIBUTION_ARCHITECTURE.md)
- [Release-audit backlog](../engineering/RELEASE_AUDIT_BACKLOG.md)
- [Engineering book](../book/RESUMABLE_BOOK.json)
- [Development journey](../engineering/DEVELOPMENT_JOURNEY.md)
- [API reference](../engineering/API_REFERENCE.md)
- [Request lifecycles](../engineering/REQUEST_LIFECYCLES.md)
- [Database reference](../engineering/DATABASE_REFERENCE.md)
- [Codebase map](../engineering/CODEBASE_MAP.md)
- [Testing reference](../engineering/TESTING_REFERENCE.md)
- [Research log](../engineering/RESEARCH_LOG.md)
- [Onboarding context](../../CONTEXT.md)

The first runtime architecture exists in `apps/api`: a NestJS 12 application using the Fastify
adapter, a health module, validated environment configuration, request IDs, structured request
logging, safe error responses, and graceful shutdown. `packages/database` adds PostgreSQL 18.7,
Kysely, explicit migrations, typed database access, and a dedicated bounded readiness probe. Stage 3 adds Argon2id authentication, opaque sessions, scoped API keys, and workspace roles. Stage 4
adds a framework-independent workflow schema/DAG validator and immutable workspace versions. Audit
01 hardened resource cleanup, production logging, framework error handling, test isolation, Compose
volume scope, and CI pinning. Stage 5 adds the durable execution core and run state machines. Stage 6 adds separate PostgreSQL-
backed worker processes. Stage 8 adds provider-agnostic LLM adapters, durable model-call evidence, and
BYOK worker configuration. Stage 9 adds a checkpointed multi-step agent loop, append-only agent
checkpoints, allowlisted tools, and crash-resume semantics. Stage 10 adds atomic run budgets,
versioned integer-micro pricing, a redacted flight recorder, and recorded-output replay. Audit 04
hardens provider URL/redirect policy, usage normalization, Gemini parallel tool responses, standalone
tool budgets, and replay truncation. Stages 11–13 add durable approvals, restricted operator
resolution, read-only GitHub PR analysis, a React dashboard, and bounded SSE. Audit 05 hardens
idempotency, operator recovery, event lock ordering, SSE revocation, GitHub bounds, and route-scoped
frontend state. Stage 14 adds the TypeScript SDK, CLI, examples, and a same-origin self-hosted container
distribution. There is still no external approval integration, GitHub write-back, TLS automation,
or hosted deployment architecture to document.
