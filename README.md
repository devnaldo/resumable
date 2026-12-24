# Resumable

Resumable is a self-hosted workflow engine for AI applications. It uses PostgreSQL to coordinate
workers and persist workflow progress, model and tool results, and human decisions. If a worker
dies, another worker can continue from committed state. If an external call may already have taken
effect, the run pauses for an operator to reconcile it.

Use the visual editor to publish a versioned workflow, then follow its execution in the React
dashboard. The HTTP API, TypeScript SDK, and CLI expose the same run lifecycle.

## Architecture

```mermaid
flowchart LR
    Browser["React editor and dashboard"] --> Proxy["nginx"]
    Clients["TypeScript SDK and CLI"] --> Proxy
    Proxy --> API["NestJS + Fastify API"]
    API <-->|"Versions, runs, approvals, events"| DB[("PostgreSQL")]
    Worker["Worker processes"] <-->|"Claim, heartbeat, commit, recover"| DB
    Worker --> Providers["Model providers and allowed tools"]
```

PostgreSQL is both the workflow state store and the task queue. That choice lets the engine write a
task's result, append its event, and unlock dependent tasks in a single transaction. It also puts
queue traffic and execution history in the same database, so database availability and capacity
bound the system.

| Component                                                 | Responsibility                                                                                                   |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| [Web](apps/web)                                           | Visual DAG authoring, live run inspection, approval inbox, and operator actions                                  |
| [API](apps/api)                                           | Workspace authentication and authorization, immutable workflow publication, run creation, and server-sent events |
| [Engine](packages/engine)                                 | Workflow schema, dependency graph validation, input references, and executor contracts                           |
| [Execution](packages/execution) and [worker](apps/worker) | Task scheduling, lease renewal, retries, recovery, budgets, event history, and replay                            |
| [Database](packages/database)                             | Kysely schema, PostgreSQL constraints, and explicit migrations                                                   |
| [Agent](packages/agent) and [LLM](packages/llm)           | Checkpointed model and tool loops and provider adapters                                                          |
| [SDK](packages/sdk) and [CLI](packages/cli)               | Publish workflows, start runs, follow live events, and inspect history                                           |

### From workflow definition to result

1. **Publish.** The API validates the directed acyclic graph and stores an immutable version.
   Each run references the version it started with, so subsequent edits cannot change its plan.
2. **Schedule.** Starting a run writes the run and its tasks. Ready tasks become claimable once
   their dependencies have completed.
3. **Execute.** A worker claims a task and receives a lease and an attempt-specific fence token.
   It renews the lease while executing the step outside the database transaction.
4. **Commit.** The worker must still hold the current lease and fence token to write a result.
   The transaction persists outputs and events and schedules newly unblocked tasks.
5. **Observe.** The API streams execution events over SSE. The dashboard shows attempts, approvals,
   budget usage, and recorded model and tool calls.

### What happens when something fails

| Scenario                                           | Engine behavior                                                                                             |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| A worker stops after committing an upstream result | Recovery preserves that result. A replacement claims eligible work after lease expiry.                      |
| An expired worker returns a result late            | The completion guard rejects the stale attempt's write.                                                     |
| An eligible step fails transiently                 | The engine records the failure and schedules a bounded retry with backoff.                                  |
| A call may already have taken effect               | The task enters `unknown_outcome`, and its run enters `needs_attention` for operator review.                |
| A workflow needs a human decision                  | The approval persists in PostgreSQL. Dependent steps wait until the decision arrives.                       |
| An operator replays a completed run                | Replay reconstructs the transcript from committed outputs without sending another provider or tool request. |

The runtime provides at-least-once task execution under its lease and retry rules. Fencing
protects committed database state. External effects depend on the integration's idempotency and
reconciliation behavior. Budgets gate model and tool admission using configured call, token, and
estimated-cost limits. [Execution state machines](docs/adr/0007-durable-execution-state-machines.md) ·
[Lease and recovery design](docs/adr/0009-leases-fencing-retries-recovery.md) ·
[Budgets and replay](docs/adr/0013-budgets-flight-recorder-replay.md)

## Run locally

You need Git, Docker Engine, Docker Compose, and a shell. The built-in demos use mock providers
and a GitHub fixture, so you can explore the runtime without external API credentials.

```bash
git clone https://github.com/devnaldo/resumable.git
cd resumable
cp .env.selfhosted.example .env.selfhosted
chmod 600 .env.selfhosted
# Set POSTGRES_PASSWORD in .env.selfhosted before continuing.
./scripts/selfhosted-build.sh
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml run --rm migrate
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml up -d --no-build
curl --retry 10 --retry-connrefused -fsS http://127.0.0.1:8080/api/v1/health/ready
```

Open `http://127.0.0.1:8080`, register a local account, and create a workspace.

- Run **Normal success** in **Failure playground** to inspect the graph, event timeline, and
  recorded outputs.
- Run **Human approval pause**, approve it in **Approvals**, and watch the dependent work resume.
- Run **Retryable failure** to inspect attempt history, or **Budget exhaustion** to see a model
  call denied at admission.
- Open **PR risk demo** to exercise a read-only GitHub fixture with human review.

Stop the stack with `docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml down`.
The named volume retains the database across restarts. The default deployment is a loopback-bound,
single-host stack. [Deployment and backup procedures](docs/engineering/DEPLOYMENT_REFERENCE.md)

## Develop and verify

Use Node.js 24.23.0 and Corepack. The repository pins pnpm 10.34.9.

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm verify
```

Verification runs formatting, linting, builds, type checks, and tests. The database and HTTP
integration suites use Docker-backed PostgreSQL. The separate browser acceptance suite uses
Chromium. Run `RUN_RELIABILITY=1 corepack pnpm test:selfhosted` to exercise process failure in the
packaged stack and check that a replacement worker preserves committed upstream work. [Test commands](docs/engineering/TESTING_REFERENCE.md) ·
[Recovery experiments](docs/engineering/RELIABILITY_EXPERIMENTS.md)

- [API contract](docs/engineering/API_REFERENCE.md) · [CLI](docs/engineering/CLI_REFERENCE.md) ·
  [SDK](docs/engineering/SDK_REFERENCE.md)
- [Database schema](docs/engineering/DATABASE_REFERENCE.md) ·
  [Request lifecycles](docs/engineering/REQUEST_LIFECYCLES.md) ·
  [Architecture decisions](docs/adr)
- [Threat model](docs/engineering/THREAT_MODEL.md) ·
  [Benchmark methodology and results](docs/engineering/BENCHMARK_REFERENCE.md) ·
  [Release feature matrix](docs/release/FEATURE_MATRIX.md)

## License

[MIT](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
