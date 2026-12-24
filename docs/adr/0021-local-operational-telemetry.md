# ADR 0021 — Local operational telemetry

- **Status:** Accepted for Stage 16.
- **Context:** Single-host operators need to distinguish a slow queue from failed work, an exhausted
  pool, or a disconnected client. Execution journals remain the durable source of per-run evidence.
  Operational telemetry should avoid collecting sensitive payloads and remain available locally.

## Decision

The API and worker publish optional periodic structured records to their existing process logs.
Fixed metric names and histogram bins bound cardinality. API records include an aggregate queue
sample, while each process reports its own counters and pool state. Worker model and execution
events contribute only after the transaction that recorded them commits. The metric event exposes
no HTTP endpoint and requires no observability service. Process lifecycle and timestamps set the
boundary for interpreting cumulative counters.

## Consequences

Operators can use Docker logs or a host log collector and derive rates and histogram percentiles
over consistent process intervals. Scrape endpoints, distributed traces, durable metric history,
cross-process aggregation, and long-term retention belong to an operator's observability setup.
A process restart resets its counters. The optional queue sample uses PostgreSQL and can miss a
short backlog spike between samples.

[Configuration reference](../engineering/CONFIGURATION_REFERENCE.md#operational-metrics)
