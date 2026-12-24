# Security threat model

Resumable V1 is a local-first execution engine. Its packaged boundary is one operator-controlled
host, one PostgreSQL database, and one set of trusted Resumable services. The release audit assesses
that boundary. The table describes supported deployment assumptions.

| Deployment                     | Users and infrastructure                                                                | Trust assumptions                                                                                                                                                                                                                                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trusted local development      | Developer, loopback API and database, deterministic fixtures                            | The developer controls their OS account, checkout, containers, and processes. Local HTTP is limited to loopback. Same-host applications may have access to loopback and must be trusted.                                                                                                                             |
| Single-host self-hosting       | Small group of trusted collaborators, packaged proxy and durable volume                 | The operator controls the host, Docker network, images, PostgreSQL, workspace invitations, backups, and credential grants. Remote access requires a trusted TLS terminator and restricted network access. All members of a granted workspace with execution access can use that workspace's configured capabilities. |
| Public multi-tenant deployment | Arbitrary registrations, untrusted tenants, hostile traffic, and compliance obligations | Unsupported in V1. The process-local rate limiter, shared database and worker processes, shared resource budgets, and host-managed credentials result in shared failure domains.                                                                                                                                     |

## Assets and principals

- **Identity and capabilities.** Password hashes, opaque session and CSRF tokens, scoped API keys,
  workspace roles, worker provider keys, GitHub tokens, the PostgreSQL connection string, and
  operator-managed provider and repository grants.
- **Durable data.** Workflow definitions and versions, run inputs and outputs, state transitions,
  model and tool transcripts, approvals and attestations, events, replay records, and backups.
- **Accounting and availability.** External token spend and rate quotas, run budgets and
  reservations, queue capacity, live stream slots, and the ability to recover after a crash.
- **Principals.** Unauthenticated HTTP clients, workspace members and owners, automation using a
  scoped key, an operator administering the host and database, and the worker role. Untrusted
  data can come from a workflow author, a pull-request contributor, a remote provider, or a
  checkout loaded by the CLI. A compromised host, database administrator, or operator has access
  to information below the application authorization boundary.

## Entry points and boundaries

| Entry point                                           | Boundary and implemented control                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Residual risk                                                                                                                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser registration, login, logout, and API sessions | Argon2id hashes with bounded native work, opaque session tokens checked against stored digests, expiry and revocation, `HttpOnly` session cookies, `SameSite=Lax`, production `Secure` and `__Host-` names, CSRF cookie/header/session binding for authenticated browser writes, and exact configured CORS origins. [Auth guard](../../apps/api/src/auth/auth.guard.ts) · [Password service](../../apps/api/src/auth/password.service.ts) · [Cookie service](../../apps/api/src/auth/cookie.service.ts)                                                                                                                                                                   | Browser or host compromise can act as the user. Auth rate limits are process-local. MFA, recovery and hosted identity are outside V1.                                           |
| Reverse proxy and health endpoints                    | Packaged nginx exposes its loopback web port and forwards API requests to a non-host-published API. It overwrites forwarded IP/protocol headers. Health reveals liveness and database readiness without connection credentials. [Compose](../../compose.selfhosted.yaml) · [Nginx](../../docker/web/nginx.conf) · [Health controller](../../apps/api/src/health/health.controller.ts)                                                                                                                                                                                                                                                                                     | Keep the internal network free of untrusted containers. A replacement or outer proxy must preserve the forwarding and TLS boundary.                                             |
| Workspace, workflow, run, approval and replay APIs    | Resource queries carry workspace scope, API keys have workspace and scopes, writes revalidate authorization where required by their transaction, and owner resolutions require the current owner role and, for API keys, an explicit resolution scope. Workflow processing is declarative and validates immutable versions and their DAG. PostgreSQL access uses parameterized Kysely queries. [Workspace guard](../../apps/api/src/workspaces/workspace.guard.ts) · [Write authorization](../../apps/api/src/auth/workspace-authorization.ts) · [Workflow validation](../../packages/engine/src/validation.ts) · [Runs service](../../apps/api/src/runs/runs.service.ts) | An authorized user can submit costly work and sensitive data. Workspace isolation depends on API and database invariants in the shared service.                                 |
| Run event stream, dashboard and history               | SSE checks admission and periodically revalidates the caller, bounds connection counts and cursors, and reads durable events with workspace-scoped queries. History bounds and redacts common credential keys. The React dashboard renders execution text as data. [SSE service](../../apps/api/src/runs/run-stream.service.ts) · [History](../../packages/execution/src/history.ts) · [Timeline](../../apps/web/src/components/Timeline.tsx)                                                                                                                                                                                                                             | Revocation can take a bounded revalidation interval on an existing stream. JSON key redaction cannot recognize arbitrary secrets inside prompts, tool output, or error strings. |
| SDK and CLI                                           | Bearer-key transport requires HTTPS for remote endpoints and refuses redirects. Project-local config is limited in where it can send credentials. The SDK bounds responses and stream frames. CLI credentials live in the environment or a protected explicit credential file. [SDK client](../../packages/sdk/src/client.ts) · [SDK stream parser](../../packages/sdk/src/sse.ts) · [CLI config](../../packages/cli/src/config.ts)                                                                                                                                                                                                                                       | A trusted override can explicitly send credentials to the configured origin. Machine and terminal history access are outside the HTTP boundary.                                 |
| PostgreSQL, workers and local backups                 | The packaged PostgreSQL port is internal. Transactions, fencing, state constraints, and immutable evidence protect execution state across processes. API and worker containers run as an unprivileged user. Explicit migrations run before service startup. [Database migrations](../../packages/database/src/migrations/index.ts) · [Execution store](../../packages/execution/src/store.ts) · [Node image](../../docker/node.Dockerfile) · [Deployment reference](DEPLOYMENT_REFERENCE.md)                                                                                                                                                                              | The PostgreSQL volume, database administrator, Docker daemon, and dumps can access persisted payloads. The operator protects backups and host storage.                          |

