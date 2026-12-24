# Resumable context

Resumable is a local-first workflow engine for AI applications. PostgreSQL persists versioned
workflows, leased tasks, attempts, run events, model and tool receipts, budgets, approvals, and
replay records. The release candidate targets one operator-controlled host.

Read [Project status](PROJECT_STATUS.md) and the [current checkpoint](docs/stages/OPERATION_02C_BUILDER_STABILIZATION.md)
before making changes. [AGENTS.md](AGENTS.md) describes the repository's development contract. The
[engineering book](docs/book/RESUMABLE_BOOK.json) and [development journey](docs/engineering/DEVELOPMENT_JOURNEY.md)
preserve checkpoint decisions and evidence.

## Start locally

Use Node.js 24.23.0, Corepack pnpm 10.34.9, Docker, and Docker Compose. The README contains a
credential-free packaged quickstart and SDK/CLI examples. The database tests use disposable real
PostgreSQL containers.

```bash
nvm use
corepack pnpm install --frozen-lockfile
npm_config_workspace_concurrency=1 corepack pnpm verify
RUN_PLAYWRIGHT=1 VERIFY_METRICS=1 RUN_RELIABILITY=1 corepack pnpm test:selfhosted
```

Run the packaged verifier only against its disposable project. Explicit migrations precede
packaged API and worker startup. The Compose volume persists the operator's database.

## Where the code lives

| Area                                                                         | Source                                                                             |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| API, health, authentication, workspaces, workflow versions, runs and streams | [apps/api](apps/api/src)                                                           |
| Worker process, provider credentials, and read-only GitHub integration       | [apps/worker](apps/worker/src)                                                     |
| React developer workspace and execution dashboard                            | [apps/web](apps/web/src)                                                           |
| Declarative DAG, JSON validation and executor interfaces                     | [packages/engine](packages/engine/src)                                             |
| Task store, leases, event ordering, recovery, budgets and replay             | [packages/execution](packages/execution/src)                                       |
| PostgreSQL pools, schema and 17 migrations                                   | [packages/database](packages/database/src)                                         |
| Standalone model adapters and agent journal                                  | [packages/llm](packages/llm/src) · [packages/agent](packages/agent/src)            |
| API client, terminal tools and fixture examples                              | [packages/sdk](packages/sdk) · [packages/cli](packages/cli) · [examples](examples) |

The [codebase map](docs/engineering/CODEBASE_MAP.md) indexes symbols. Follow the
[request and process lifecycles](docs/engineering/REQUEST_LIFECYCLES.md) and the
[API reference](docs/engineering/API_REFERENCE.md) when changing a cross-package contract.

## Release boundaries

- The queue provides at-least-once execution for eligible work. Leases fence writes. Ambiguous
  external outcomes require reconciliation and do not automatically repeat.
- Recorded-output replay reconstructs from the journal. Provider charges and operator attestations
  remain distinct from cost estimates and persisted execution outcomes.
- Provider and GitHub credentials live in the worker. Explicit workspace and repository grants
  control use. The default packaged entry point is loopback and operations assume a trusted host.
- Metrics are optional process logs. Performance numbers describe the recorded local host and
  workload. GitHub CI execution, public TLS deployment, and other architectures remain owner-side
  or post-V1 verification.
- Keep remote operations, publication, and tags behind separate owner authorization.

[Feature matrix](docs/release/FEATURE_MATRIX.md) · [Threat model](docs/engineering/THREAT_MODEL.md) ·
[Deployment reference](docs/engineering/DEPLOYMENT_REFERENCE.md) · [Learning roadmap](LEARNING_ROADMAP.md)
