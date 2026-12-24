# Contributing to Resumable

Start with [the contributor setup](README.md), then read the [codebase map](docs/engineering/CODEBASE_MAP.md)
and the [testing reference](docs/engineering/TESTING_REFERENCE.md) for the area you want to change.
Use [the support guide](SUPPORT.md) to choose where to report a problem.

## Local verification

Use Node.js `24.23.0`, Corepack, pnpm `10.34.9`, and a running Docker daemon with Compose.
The database and API tests start real PostgreSQL containers. Run the following from the repository
root before opening a pull request.

```sh
corepack pnpm install --frozen-lockfile
npm_config_workspace_concurrency=1 corepack pnpm verify
```

For packaging or browser changes, install the Chromium runner and exercise the packaged proxy.
The packaged verifier owns a disposable Compose project. Development browser tests also need the
running development stack described in the testing reference.

```sh
corepack pnpm --filter @resumable/web test:e2e:install
RUN_PLAYWRIGHT=1 VERIFY_METRICS=1 RUN_RELIABILITY=1 corepack pnpm test:selfhosted
```

Use mock providers and fixture repositories in automated checks. Keep keys, `.env` files,
credential-bearing screenshots, and private execution content out of changes and test output.

## Sending a change

1. Describe the behavior and the smallest practical change. Open a discussion before changing
   execution guarantees, public API contracts, or migration strategy.
2. Add regression coverage at the normal entry point. For changes to leases, approvals, or budget
   accounting, keep tests against real PostgreSQL and cover the failure or concurrency boundary.
3. Add a migration for a schema change. Keep existing migrations in place so already-initialized
   databases can upgrade using the same history.
4. Update the relevant reference when a public command, configuration field, or behavior changes.
   Add benchmark evidence when making a performance claim.
5. Give the pull request a focused summary and record the exact commands and outcomes. Call out
   unavailable checks and their blockers.

The project uses the [MIT License](LICENSE). Participation follows the [code of conduct](CODE_OF_CONDUCT.md).
