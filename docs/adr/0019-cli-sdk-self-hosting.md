# ADR 0019: TypeScript SDK, CLI, and Self-Hosted Distribution

- **Status:** Accepted
- **Date:** 2026-12-09
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 14
- **Baseline:** `6178d58` (Stages 0–13 + Audit 05)

This ADR records the original environment names. Current settings use the `RESUMABLE_` prefix.
See the [configuration reference](../engineering/CONFIGURATION_REFERENCE.md).

## Context

Resumable has a complete HTTP API and web workspace but no first-class programmatic or terminal
client and no packaged self-hosted deployment. Stage 14 must expose the existing verified contract
without inventing endpoints, preserve API-key/cookie security, provide a reproducible first-run
experience, and keep provider/GitHub credentials worker-local.

## Decisions

### 1. SDK is a zero-runtime-dependency, API-key-first ESM client

`packages/sdk` uses Node's native `fetch`, `AbortController`, Web Streams, and ESM. It does not
depend on NestJS, React, PostgreSQL, or the engine. Public request/response types mirror the actual
controllers and execution types. The SDK is private/not published; the package name is not claimed
as available on npm.

Workspace management and API-key creation are browser-session-only in the API, so the SDK supports
API-key operations plus `me()`. It does not pretend that an API key can list workspaces or create
keys. `workspaceId` is explicit configuration.

### 2. Transport is secure by default

HTTPS is required for non-loopback hosts; HTTP is accepted only for loopback development. URLs with
credentials, query strings, or fragments are rejected. `fetch` uses `redirect: 'error'`, so bearer
credentials cannot be forwarded to a redirect target. Responses are bounded, timeouts and
`AbortSignal` are supported, and structured errors preserve the API request ID. Mutation requests
are never retried automatically. Callers retry idempotent run starts/approval decisions/resolutions
with stable idempotency keys.

### 3. SSE is implemented as a bounded durable stream

The SDK uses fetch streaming rather than browser `EventSource`, so it can send the bearer header.
It parses SSE frames, keeps decimal event IDs as strings, replaces state from authoritative
snapshots, deduplicates events, reconnects with bounded backoff for transport/5xx failures, and
stops on terminal snapshots. Authentication/authorization revocation errors never reconnect.

### 4. Workflow helpers remain declarative

Typed builder helpers emit the same DAG JSON accepted by the API. They do not eval JavaScript,
execute arbitrary user code, or register remote tools. Server validation remains authoritative.

### 5. CLI uses the SDK and never accepts credentials in argv

`packages/cli` is a thin command layer over the SDK. API keys come from `DURAFOW_API_KEY` or a
chmod 600 `DURAFOW_API_KEY_FILE`; config files may contain base URL/workspace only. CLI flags cannot
carry API keys. Human and `--json` output are supported, with stable exit codes and credential
redaction. Operator resolution requires interactive confirmation or `--yes`; Ctrl+C aborts cleanly.

### 6. Distribution is a same-origin Compose stack

- Multi-stage Node images use `pnpm deploy --prod --legacy` and run as the non-root `node` user.
- The web image uses unprivileged nginx, serves the Vite build, and proxies `/api/` with buffering,
  caching, and long SSE timeouts disabled.
- PostgreSQL has no host port; only the web application is published on loopback by default.
- API/worker/web/PostgreSQL have health checks, restart policies, resource limits, and graceful
  stop periods. The database volume is persistent.
- Migrations run through an explicit `migrate` Compose service; API startup never migrates.
- Provider/GitHub credentials are passed only to the worker service.
- `COOKIE_SECURE` allows local HTTP self-hosting while defaulting to secure `__Host-` cookies in
  production. Remote deployments must use HTTPS and set it to true.
- `TRUST_PROXY` is enabled only for the packaged same-host reverse proxy so client IPs and secure
  request context are derived from trusted forwarding headers.
- Nginx overwrites client-supplied `X-Forwarded-For` with `$remote_addr`; the API must never trust
  arbitrary client forwarding chains.
- The web client accepts both `resumable_csrf` and `__Host-resumable_csrf`, so secure-cookie
  deployments retain CSRF mutations.
- The CLI refuses a remote `baseUrl` from the default project-local `.resumable.json`; remote
  endpoints require an explicit env/flag/config path. This prevents a committed config from
  redirecting a user's API key.
- SDK timeouts cover response-body reads, and the self-hosted verifier strips host provider
  credentials before invoking Compose.

## Consequences

### Positive

- Developers get typed SDK/CLI access to every implemented API capability.
- Credential-bearing requests cannot follow redirects or use remote plaintext HTTP.
- SSE reconnect/cursor behavior is durable and bounded.
- One command set builds, migrates, starts, restarts, and verifies a local installation.
- Provider secrets never enter the API/web containers.
- The credential-free quickstart covers mock LLM, agent, budget, GitHub fixture, approval, retry,
  flight recorder, replay, proxy SSE, and restart persistence.

### Negative and limiting

- The SDK/CLI are private workspace packages; no npm publication or package-name availability claim.
- No generated OpenAPI client; contracts are manually maintained against controllers/types.
- No browser-session SDK; workspace/API-key management remains web-only.
- No multi-architecture image claim, TLS termination bundle, Kubernetes manifests, or hosted deploy.
- Compose image builds require buildx >= 0.17; `scripts/selfhosted-build.sh` is the fallback.
- PostgreSQL backup/restore is documented, not automated.
- SSE still polls PostgreSQL per connection; no multi-process fan-out.
