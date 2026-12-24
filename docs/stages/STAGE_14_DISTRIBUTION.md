# Stage 14 — TypeScript SDK, CLI, and Self-Hosted Distribution

- **Date:** 2026-12-09
- **Status:** Implemented and verified; committed locally
- **Baseline:** `6178d58` (Stages 0–13 + Audit 05)
- **Decision record:** [ADR 0019](../adr/0019-cli-sdk-self-hosting.md)
- **Next checkpoint:** Owner release review

The setup notes below record the original Stage 14 behavior. Current environment names use the
`RESUMABLE_` prefix. See the [CLI reference](../engineering/CLI_REFERENCE.md) and
[deployment reference](../engineering/DEPLOYMENT_REFERENCE.md) for current configuration.

## Implemented

### TypeScript SDK (`packages/sdk`)

- Zero-runtime-dependency ESM client for Node >= 20 using native fetch/streams.
- Typed contracts for health/auth, workflows/versions, runs/tasks/attempts/events, budgets/history,
  replays, approvals, operator resolutions, and SSE snapshots/events.
- API-key bearer auth, explicit workspace selection, `me()` discovery, request IDs, structured
  errors, timeouts, `AbortSignal`, bounded response bodies, and redirect refusal.
- Loopback-only HTTP; HTTPS required for remote hosts; URL credentials/query/fragment rejected.
- No automatic mutation retries; idempotency keys remain caller-controlled.
- Bounded SSE reconnection with decimal cursor/`Last-Event-ID`, event dedupe, snapshot
  replacement, terminal stop, and non-reconnecting auth/authorization revocation.
- Declarative workflow builder helpers; no eval or remote tool registration.

### CLI (`packages/cli`)

- `resumable` binary built on the SDK.
- Commands: help, version, init, doctor, workflow validate/publish/list, run start/list/status/watch/
  cancel/history/budget, approval list/decide, replay create/inspect, resolution inspect/submit.
- Human and JSON output; stable exit codes 0/1/2/3/4/5/6/7/130.
- Credentials only from `DURAFOW_API_KEY` or chmod-600 `DURAFOW_API_KEY_FILE`; config files reject
  API keys; no `--api-key` flag.
- Interactive/`--yes` confirmation for sensitive operator resolution.
- Ctrl+C abort, network/timeout/auth/config errors, actionable messages, credential redaction.

### Examples (`examples/sdk`)

Seven tested definitions/scripts: basic, mock LLM, checkpointed agent, human approval,
budget-constrained execution, GitHub PR fixture risk, and recorded-output replay. All use
deterministic providers/fixtures and require no paid credentials.

### Self-hosting

- Multi-stage API/worker Node images (`pnpm deploy --prod --legacy`) running as non-root `node`.
- Multi-stage web image using unprivileged nginx; SPA + same-origin `/api` proxy with SSE-safe
  buffering/timeouts.
- `compose.selfhosted.yaml`: internal PostgreSQL/API/worker, loopback-only web port, persistent
  volume, health checks, restart policies, resource limits, graceful stop periods.
- Explicit `migrate` service; API never migrates at startup.
- Worker-only provider/GitHub credentials; API container has none.
- `COOKIE_SECURE` local-HTTP override and trusted-proxy configuration.
- `scripts/selfhosted-build.sh` fallback for hosts without Compose buildx >= 0.17.
- `.env.selfhosted.example` and dedicated deployment/configuration references.

### Verification automation

- `tests/selfhosted/verify.mjs` builds isolated images, runs migrations, starts the packaged stack,
  registers/creates workspace/API key through the proxy, runs the credential-free quickstart,
  verifies SSE through nginx, retry/budget/GitHub/approval/replay paths, worker credential isolation,
  non-published PostgreSQL/API ports, restart persistence, and repeated no-op migration.
- Optional `RUN_PLAYWRIGHT=1` runs the four existing browser flows against the packaged proxy.
- Cleanup removes only the isolated test project/volume/images.

## Actual verification

