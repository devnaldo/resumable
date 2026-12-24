# Resumable v1.0.0-rc.1

Proposed first release candidate for owner review. Resumable brings PostgreSQL-backed durable
execution, human decisions, and replay to local AI workflows. Install from source with Docker
Compose and run the mock providers and GitHub fixture without external credentials.

## What is included

- Versioned declarative workflow definitions, durable task attempts, retries, leases, and fencing.
- Checkpointed agents, registered model adapters, bounded tool calls, and run-level budget reservations.
- Durable human approval, owner operator resolution, and a read-only PR risk demonstration.
- Live execution and SSE, flight recorder, recorded-output replay, and deterministic failure examples.
- A TypeScript SDK, terminal CLI, loopback proxy distribution, and opt-in local operational telemetry.
- Restored React Flow attribution in the dashboard, bundled browser dependency notices, and
  Resumable's MIT license text in the packaged stack and local SDK and CLI archives.
  [Third-party notices](../../THIRD_PARTY_NOTICES.md)

## Installation and configuration

The stack uses PostgreSQL 18.7. Apply migrations before starting the API and worker. Use the
`RESUMABLE_` prefix for current CLI variables, packaged port and image settings. Live worker
credentials require an explicit workspace grant. The GitHub token also requires an exact
repository grant. [Quickstart](../../README.md#credential-free-quickstart) ·
[Deployment reference](../engineering/DEPLOYMENT_REFERENCE.md)

The SDK and CLI are private source workspace packages. The proposed version labels the source
release candidate. Package versions and public registry publication remain separate owner decisions.

## Verified behavior

Local verification covers real PostgreSQL, independent worker processes, development and packaged
browser flows, proxy security, crash recovery, history and replay, and persistent state across
restarts. Consult the recorded gate results and test limitations. [Security and Audit 03](../stages/STAGE_15_FINAL_SECURITY.md) · [Observability and reliability](../stages/STAGE_16_OBSERVABILITY_RELIABILITY.md) · [Release checklist](RELEASE_CHECKLIST.md)

## Scope

Tasks use at-least-once execution. Unknown external effects require reconciliation. Replay
reconstructs recorded output, budget costs are estimated, and operator attestations remain
distinct from provider confirmations. V1 targets a trusted local or single-host deployment.
Paid-provider account checks, remote CI, public TLS deployment, public packages, and
multi-architecture images remain outside this local verification record. [Feature matrix](FEATURE_MATRIX.md) · [Threat model](../engineering/THREAT_MODEL.md)

MIT licensed. [License](../../LICENSE)
