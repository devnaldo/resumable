# Stage 0 — Project Foundation

- **Date:** 2026-12-06
- **Status:** Complete
- **Review:** Reviewed and accepted by the project owner on 2026-12-06
- **Owner:** Kartik Mohan
- **Next checkpoint:** Day 1 — Foundation, NestJS backend and database

## Objective

Create a trustworthy repository foundation for Resumable without scaffolding application code or
introducing dependencies needed only by later checkpoints.

## Scope

### In scope

- Environment inspection and compatibility verification.
- Node.js and package manager pinning.
- pnpm workspace foundation.
- Shared strict TypeScript configuration.
- ESLint flat configuration and Prettier.
- Repository ignore files and editor defaults.
- Root scripts and dependency lockfile.
- Initial product, architecture, roadmap, status, agent, and stage documentation.
- Provisional structured engineering book.
- MIT License.
- Repository-scoped verification.

### Out of scope

- NestJS or Fastify application scaffolding.
- React, Vite, Tailwind, or React Flow.
- PostgreSQL, Kysely, migrations, or Docker Compose.
- Execution engine, workers, queues, AI providers, budgets, replay, or approvals.
- Authentication.
- CLI, SDK, examples, or integration tests.
- CI workflows, Vitest, Testcontainers, OpenTelemetry, or k6.
- Commits or pushes.

## Environment inspection

| Item              | Result                                                       |
| ----------------- | ------------------------------------------------------------ |
| Working directory | `<repo>`                                                     |
| Host              | WSL2, Ubuntu 24.04.3 LTS, x86_64, 16 vCPU, 872 GB free       |
| Repository state  | Branch `main`, zero commits, no remote, only `.git/` present |
| Git               | `2.51.0`, user configured                                    |
| Initial Node.js   | `24.4.1` with Corepack `0.33.0`                              |
| npm               | `11.4.2` initially; `11.21.3` after Node upgrade             |
| Docker            | `29.1.3`, daemon reachable                                   |
| Docker Compose    | `2.40.3`                                                     |
| Registry access   | Available                                                    |

### Corepack and pnpm compatibility issue

pnpm was not installed. Corepack `0.33.0` failed to run the cached pnpm `12.26.0` because it expects
`bin/pnpm.cjs`, while newer pnpm releases use a different launcher layout. pnpm 11 and 12 therefore
could not be invoked through the original Corepack.

Resolution: pin pnpm `10.34.9`, the newest line compatible with the approved setup, and invoke it
through Corepack. After the Node upgrade, Corepack `0.36.0` was available, but the approved pin was
kept to avoid an unverified package-manager major upgrade.

### Node.js decision

Node.js `24.23.0` was installed through nvm. The release exists, its checksum matched, and it is the
latest patch on the Node 24 LTS line. Existing Node versions were not removed and no unrelated
project was modified. Installing the new version moved nvm's rolling `node` alias; the `default`
alias was restored to `24.4.1` so unrelated projects retain their previous default.

Node 24 remains supported until April 2028. Node 26 is the active LTS line; moving to it is a future
decision that should be evaluated before release.

### TypeScript decision

TypeScript `6.0.3` was selected:

- The NestJS 12 CLI depends on TypeScript `~6.0.2`, confirming framework alignment.
- `typescript-eslint@8.74.0` supports TypeScript `>=4.8.4 <6.1.0`.
- A temporary fixture compiled NestJS 12 decorators with `experimentalDecorators` and
  `emitDecoratorMetadata` and emitted `design:paramtypes` metadata.
- A deliberate strictness violation failed with `TS18048`, proving `strict` behavior was active.

TypeScript 6 migration details discovered during verification:

- `rootDir` must be explicit when `outDir` is used.
- Node packages must set `"types": ["node"]` in their application-level `tsconfig`.
- These are application-level settings and will be applied in Stage 1.

A TypeScript 5.x fallback was prepared conceptually but was not needed.

### Port conflicts

The following host ports were occupied by unrelated containers and were not stopped, removed, or
modified:

| Port   | Observed owner/use                                 |
| ------ | -------------------------------------------------- |
| `5432` | Existing PostgreSQL listener                       |
| `5433` | Existing `hackmatch-pg-local` PostgreSQL container |
| `6379` | Existing Redis listener                            |
| `6380` | Existing `openwisp-notifications-redis` container  |

Proposed ports for later checkpoints, verified free at inspection time and subject to rechecking:

- PostgreSQL host port: `5434`
- API port: `4000`
- Frontend development port: `5173`

No Docker infrastructure was created in Stage 0.

## Delivered files

| Path                                    | Purpose                                                            |
| --------------------------------------- | ------------------------------------------------------------------ |
| `.editorconfig`                         | Shared whitespace and line-ending conventions                      |
| `.gitignore`                            | Ignores dependencies, build output, secrets, logs, and local files |
| `.nvmrc`                                | Pins Node.js `24.23.0`                                             |
| `.npmrc`                                | Enforces engine versions and exact dependency saves                |
| `.prettierignore`                       | Excludes generated and dependency files from formatting            |
| `.prettierrc.json`                      | Shared formatting rules                                            |
| `eslint.config.mjs`                     | ESLint 10 flat configuration                                       |
| `package.json`                          | Root workspace metadata, pins, scripts, and dev dependencies       |
| `pnpm-lock.yaml`                        | Reproducible dependency lockfile                                   |
| `pnpm-workspace.yaml`                   | Declares future `apps`, `packages`, and `examples` workspaces      |
| `tsconfig.base.json`                    | Shared strict TypeScript settings                                  |
| `LICENSE`                               | MIT License, Kartik Mohan, 2026                                    |
| `README.md`                             | Project entry point and setup instructions                         |
| `PRODUCT_VISION.md`                     | Product problem, principles, scope, and distribution model         |
| `ROADMAP.md`                            | 14-day development sequence and sequencing rules                   |
| `PROJECT_STATUS.md`                     | Current state, limitations, and next checkpoint                    |
| `AGENTS.md`                             | Operating rules for future coding agents                           |
| `docs/adr/0001-initial-architecture.md` | Initial architecture decisions                                     |
| `docs/architecture/README.md`           | Architecture documentation index                                   |
| `docs/learning/README.md`               | Learning-note conventions                                          |
| `docs/FUTURE_OPPORTUNITIES.md`          | Deferred opportunities, explicitly not commitments                 |
| `docs/book/RESUMABLE_BOOK.json`         | Provisional permanent engineering book                             |
| `docs/stages/STAGE_00_FOUNDATION.md`    | This checkpoint record                                             |