## AI data and authority

- **Worker to model provider.** Workflow definitions select a registered provider by name. They
  cannot supply a credential or change configured egress destinations. A configured live key
  requires a worker-side workspace UUID allowlist. A grant permits use of the configured live
  providers by that workspace. Provider base URLs are operator-trusted, require HTTPS except for
  loopback HTTP fixtures, and reject credentials, queries, and fragments. Requests refuse redirects.
  Provider requests can contain run data and prior tool results. The provider and its retention
  policy are a data boundary. One provider account can still be shared by multiple explicitly
  granted workspaces. [Worker registry](../../apps/worker/src/llm.ts) · [Provider URL validation](../../packages/llm/src/base-url.ts) · [HTTP transport](../../packages/llm/src/http.ts)
- **Worker to GitHub.** An operator maps each approved workspace UUID to exact `owner/repository`
  names. Requests outside the grant use anonymous access. Requests use the configured base URL and
  read-only pull-request endpoints with redirect refusal. Pagination creates each next request from
  the original repository and PR number. Link headers only control whether bounded pagination
  continues. External bodies, timeouts, page counts, file counts, and returned patches are bounded.
  Use a fine-grained, read-only credential limited to approved repositories. A workspace with a
  grant may keep copies of the fetched data in execution history after that grant is removed.
  [GitHub fetcher](../../apps/worker/src/github.ts) · [Worker configuration](CONFIGURATION_REFERENCE.md#github-worker-only) · [GitHub pagination contract](https://docs.github.com/en/rest/using-the-rest-api/using-pagination-in-the-rest-api?apiversion=2022-11-28)
- **Repository content to model.** Titles, bodies, filenames, and diffs are untrusted data. The
  fixture example identifies this boundary in its instructions and has a deterministic heuristic
  detector. Model outputs can still be influenced by repository content and can contain false or
  misleading findings. The shipped risk workflow has no model-callable tools and requires an
  authorized human decision before finalizing its report. It cannot write to GitHub. [Fixture workflow](../../examples/workflows/github-pr-risk.json) · [Fixture provider](../../apps/worker/src/risk-fixture.ts)
- **Model to tools.** The runtime intersects requested tool names with the configured agent
  allowlist and worker registry. It checks tool argument shape and byte limits before execution and
  validates bounded outputs. Built-in agent tools are a bounded calculator, JSON transformation,
  mock lookup, and simulated effect. They run trusted TypeScript inside the worker process. Remote
  tool installation, user-submitted scripts, shell execution, and credential delegation are outside
  the V1 boundary. Provider-requested JSON schemas are format guidance and never grant authority.
  [Agent executor](../../packages/agent/src/executor.ts) · [Tool registry](../../packages/agent/src/tools.ts) · [Argument validation](../../packages/agent/src/schema.ts)
- **Model charge and retry.** Model-call admission and estimated cost reservations commit before the
  provider call. Reconciliation uses complete provider-reported token totals and retains reserved
  cost estimates for incomplete pricing breakdowns or ambiguous charges. Gemini thought tokens
  contribute to the output-token estimate when reported. Explicit request token ceilings bound
  requested model output.
  If accounting exceeds a storage limit, reconciliation records saturation and blocks new calls
  against the exhausted run counter. Unknown outcomes preserve the dispatched evidence and do not
  automatically repeat an unsafe effect. Run budgets use estimated pricing, and verified provider
  invoices and provider idempotency are outside V1. [Model executor](../../packages/llm/src/executor.ts) · [Execution store](../../packages/execution/src/store.ts) · [Gemini pricing](https://ai.google.dev/gemini-api/docs/pricing)
- **Human and replay boundaries.** Approval decisions are workspace-scoped, persisted, and checked
  against the current principal and scope. An owner attestation records the operator's judgment
  and can resume eligible execution. Replay reconstructs recorded output from the scoped run and
  exact workflow version, without a provider or tool invocation. [Approval service](../../apps/api/src/approvals/approvals.service.ts) · [Replay](../../packages/execution/src/replay.ts)

## Residual risks for operators

The operator must protect workflow prompts, GitHub content, execution history, and durable backups
as sensitive data. A credential grant authorizes the target workspace to use a shared provider
account, and a user with access to that workspace may copy results. The worker environment is
available to privileged host operators. Provider contracts and enterprise GitHub compatibility can
change. Fixture tests exercise the local runtime and HTTP boundary. They provide no evidence about
paid-provider billing, public TLS termination, hostile tenancy, or host compromise.
