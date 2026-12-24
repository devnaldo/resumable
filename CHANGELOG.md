# Changelog

## Unreleased

- Added the local-first workflow engine, PostgreSQL storage, and independent workers. Workflows
  persist task attempts, retries, leases, fenced completions, and dependency scheduling.
- Added deterministic and credentialed model adapters, bounded agent tools, run budgets, human
  approval gates, and owner resolution for unknown effects. Credentialed adapters require explicit
  worker-side authorization.
- Added workspace sessions and scoped API keys, the React dashboard, authenticated SSE, the flight
  recorder, and recorded-output replay.
- Added a TypeScript SDK, CLI, fixture workflows, and the single-host Docker Compose distribution.
- Completed local release security and durability checks and added bounded operational telemetry,
  reproducible benchmarks, and packaged recovery experiments.

Development checkpoints record individual changes and verification history. The repository remains
a local release candidate until the owner publishes a release.
[Development journey](docs/engineering/DEVELOPMENT_JOURNEY.md) · [Release checklist](docs/release/RELEASE_CHECKLIST.md)
