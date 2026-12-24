# ADR 0017: Live Execution Dashboard and SSE Flight Recorder

- **Status:** Accepted
- **Date:** 2026-12-09
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 13

## Context

The dashboard must show a workflow DAG, live task states, approvals, budgets, flight-recorder
evidence, and replay without polling every client independently or introducing an unbounded in-memory
event bus. PostgreSQL execution events are the durable source of truth.

## Decisions

### 1. SSE is a bounded view over durable PostgreSQL events

`GET /workspaces/:workspaceId/runs/:runId/stream?after=` is authenticated by the existing session or
API key guards and revalidated every five seconds. On connect it writes an initial `snapshot` event
(run, tasks, budget, approvals, `lastEventId`) and then polls durable `execution_events` after the
cursor every 500 ms. Each event is written with `id:`; after a batch, a fresh `snapshot` is emitted
from PostgreSQL. The client can reconnect with `after`/`Last-Event-ID` and never relies on a local
event cache. A late event that is already reflected in the snapshot is harmless because snapshots
are authoritative and events are idempotent by id.

The process enforces 100 total connections and 20 per workspace, 15-second heartbeats, 1 MiB
writable-backlog closure, disconnect cleanup, and authorization revalidation. Slow clients are
closed rather than queued without bound. The implementation uses polling, not `LISTEN/NOTIFY`:
durable events and snapshots are the contract, and polling keeps multi-process behavior and
reconnection simple. It is documented rather than hidden.

### 2. Dashboard views are evidence-first

Run detail combines the SSE snapshot with REST history/replay reads. The DAG is read-only and
status-labelled. Budget cards distinguish reserved/used, calls, and pricing estimates from provider
invoices. The flight recorder renders a chronological timeline of events, model calls, tool calls,
and checkpoints with expandable text/JSON. Sensitive payloads are labelled; untrusted content is
never rendered as HTML. Replay records are explicitly recorded-output reconstruction, not live
re-execution. Missing/divergent/truncated recordings are surfaced.

### 3. Failure playground is local and explicit

The playground creates deterministic workflow runs using mock providers and simulated tools. The
worker crash/recovery scenario requires the operator to kill and restart the local worker process;
no arbitrary process-killing or fault-injection endpoint is exposed by the HTTP API. Budget
exhaustion, approval pauses, retryable failures, unknown outcomes, and replay are demonstrable
without paid credentials.

### 4. Browser verification

Playwright runs against the real local API/worker/web stack and covers registration, workspace
creation, workflow publication, run execution, approval decisions, replay creation, PR-risk demo, and
one-time API-key display. Screenshots are committed under `docs/screenshots/` for owner review.

## Consequences

### Positive

- No unbounded in-memory queues or cross-process event bus.
- Durable cursor/reconnect and snapshot consistency.
- Authentication revocation and workspace isolation apply to streams.
- Dashboard evidence is traceable to PostgreSQL.
- Local demos require no paid API or GitHub credentials.

### Negative and limiting

- Streams poll PostgreSQL every 500 ms per connection; high fan-out needs a future fan-out/notifier.
- Snapshot payloads are bounded but can be large for many tasks.
- No browser push for long-lived idle runs except heartbeats/snapshots on events.
- Dashboard has no cursor export or full historical archive.
- React Flow stays in the main bundle; route splitting is future work.
