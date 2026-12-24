# Distribution Architecture

Stage 14 adds a TypeScript SDK, terminal CLI, and a same-origin self-hosted Compose stack. The HTTP
API remains the only authority; the SDK/CLI never bypass authentication, validation, budgets, or
execution guarantees.

## CLI → SDK → API → PostgreSQL → worker

```mermaid
flowchart LR
  CLI["resumable CLI\npackages/cli"] -->|typed methods| SDK["TypeScript SDK\npackages/sdk"]
  SDK -->|Bearer API key\nJSON / SSE| API["NestJS API\napps/api"]
  API -->|workspace-scoped SQL| PG[("PostgreSQL 18.7")]
  API -->|enqueue durable runs/tasks| PG
  WORKER["Worker\napps/worker"] -->|claim / lease / execute| PG
  WORKER -->|provider + GitHub credentials\nworker-local only| EXT["LLM / GitHub"]
  PG -->|durable events| API
  API -->|snapshot + execution events| SDK
  SDK --> CLI
  WEB["React web\napps/web"] -->|same-origin /api| API
```

## Container architecture

```mermaid
flowchart TB
  subgraph Host["Docker host (loopback by default)"]
    WEB["web\nnginx unprivileged :8080\nserves SPA + /api proxy"]
    API["api\nNode non-root :4000"]
    WORKER["worker\nNode non-root"]
    MIGRATE["migrate\none-shot explicit profile"]
    PG[("postgres\ninternal only :5432\nnamed volume")]
    WEB -->|internal network| API
    API -->|internal network| PG
    WORKER -->|internal network| PG
    MIGRATE -->|explicit migration| PG
    USER["Browser / CLI / SDK"] -->|"127.0.0.1:${RESUMABLE_PORT}"| WEB
  end
  PROVIDERS["OpenAI / Gemini / GitHub"] -.->|worker credentials only| WORKER
```

## Reverse-proxy request lifecycle

```mermaid
sequenceDiagram
  participant B as Browser / SDK
  participant N as nginx (web)
  participant A as API
  participant P as PostgreSQL
  B->>N: GET /api/v1/...
  N->>A: proxy /api/ (Host, X-Forwarded-*, no buffering)
  A->>P: workspace-scoped query/transaction
  P-->>A: result / durable events
  A-->>N: JSON or text/event-stream
  N-->>B: same-origin response
  Note over N: SSE: proxy_buffering off, cache off, 1h read/send timeout
```

## SDK authentication and transport

```mermaid
sequenceDiagram
  participant C as CLI/SDK caller
  participant S as ResumableClient
  participant A as Resumable API
  C->>S: createClient({baseUrl, apiKey, workspaceId})
  S->>S: reject non-loopback HTTP, credentials, query/fragment
  C->>S: typed request
  S->>A: Authorization: Bearer df_... + JSON/SSE
  A-->>S: data + x-request-id
  S-->>C: typed data or ResumableApiError
  Note over S: redirect:'error', bounded body, timeout, AbortSignal, no mutation retry
```

## SSE reconnection and cursor

```mermaid
sequenceDiagram
  participant S as SDK streamRun
  participant A as API stream
  participant P as PostgreSQL
  S->>A: GET /stream?after=cursor
  A->>P: snapshot + events after cursor
  A-->>S: snapshot (lastEventId)
  loop durable events
    A-->>S: execution id + data
    S->>S: dedupe id, advance decimal cursor
    A-->>S: fresh snapshot
  end
  A--xS: transport/5xx interruption
  S->>S: bounded backoff
  S->>A: reconnect with after=cursor + Last-Event-ID
  A-->>S: snapshot + missed events
  A-->>S: authentication_revoked / authorization_revoked
  S->>S: stop (never reconnect on auth revocation)
```

## Installation and migration lifecycle

```mermaid
flowchart TD
  CLONE["Clone repository"] --> CONFIG["Copy .env.selfhosted.example\nset password / port / COOKIE_SECURE"]
  CONFIG --> BUILD["Build images\nscripts/selfhosted-build.sh\nor docker compose build"]
  BUILD --> MIGRATE["Explicit migration\ndocker compose run --rm migrate"]
  MIGRATE --> UP["docker compose up -d"]
  UP --> HEALTH["Wait for API/web health"]
  HEALTH --> OPEN["Open http://127.0.0.1:8080"]
  OPEN --> REGISTER["Register / create workspace / API key"]
  REGISTER --> SDK["Publish workflow with SDK or CLI"]
  SDK --> DEMO["Run mock provider workflow\nwatch SSE, inspect history, replay"]
  UP --> RESTART["Restart services\nwithout deleting volume"]
  RESTART --> PERSIST["Runs/replays remain"]
  MIGRATE -->|repeat| NOOP["No migrations to execute"]
```

## Security boundaries

- API keys are sent only to the API through the same-origin proxy or a configured HTTPS API URL.
- Provider/GitHub credentials are present only in the worker container environment.
- PostgreSQL is never published to the host in the packaged stack.
- `COOKIE_SECURE=false` is only for loopback HTTP; remote deployments must use TLS and set it true.
- The SDK rejects redirects, non-loopback HTTP, URL credentials, and malformed base URLs.
- The CLI never accepts API keys as arguments and rejects keys stored in config files.
