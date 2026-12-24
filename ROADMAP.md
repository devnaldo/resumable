# Roadmap

The original 14-day MVP sprint plan is retained below. The implementation history uses local
engineering checkpoints and records the evidence required for each stage.

| Day | Checkpoint                                          | Primary outcome                                                           |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------- |
| 1   | Foundation, NestJS backend and database             | Toolchain, API skeleton, PostgreSQL connection and migrations             |
| 2   | Authentication and workflow definitions             | Identity boundary, workflow schema, persistence and validation            |
| 3   | Core execution engine                               | Deterministic engine independent of HTTP, checkpoints and transitions     |
| 4   | Distributed workers                                 | Worker process claiming and executing durable work                        |
| 5   | Durability and recovery                             | Crash recovery, leases, retries and idempotency boundaries                |
| 6   | LLM integration                                     | Provider abstraction, structured output validation and recorded responses |
| 7   | AI agent runtime                                    | Tool calling, agent loop and checkpointed dynamic execution               |
| 8   | Budget controls, execution history and basic replay | Spend enforcement, inspection data and replay of recorded output          |
| 9   | Human approval and real-world workflow integration  | Approval gates and an end-to-end example workflow                         |
| 10  | Frontend foundation                                 | React, Vite, Tailwind and the first execution views                       |
| 11  | Execution inspector and failure playground          | Run detail, step timeline, failure injection, simulated responses         |
| 12  | CLI, SDK and self-hosted distribution               | Developer CLI, TypeScript SDK and Docker Compose packaging                |
| 13  | Security, correctness and benchmarking              | Threat review, failure tests and reproducible benchmarks                  |
| 14  | Documentation, public demo and release              | Final documentation, demo, release candidate and published limitations    |

## Delivery status

- Stages 0–14 delivered the engine, web workspace, SDK, CLI, deterministic examples, and packaged
  Compose distribution.
- Stage 15 completed the security review and accepted Audit 03 for the local-first execution boundary.
- Stage 16 added local telemetry and verified benchmark and recovery experiments.
- Stage 17 prepares a source release candidate for owner review. The local playground ships with V1.
  A hosted public demo, public packages and publication require separate owner action.

See [project status](PROJECT_STATUS.md), the [V1 feature matrix](docs/release/FEATURE_MATRIX.md), and
the [release checklist](docs/release/RELEASE_CHECKLIST.md).

## Sequencing rules

- Build the execution engine before the dashboard.
- Prove durability with tests before describing the product as durable.
- Keep the engine independent from NestJS and HTTP concerns.
- Introduce infrastructure only when the current checkpoint requires it.
- Do not add Redis, Kafka, Kubernetes, or microservices without a documented justification.
- Defer optional features before weakening correctness, security, or observability.

## Original planned repository shape

```text
resumable/
├── apps/
│   ├── api/
│   ├── worker/
│   └── web/
├── packages/
│   ├── ai/
│   ├── cli/
│   ├── database/
│   ├── engine/
│   ├── sdk/
│   └── shared/
├── examples/
├── tests/
├── docs/
│   ├── adr/
│   ├── architecture/
│   ├── learning/
│   └── stages/
└── .github/workflows/
```

This tree records the Stage 0 plan. The actual packages and source entry points are documented in
the [codebase map](docs/engineering/CODEBASE_MAP.md).

## Product development after the local V1 candidate

Operation 02 adds visual workflow authoring and shared drafts through the existing versioned
runtime. Provider credential management, additional automations, and a public demo remain
separate operations. [Builder plan](docs/product-development/visual-workflow-builder/IMPLEMENTATION_PLAN.md)

Operation 02C stabilizes the builder and verifies multi-step simulated execution and publication
concurrency before Operation 03. Operation 03 covers secure in-app provider and connection
management. [Stabilization checkpoint](docs/stages/OPERATION_02C_BUILDER_STABILIZATION.md)
