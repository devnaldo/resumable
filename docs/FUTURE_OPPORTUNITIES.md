# Future Opportunities

These are possible directions, **not commitments**. They must not displace correctness, security,
or the current checkpoint scope. Each idea requires a product decision, an architecture decision
where relevant, and verified tests before it can be advertised.

## Product

- Hosted Resumable Cloud with managed execution and observability.
- Team workspaces, role-based access, and audit exports.
- Workflow templates for common agent patterns.
- Public failure gallery with shareable, privacy-safe replays.
- Cost forecasting and anomaly alerts.
- Approval integrations for Slack, email, and issue trackers.
- Replay comparison and regression testing for prompts and agent behavior.
- Plugin marketplace for tools and model providers.

## Platform and infrastructure

- Additional queue backends once PostgreSQL limits are measured.
- Multi-region or multi-database execution.
- Kubernetes Helm chart for larger self-hosted deployments.
- Object storage for large artifacts and recordings.
- Sandboxed tool execution using WebAssembly or isolated containers.
- Incremental or streaming checkpoints for very long agent runs.
- Multi-tenant isolation and per-tenant quotas.

## Developer experience

- SDKs for languages other than TypeScript.
- Local trace viewer and CLI replay tools.
- VS Code extension for workflow inspection.
- OpenTelemetry exporters and Grafana dashboards.
- Deterministic time and randomness injection for replay.
- Policy-as-code for budgets, approvals, and allowed tools.

## Business and community

- Paid support and managed upgrades for self-hosted installations.
- Training material and certification.
- Grants or sponsorship for open-source maintenance.
- Public benchmark suite maintained with the community.

Any future claim about durability, performance, or cost must be backed by reproducible tests in the
repository. Items that cannot be verified stay clearly marked as planned or experimental.
