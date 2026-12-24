# Stage 13 — Live Execution Dashboard and Flight Recorder

- **Date:** 2026-12-09
- **Status:** Implemented and verified; committed locally
- **Stage 12 commit:** `5074aeb feat(web): implement developer workspace and workflow interface`
- **Next checkpoint:** Release audit and owner review

## Implemented

### SSE live execution

- Authenticated, workspace-scoped `GET /runs/:runId/stream` with initial durable snapshot and
  `execution` events carrying stable IDs.
- 500 ms polling of `execution_events` (no unbounded in-memory queue), fresh snapshot after event
  batches, heartbeat, `Last-Event-ID`/`after` reconnect, 100/20 connection bounds, 1 MiB slow-client
  cutoff, disconnect cleanup, and 5-second authorization revalidation.
- Frontend `useRunStream` consumes snapshot/execution events, maintains the cursor, and reconnects
  through EventSource.

### Dashboard

- Live DAG with task status, attempt counts, retry-wait, approval pauses, cancellation, and unknown
  outcomes.
- Task table with effect-safety and attempts; budget panel with token/cost/call counters and explicit
  estimate labelling.
- Flight-recorder timeline with expandable model calls, tool calls, checkpoints, and events; sensitive
  payloads are labelled and rendered as text.
- Replay panel: create/list/inspect, status, digest, missing/divergence/truncation, and an explicit
  no-new-provider-effects note.
- Owner-only operator-resolution UI and approval decision UI.
- Failure playground scenarios: success, retryable failure, worker crash/recovery instructions, human
  approval pause, budget exhaustion, unknown outcome, and replay.

### Browser verification

- Playwright against real PostgreSQL/API/worker/web: registration/login, workspace creation,
  workflow publication, run execution, replay, approval decision, PR-risk fixture demo, API-key
  one-time secret.
- Screenshots in `docs/screenshots/` (execution overview, approval pause, PR-risk approval, API-key
  secret, flight recorder/replay, approval inbox).

## Guarantees

- Streams use durable events and snapshots; reconnect/cursor is race-free.
- Cross-workspace stream access is denied; revoked authorization closes streams.
- No unbounded per-client event queue.
- Dashboard loads states from the API; unknown capabilities are not invented.
- Replay is labelled as reconstruction, not live re-execution.

## Not claimed

- LISTEN/NOTIFY or a multi-process fan-out notifier.
- Cursor-based archival export.
- Arbitrary fault-injection endpoints.
- Production TLS/reverse-proxy packaging.
