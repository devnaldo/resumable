# Stage 15 — Final security and correctness

- **Baseline:** `93f6641`, clean initial working tree, Stages 0–14.
- **Audit 03:** independently accepted for the local-first execution boundary after the stale-dispatch regression passed. [Evidence](AUDIT_03_DISTRIBUTED_EXECUTION.md)
- **Application, AI and distribution review:** [Final audit](../engineering/FINAL_SECURITY_AUDIT.md) · [Threat model](../engineering/THREAT_MODEL.md) · [Supply chain](../engineering/SUPPLY_CHAIN.md) · [ADR 0020](../adr/0020-release-credential-and-lease-boundaries.md)

## Changes and focused evidence

- Lease admission measures elapsed time across the database call. When needed, a fresh fenced
  renewal precedes executor dispatch. Competing independent workers preserved durable output after
  SIGKILL and SIGSTOP/SIGCONT. A stale completion from the original live process was rejected.
  The worker session now has a server-enforced idle transaction timeout. A real PostgreSQL test
  verified release of an advisory lock held by the idle client.
- Provider credentials require workspace grants. GitHub token use also requires an exact repo
  grant. Model requests enforce the output limit used for reservation, and reconciliation records
  saturation without rolling back durable state on database integer overflow. The 14-case budget
  integration suite includes reported usage saturation, incomplete provider usage, and stale model completion.
- Operator resolution requires current ownership in its write transaction. Streams reserve
  capacity before opening, retain CORS and request IDs, and drain at shutdown. The focused API
  run passed 10 tests across the stream and security files.
- The SDK resumes from delivered execution events, bounds stream frames and stalled reads, and
  keeps retries caller-controlled for mutations. The CLI protects implicit config and file-based
  credentials. The focused SDK and CLI tests passed 13 and 12 tests respectively.
- The packaged verifier strips inherited Compose settings. Nginx strips client forwarding metadata
  and installs its own trusted values. Current commands and configuration use `RESUMABLE_*`.
- The historical key-reveal screenshot is removed. The current browser test masks the key and
  revokes its fixture. The workspace label in the artifact identified one synthetic key in the
  existing local database. A narrowly scoped update revoked that key and retained its audit row.
  A follow-up count confirmed one matching row and zero active keys. The image from commit
  `33647f8` stays in local history and the other fixture keys were left alone.

## Release gates

| Command                                                                                       | Result                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm_config_workspace_concurrency=1 corepack pnpm verify`                                     | Format, lint, build and typecheck passed. 374 Vitest tests across 53 files passed, with zero failures or skips.                                                                                                                     |
| `corepack pnpm --filter @resumable/web test:e2e`                                              | 4 flows passed in 10.9 s with independently started API, worker, Vite, and disposable PostgreSQL.                                                                                                                                   |
| `RUN_PLAYWRIGHT=1 corepack pnpm test:selfhosted`                                              | 27 checks passed, including 4 packaged browser flows. Final verifier total 295.9 s with cached base images, including 119.8 s API build, 74.2 s worker build, 44.1 s web build, 9.1 s migration, 7.7 s startup, and 14.8 s restart. |
| `corepack pnpm audit --prod --json`                                                           | Zero production advisories.                                                                                                                                                                                                         |
| `corepack pnpm audit --json`                                                                  | Four moderate advisories in the Testcontainers development chain.                                                                                                                                                                   |
| `docker compose --env-file .env.selfhosted.example -f compose.selfhosted.yaml config --quiet` | Valid.                                                                                                                                                                                                                              |

The first packaged build failed on an ES2024 string method outside the worker's configured
TypeScript library. UTF-8 conversion now performs the replacement through Node's `Buffer`.
An initial development startup overlapped the build and failed while compiled modules were being
replaced. The documented development pass waited for those builds.

The initial full verification also timed out in the new process suspension case. The fixture had
only observed admission and was able to pause a client during its subsequent budget transaction.
The exact paused statement was unobserved. The orchestrator made the fixture wait for the
committed reservation and verified the production database timeout with a real connection. The
corrected focused process run passed both recovery cases. [Audit 03](AUDIT_03_DISTRIBUTED_EXECUTION.md)

The documented residual boundary is a trusted single host. The audit found no reason to relax
lease fencing, unsafe-effect reconciliation, workspace checks, or the recorded-output replay model.