No `apps/`, `packages/`, `examples/`, or `tests/` directories were created because they would be
empty. The workspace globs allow them to be added when they contain real code.

## Important configuration decisions

- **ESM root:** `package.json` uses `"type": "module"`. NestJS 12 is also ESM (`"type": "module"`),
  so NodeNext is a compatible default. Application packages may override module settings if a
  concrete incompatibility appears; that would require documentation.
- **Strict TypeScript:** Strictness is enabled in the shared base. No flag in the `strict` family
  was weakened. `skipLibCheck` is enabled only for third-party declaration files to avoid
  dependency noise and improve check time; project source remains fully checked. Framework-specific
  settings such as decorators, `rootDir`, `outDir`, and Node types belong in application-level
  configs.
- **No test script:** A `test` script would currently be misleading. Tests and Vitest arrive with
  the first executable behavior.
- **Corepack-aware scripts:** Recursive scripts call `corepack pnpm` so verification works without
  a globally installed pnpm shim.
- **Exact dependencies:** Development dependencies are pinned exactly and the lockfile is committed
  as part of the foundation.
- **No CI or Docker yet:** Both are deferred until there is something meaningful to build or run.

## Commands executed

```bash
# Inspection (read-only)
uname -a
node --version
npm --version
pnpm --version
corepack --version
docker --version
docker compose version
git status
npm view <package> ...
ss -ltn

# Toolchain
bash -lc 'source ~/.nvm/nvm.sh; nvm install 24.23.0; nvm use 24.23.0'
corepack pnpm --version
corepack pnpm install

# Formatting and quality
corepack pnpm run format
corepack pnpm run format:check
corepack pnpm run lint

# Workspace typecheck (no-op at Stage 0)
corepack pnpm run typecheck

# Strict TypeScript fixture in /tmp/opencode/resumable-tscheck
./node_modules/.bin/tsc -p tsconfig.json
./node_modules/.bin/tsc -p tsconfig.json   # with an intentional strict violation; expected failure

# Final verification
corepack pnpm install --frozen-lockfile
node -e "JSON.parse(require('node:fs').readFileSync('docs/book/RESUMABLE_BOOK.json', 'utf8'))"
corepack pnpm run verify
```

## Verification results

| Check                                | Result                                 |
| ------------------------------------ | -------------------------------------- |
| Node `24.23.0` installed             | Passed; checksum matched               |
| pnpm `10.34.9` through Corepack      | Passed                                 |
| `corepack pnpm install`              | Passed; lockfile generated             |
| Prettier write                       | Passed                                 |
| Prettier check                       | Passed                                 |
| ESLint                               | Passed with no findings                |
| Root typecheck                       | Passed as a no-op; no projects matched |
| Strict TypeScript fixture            | Passed                                 |
| NestJS decorator metadata            | Passed; `design:paramtypes` emitted    |
| Negative strictness test             | Failed as expected with `TS18048`      |
| Automated tests                      | Not applicable; none exist             |
| Frozen lockfile install              | Passed                                 |
| JSON book validation                 | Passed                                 |
| Final post-documentation format/lint | Passed                                 |

No successful automated test run is claimed. Stage 0 contains no application code to test.

## Problems encountered and resolutions

1. **pnpm absent and Corepack incompatible with newer pnpm.** Resolved by pinning pnpm `10.34.9`
   and invoking Corepack directly. No global install was performed.
2. **Nested `pnpm` calls failed in scripts.** The initial scripts assumed `pnpm` was on `PATH`.
   They were changed to call `corepack pnpm`, preserving the no-global-install requirement.
3. **TypeScript 6 required `rootDir`.** The temporary fixture and future application configs must
   set it explicitly when emitting to `outDir`.
4. **TypeScript 6 did not automatically discover `@types/node` in the fixture.** The fixture set
   `"types": ["node"]`, matching NestJS 12's generated configuration.
5. **No owner-provided engineering book existed.** A clearly marked provisional book was created.

## Deferred items

- CI workflows.
- Vitest and Testcontainers.
- NestJS and Fastify scaffolding.
- PostgreSQL, Kysely, migrations, and Docker Compose.
- React/Vite/Tailwind/React Flow.
- Authentication.
- Execution engine and worker.
- CLI and SDK.
- OpenTelemetry and k6.

## Known limitations

- No application code, tests, or runtime behavior exists.
- `typecheck` and `build` are no-ops until workspace packages are added.
- The engineering book is provisional pending any owner-provided schema.
- The pnpm major version is intentionally conservative.
- Node 24 is a maintenance LTS line.
- The listed ports are only proposals and must be rechecked in Stage 1.
- Container state on the host may change independently of this repository.

## Recommended next checkpoint

Begin Day 1 only: scaffold the NestJS 12 API with Fastify, add PostgreSQL on host port `5434`
after rechecking availability, introduce Kysely and the first migration in `packages/database`, and
add the first meaningful tests. Do not begin the execution engine until Day 3.