- `corepack pnpm verify`: format, lint, build, typecheck, all Vitest suites.
- **53 files / 356 Vitest tests passed, 0 failed, 0 skipped** (see final gate record).
- SDK: 3 files, 10 tests. CLI: 1 file, 10 tests. API: 17 files, 88 tests including real SDK/CLI
  integration.
- Existing four Playwright flows pass against the development stack; optional packaged-proxy run
  passes the same four flows.
- `corepack pnpm test:selfhosted` passed 27 checks.
- Measured local packaged run: **266.1 s overall** including packaged Playwright (API 91.8 s, worker 70.7 s, web 43.0 s,
  migrate 9.3 s, start 7.7 s, Playwright 13.7 s, restart 15.1 s); **252.4 s** without packaged
  Playwright. Base images were already present. Excludes large initial image downloads; not a guarantee.
- Production dependency audit: no known vulnerabilities. Full audit remains four moderate dev-only
  Testcontainers advisories.
- Book/link validation recorded in the final Stage 14 report.

## Quickstart result

A fresh isolated Compose project successfully:

1. applied migrations `0001`–`0016`;
2. served web/API through the same-origin proxy;
3. registered a user, created a workspace, and issued a one-time API key;
4. published and ran basic, mock LLM, and checkpointed agent workflows;
5. observed live SSE snapshots/events through the proxy;
6. inspected flight-recorder history and model-call evidence;
7. demonstrated retry exhaustion and budget exhaustion;
8. ran the read-only GitHub fixture risk workflow through human approval;
9. created and inspected a recorded-output replay;
10. verified API/PostgreSQL were not host-published and provider/GitHub credentials were worker-only;
11. restarted the stack without deleting data and read the same run/replay;
12. reran migrations as a no-op.

## Commands

```bash
corepack pnpm verify
corepack pnpm test:selfhosted
RUN_PLAYWRIGHT=1 corepack pnpm test:selfhosted
corepack pnpm --filter @resumable/sdk test
corepack pnpm --filter @resumable/cli test
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml run --rm migrate
```

## Post-review hardening

A focused internal review found and fixed:

- Nginx now overwrites client `X-Forwarded-For` with `$remote_addr`; forged chains cannot bypass
  login/registration rate limits through the trusted proxy.
- `TRUST_PROXY` is loaded before Fastify adapter construction so `.env`-based deployments behave
  consistently.
- The web client reads both development and secure `__Host-` CSRF cookie names.
- The CLI refuses remote `baseUrl` values from the default project-local config, preventing a
  committed config from redirecting a user's API key.
- SDK timeouts now cover stalled response bodies.
- CLI stream failures map to documented exit 6 and expose the last cursor.
- `test:selfhosted` builds the CLI it invokes and strips host provider credentials from the
  isolated Compose environment.
- Compose supports an explicit `DATABASE_URL` for passwords containing URL delimiters.

## Learning material

Beginner concepts: SDK vs direct HTTP, API keys vs browser sessions, fetch-based SSE, same-origin
reverse proxying, explicit migrations, and named volumes. The engineering book contains the
beginner explanations, eight interview questions, five Socratic exercises, and five practical
challenges for this stage.

Socratic exercises:

1. Why reject remote plaintext HTTP and redirects in the SDK even if the API might accept a request?
2. Why can an API key not list workspaces or create API keys?
3. What breaks if SSE reconnect ignores the durable cursor/`Last-Event-ID`?
4. Why should API startup never run migrations automatically?
5. Why do API/web containers lack provider credentials while the worker has them?

Practical challenges:

1. Add a typed SDK read method with timeout/error/request-ID tests.
2. Add a CLI command with JSON output, conflict exit code, and credential redaction.
3. Force an SSE drop and prove cursor/dedupe recovery.
4. Run a fresh packaged install, restart without deleting data, and read a prior run.
5. Add a deployment guard against unsafe remote HTTP/TLS configuration.

## Not claimed

- npm publication or package-name availability.
- Public production deployment, TLS automation, multi-architecture images, Kubernetes, or hosted
  infrastructure.
- Generated OpenAPI clients.
- Browser-session SDK/workspace management.
- Automated backup/restore or destructive migration automation.
- Performance/throughput benchmarks.
