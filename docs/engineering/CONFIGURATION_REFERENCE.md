# Configuration Reference

All values are process environment variables. Docker Compose reads them from
`.env.selfhosted`; local development uses `.env`/package env files. Never commit real secrets.

## Database

| Variable                            | Default  | Notes                                       |
| ----------------------------------- | -------- | ------------------------------------------- |
| `DATABASE_URL`                      | required | PostgreSQL URL; never logged/returned       |
| `DATABASE_POOL_MAX`                 | `10`     | 1–50; worker concurrency must not exceed it |
| `DATABASE_CONNECTION_TIMEOUT_MS`    | `5000`   | 100–60000                                   |
| `DATABASE_IDLE_TIMEOUT_MS`          | `30000`  | 1000–300000                                 |
| `DATABASE_READINESS_TIMEOUT_MS`     | `2000`   | readiness probe deadline                    |
| `DATABASE_READINESS_MAX_CONCURRENT` | `1`      | 1–10                                        |

## API

| Variable                           | Default                        | Notes                                                            |
| ---------------------------------- | ------------------------------ | ---------------------------------------------------------------- |
| `NODE_ENV`                         | `production`                   | `development`, `test`, `production`                              |
| `HOST`                             | `127.0.0.1`                    | containers set `0.0.0.0`                                         |
| `PORT`                             | `4000`                         | internal API port                                                |
| `LOG_LEVEL`                        | `info`                         | fatal/error/warn/info/debug/trace/silent                         |
| `CORS_ORIGINS`                     | empty                          | exact comma-separated origins; empty disables CORS; `*` rejected |
| `COOKIE_SECURE`                    | derived (`true` in production) | set `false` only for loopback HTTP                               |
| `TRUST_PROXY`                      | `false`                        | trust same-host `X-Forwarded-*`; packaged stack sets true        |
| `SESSION_TTL_HOURS`                | `168`                          | 1–720                                                            |
| `AUTH_RATE_LIMIT_MAX`              | `10`                           | per IP+account login attempts                                    |
| `AUTH_LOGIN_IP_RATE_LIMIT_MAX`     | `30`                           | per IP login attempts                                            |
| `AUTH_REGISTRATION_RATE_LIMIT_MAX` | `30`                           | per IP registrations                                             |
| `AUTH_RATE_LIMIT_WINDOW_SECONDS`   | `60`                           | 1–86400                                                          |

Production secure cookies use `__Host-resumable_session`/`__Host-resumable_csrf` with `Secure`.
`COOKIE_SECURE=false` uses non-prefixed cookies for local HTTP. Remote deployments must use HTTPS.

## Worker

| Variable                      | Default   | Notes                             |
| ----------------------------- | --------- | --------------------------------- |
| `WORKER_ID`                   | generated | 1–100 chars, safe PostgreSQL text |
| `WORKER_CONCURRENCY`          | `4`       | 1–32; ≤ database pool             |
| `WORKER_LEASE_MS`             | `30000`   | 1000–300000                       |
| `WORKER_POLL_INTERVAL_MS`     | `500`     | 50–10000                          |
| `WORKER_POLL_MAX_INTERVAL_MS` | `5000`    | 500–60000, ≥ base                 |
| `WORKER_RECOVERY_INTERVAL_MS` | `5000`    | 100–60000                         |
| `WORKER_RECOVERY_BATCH_SIZE`  | `20`      | 1–100                             |
| `WORKER_SHUTDOWN_DEADLINE_MS` | `15000`   | 1000–60000                        |
| `LOG_LEVEL`                   | `info`    | worker JSON logs                  |

For worker database sessions, PostgreSQL ends any transaction that sits idle between statements
for longer than `WORKER_LEASE_MS`, capped at 30 seconds. This releases locks held by a stalled
worker's open connection. API and migration sessions use their usual connection settings.

## Operational metrics

`OPERATIONAL_METRICS_INTERVAL_MS` configures metrics logs for API and worker processes. Its default
is `0`, which disables periodic metrics logs. Enable with an interval from `1000` to `300000`
milliseconds. Set `LOG_LEVEL=info` or a more verbose level to see the records locally.

## Providers (worker-only)

| Variable                       | Default                                            | Notes                                                          |
| ------------------------------ | -------------------------------------------------- | -------------------------------------------------------------- |
| `OPENAI_API_KEY`               | empty/unset                                        | never set on API/web containers                                |
| `OPENAI_BASE_URL`              | `https://api.openai.com/v1`                        | HTTPS or loopback HTTP; no credentials/query/fragment          |
| `OPENAI_MAX_TOKENS_FIELD`      | `max_completion_tokens`                            | or `max_tokens`                                                |
| `GEMINI_API_KEY`               | empty/unset                                        | worker-only                                                    |
| `GEMINI_BASE_URL`              | `https://generativelanguage.googleapis.com/v1beta` | safe URL policy                                                |
| `LLM_CREDENTIAL_WORKSPACE_IDS` | empty                                              | comma-separated UUIDs allowed to use configured live providers |
| `LLM_REQUEST_TIMEOUT_MS`       | `60000`                                            | 1000–300000                                                    |
| `LLM_MAX_REQUEST_BYTES`        | `120000`                                           | 1000–120000                                                    |
| `LLM_MAX_RESPONSE_BYTES`       | `120000`                                           | 1000–120000                                                    |
| `LLM_MAX_OUTPUT_TOKENS`        | `200000`                                           | 1–200000                                                       |
| `LLM_MAX_TOOL_ARGUMENT_BYTES`  | `65536`                                            | 1000–65536                                                     |

