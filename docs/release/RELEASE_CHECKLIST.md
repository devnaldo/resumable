# V1 release checklist

The proposed version is `v1.0.0-rc.1`. Record the release commit and actual check results in the
Stage 17 checkpoint. The checklist includes owner actions for the public launch.

## Verify the local candidate

- [x] Verify the checkout, Node version, frozen dependency installation, and workspace build.
- [x] Run `corepack pnpm verify` and record the real Vitest counts and any failures.
- [x] Run development Playwright, then run the packaged gate with
      `RUN_PLAYWRIGHT=1 VERIFY_METRICS=1 RUN_RELIABILITY=1 corepack pnpm test:selfhosted`.
- [x] Confirm explicit migrations and retained data after packaged restart. Run verification with
      a disposable Compose project and volume.
- [x] Confirm SDK and CLI exports, local package archives, credential-free workflows, approval,
      GitHub fixture runs, budget exhaustion, recovery, and recorded-output replay.
- [x] Run production and full dependency audits. Review the dependency inventory, notices, and
      SBOM procedure.
- [x] Review Audit 03, prioritized security findings, verified guarantees, benchmark methodology,
      and residual limitations. Resolve any material release-blocking finding.
- [x] Validate Markdown links, the engineering book JSON, and repository hygiene. Keep credentials,
      private paths, generated artifacts, and benchmark scratch data out of tracked release files.
- [x] Verify the worktree state and record the commit. Keep public deployment, package publication,
      release tags, and pushes for the owner-approved launch.

[Test reference](../engineering/TESTING_REFERENCE.md) · [Security audit](../engineering/FINAL_SECURITY_AUDIT.md) · [Audit 03](../stages/AUDIT_03_DISTRIBUTED_EXECUTION.md) · [Benchmark reference](../engineering/BENCHMARK_REFERENCE.md) · [Reliability experiments](../engineering/RELIABILITY_EXPERIMENTS.md) · [Supply chain](../engineering/SUPPLY_CHAIN.md)

## Owner actions before public launch

- [ ] Confirm repository description, topics, version, release notes, demo, and announcement text.
- [ ] Verify the MIT license and copyright attribution. Preserve required third-party notices in any
      distributed artifacts.
- [ ] Configure private vulnerability and conduct reporting, then verify both channels.
- [ ] Review repository visibility and permissions, Actions settings, default branch protection,
      and the monthly GitHub Actions update configuration. Workspace dependency updates still use
      deliberate lockfile changes and the full local verification gate.
- [ ] Observe the pinned CI workflow on GitHub and review the results. Local checks cannot establish
      remote runner behavior.
- [ ] Approve publication steps separately. Publish a repository release or packages only after
      reviewing artifact names, visibility, and distribution decisions.

[License](../../LICENSE) · [Security reporting](../../SECURITY.md) · [Conduct reporting](../../CODE_OF_CONDUCT.md) · [CI workflow](../../.github/workflows/ci.yml)
