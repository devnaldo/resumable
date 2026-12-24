# Stage 17 — Local V1 release candidate

- **Baseline:** `97ef804`, verified Stage 16 observability and recovery checkpoint.
- **Proposed public version:** `v1.0.0-rc.1`.
- **Distribution:** Local source checkout, self-hosted Compose, and local package archives.
- **Local verdict:** RELEASE CANDIDATE ACCEPTED.

## Clean installation

A new local clone used Node.js 24.23.0, Corepack pnpm 10.34.9, and `corepack pnpm install
--frozen-lockfile` with a warm pnpm store. The install completed in 8.52 seconds with 542 cached
packages reused and zero downloads. Initial install reported a local workspace CLI bin before its
build, and reported the toolchain's ignored optional dependency scripts. The publication plan
keeps the current workspace packages private.

The release check applied the candidate runtime/license diff to the installed clone. The browser
build now emits bundled dependency notices, the packaged images carry Resumable's license, and the
live execution DAG shows upstream React Flow attribution. The local SDK and CLI copies carry their
MIT notices into package archives.

## Local verification results

| Command or check                                                                    | Actual result                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `corepack pnpm install --frozen-lockfile`                                           | 8.52 s in an empty checkout with a warm pnpm store.                                                                                                                                                                   |
| `npm_config_workspace_concurrency=1 corepack pnpm verify`                           | 332.04 s. Formatting, lint, build and typecheck passed. 381 tests across 53 files passed with zero failures and skips.                                                                                                |
| `corepack pnpm --filter @resumable/web test:e2e`                                    | Four development Chromium flows passed in 12.3 s against independently started processes and disposable PostgreSQL. Five fixture screenshots were refreshed.                                                          |
| `RUN_PLAYWRIGHT=1 VERIFY_METRICS=1 RUN_RELIABILITY=1 corepack pnpm test:selfhosted` | 34 checks and four packaged Chromium flows passed. Playwright took 7.6 s. The full command took 393.07 s, including 378.657 s inside the verifier.                                                                    |
| SDK and CLI `pnpm pack` and offline consumer install                                | Both private 0.0.0 archives contained declarations, JS exports, README, and the exact MIT text. A fresh ESM consumer imported both packages and invoked `resumable version` and `resumable help`.                     |
| `corepack pnpm audit --prod --json` and `corepack pnpm audit --json`                | Zero advisories among 152 production entries. Full scan checked 612 entries and returned four moderate development-only Testcontainers advisories.                                                                    |
| Documentation and repository checks                                                 | The book parsed successfully. 42 Mermaid diagrams and 616 local Markdown links passed. Actionlint v1.7.10, YAML and both Compose configurations passed local checks. GitHub Actions has no remote run in this record. |

Within the packaged run, image builds took 117.8 s for API, 115.2 s for worker, and 28.8 s for web.
Explicit migrations took 8.3 s and Compose startup took 7.1 s. Base images were already present.
The gate exercised registration, workspace and key creation, CLI and SDK, credential-free
workflows, agent execution, approvals, the GitHub fixture, the dashboard, SSE, the flight recorder,
budget exhaustion, crash recovery, replay, persistent data and graceful shutdown. It confirmed
non-root application services, isolated ports, worker-local credentials and private optional metrics.

The five additional controlled experiments passed. PostgreSQL interruption recovered later work
in the same processes in 2.976 s. The same SDK subscription reconnected across API restart in
3.707 s and observed 23 ordered events. The repeated migration was a no-op, and stack recreation
retained the run, approval and budget rows. A single in-flight fixture provider call recovered as
`needs_attention` with one unknown reservation, no repeat dispatch, and 70 retained estimated tokens.

## Review boundary

Common credential formats produced zero text matches in the current tree or the 19 preceding
commits. The known historical test-key screenshot was removed in Stage 15 and its exact fixture
key was revoked. The release refresh captures synthetic local runs and omits the key-reveal image.
Only example environment files are tracked. Local checkout paths were normalized in current text,
with historical entry IDs and Git history preserved.

The owner reviews private reporting, repository visibility, remote CI, and the launch materials
before a public release. Paid-provider compatibility, public TLS and multi-architecture deployment
remain outside the local acceptance scope.
[Release checklist](../release/RELEASE_CHECKLIST.md) · [Feature matrix](../release/FEATURE_MATRIX.md) · [Launch preparation](../release/LAUNCH_PREPARATION.md)

## Prior evidence

- [Stage 15 security](STAGE_15_FINAL_SECURITY.md) · [Final Audit 03](AUDIT_03_DISTRIBUTED_EXECUTION.md)
- [Stage 16 telemetry and reliability](STAGE_16_OBSERVABILITY_RELIABILITY.md)
- [Local benchmark methodology and results](../engineering/BENCHMARK_REFERENCE.md)
- [Recovery experiments and persisted outcomes](../engineering/RELIABILITY_EXPERIMENTS.md)