Empty-string optional secrets are treated as unset by the worker. A worker configured with an
OpenAI or Gemini key requires at least one workspace UUID in `LLM_CREDENTIAL_WORKSPACE_IDS`.
Create an approved workspace first and use its ID. The credential-free `simulated` and
`fixture-risk` providers remain available to all workspaces. Workflow definitions can request an
explicit standalone model output limit. Agent calls and standalone calls with no explicit value
use the smaller of `1,024` and `LLM_MAX_OUTPUT_TOKENS`.

## GitHub (worker-only)

| Variable                    | Default                       | Notes                                                                 |
| --------------------------- | ----------------------------- | --------------------------------------------------------------------- |
| `GITHUB_TOKEN`              | empty/unset                   | fine-grained, PR read + contents read                                 |
| `GITHUB_TOKEN_REPOSITORIES` | empty                         | JSON object mapping workspace UUIDs to exact `owner/repository` names |
| `GITHUB_API_BASE_URL`       | `https://api.github.com`      | safe URL policy                                                       |
| `GITHUB_REQUEST_TIMEOUT_MS` | `15000`                       | 1000–120000                                                           |
| `GITHUB_MAX_FILES`          | `300`                         | 1–3000                                                                |
| `GITHUB_MAX_DIFF_BYTES`     | `200000`                      | 1000–1000000                                                          |
| `GITHUB_DEMO_FIXTURE`       | `false` (Compose sets `true`) | deterministic `resumable/demo`, no network                            |

GitHub access is read-only. Configure `GITHUB_TOKEN_REPOSITORIES` when setting `GITHUB_TOKEN`, for
example `{"11111111-1111-4111-8111-111111111111":["acme/repository"]}`. Use the actual workspace UUID
and repository name. Unlisted workspace and repository pairs use anonymous access. All replicas use
the operator's configured policy. Repository content remains untrusted data that can enter run
history or be sent to a model by authorized workflows.

## SDK / CLI

| Variable                 | Default                        | Notes                                                        |
| ------------------------ | ------------------------------ | ------------------------------------------------------------ |
| `RESUMABLE_BASE_URL`     | `http://127.0.0.1:4000/api/v1` | SDK/CLI API root                                             |
| `RESUMABLE_API_KEY`      | unset                          | never pass on argv                                           |
| `RESUMABLE_API_KEY_FILE` | unset                          | chmod 600 required; mutually exclusive with env key          |
| `RESUMABLE_WORKSPACE_ID` | unset                          | required for workspace-scoped CLI calls                      |
| `RESUMABLE_CONFIG`       | `.resumable.json`              | non-secret config path                                       |
| `RESUMABLE_WEB_URL`      | `http://127.0.0.1:5173`        | Playwright base URL                                          |
| `RUN_PLAYWRIGHT`         | `0`                            | set `1` to include browser flows in self-hosted verification |
| `KEEP_SELFHOSTED`        | `0`                            | set `1` to retain the isolated verification stack            |

## Compose deployment

| Variable                                              | Default                                |
| ----------------------------------------------------- | -------------------------------------- |
| `RESUMABLE_PORT`                                      | `8080` (loopback-published)            |
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | `resumable` / local-only / `resumable` |
| `RESUMABLE_API_IMAGE`                                 | `resumable-api:local`                  |
| `RESUMABLE_WORKER_IMAGE`                              | `resumable-worker:local`               |
| `RESUMABLE_WEB_IMAGE`                                 | `resumable-web:local`                  |
| `POSTGRES_MEMORY_LIMIT` / `POSTGRES_CPUS`             | `1g` / `1.0`                           |
| `API_MEMORY_LIMIT` / `API_CPUS`                       | `512m` / `1.0`                         |
| `WORKER_MEMORY_LIMIT` / `WORKER_CPUS`                 | `768m` / `1.0`                         |
| `WEB_MEMORY_LIMIT` / `WEB_CPUS`                       | `128m` / `0.5`                         |
| `MIGRATE_MEMORY_LIMIT` / `MIGRATE_CPUS`               | `256m` / `0.5`                         |

## Pricing

Model pricing is database state (`model_pricing`), not an environment variable. No pricing-management
API/UI exists yet; operators configure it explicitly. The mock provider and fixture risk provider do
not require pricing rows for the credential-free demo.

## Secrets

- API keys: create in the web UI, show once, store in a secret manager/environment/file.
- Provider/GitHub tokens: worker-only environment.
- PostgreSQL password: `.env.selfhosted` chmod 600 or an external secret mechanism.
- Never commit `.env*` files, dumps, logs, or API keys.
