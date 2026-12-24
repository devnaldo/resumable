# Operational observability

Resumable reports operational metrics as structured JSON in the existing API and worker logs.
`OPERATIONAL_METRICS_INTERVAL_MS=0` disables collection by default. Set an interval from `1000` to
`300000` on each service and use `LOG_LEVEL=info` (or `debug` or `trace`) to enable snapshots.
`10000` is a reasonable starting interval for a single local stack. Metrics require no HTTP route,
credentials, agent or hosted collector.

```dotenv
OPERATIONAL_METRICS_INTERVAL_MS=10000
LOG_LEVEL=info
```

```bash
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml up -d
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml logs \
  --no-log-prefix api worker | jq -R 'fromjson? | select(.event == "operational_metrics")'
```

For ordinary process logs, omit the `jq` filter. The API records request IDs, HTTP status and
framework timing. The worker records claim, completion and recovery events. The authenticated run
dashboard, [history API](API_REFERENCE.md#flight-recorder-and-replay), and
[CLI](CLI_REFERENCE.md) provide execution detail after an aggregate signal indicates where to look.

## What the metrics mean

| Fields                                                                                                                   | Measurement                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `httpResponses`, `httpClientErrors`, `httpServerErrors`, `latency.httpRequest`                                           | Completed ordinary API responses, HTTP 4xx/5xx counts, and response duration in milliseconds. The error rate for a window is the corresponding count delta divided by completed-response count delta. Established SSE streams are measured separately.                                                                      |
| `queue.claimableTasks`, `queue.oldestClaimableTaskAgeMs`                                                                 | PostgreSQL count of due `ready` and `retry_wait` tasks and the age of the oldest due timestamp. A null age means no due tasks. This describes the queue at sampling time and is independent of a worker's claim decision.                                                                                                   |
| `queue.pendingApprovals`, `queue.unknownTasks`                                                                           | Total pending approval rows (including overdue approvals the worker has yet to expire) and unresolved task outcomes across the database.                                                                                                                                                                                    |
| `activeWorkers`, `executionSlots`, `busyExecutionSlots`                                                                  | Per-worker-process gauges. A healthy process reports one runtime, its configured slots, and slots currently running attempts. Use the running containers or supervisors to establish which processes are alive. A killed process stops emitting samples.                                                                    |
| `taskClaims`, `emptyTaskClaims`, `taskClaimErrors`, `latency.taskClaim`, `latency.taskExecution`                         | Claim poll outcomes, duration from selection to completion of each claim call, and time spent handling a claimed attempt including its completion write.                                                                                                                                                                    |
| `retriesScheduled`, `leasesExpired`, `runsReconciled`, `unknownTaskOutcomes`                                             | Committed worker retry scheduling, expired attempts recovered, run reconciliations, and task transitions to unknown. Use the current database `queue.unknownTasks` gauge to see the backlog, including transitions made by other processes.                                                                                 |
| `modelCallsSucceeded`, `modelCallsFailed`, `modelCallsUnknown`, `latency.modelCall`, `modelFailures`                     | Committed model-call outcomes including recoveries. Latency samples exist where an observed duration was stored. The error classification is a fixed provider error taxonomy plus `other`, and accepts no arbitrary provider code as a label.                                                                               |
| `providerTokens`, `estimatedTokens`, `estimatedCostMicros`, `budgetSaturations`                                          | Counts reconciled by worker model reservations. Provider-reported counts and admission estimates have separate counters. Costs are pricing estimates recorded as decimal integer micros, and a call without pricing contributes zero recorded cost. Saturations count reconciliations that hit representable ledger limits. |
| `postgresPool.max`, `.total`, `.active`, `.idle`, `.waiting`                                                             | Local `pg` pool's configured limit, open clients, active clients, idle clients, and waiting requests. Sustained nonzero waiting or a high active fraction indicates pressure. Database-wide connections can be inspected in PostgreSQL.                                                                                     |
| `activeStreams`, `streamOpened`, `streamClosed`, `streamErrors`, `streamRejected`, `streamRevoked`, `streamBackpressure` | SSE reservations in use, streams opened and closed, transport/poll errors, admission capacity or shutdown rejections, revocation closures, and backpressure closures. Failed authorization before stream admission appears in HTTP errors.                                                                                  |

Every snapshot contains `event: "operational_metrics"`, `schemaVersion: 1`, and `process: "api"`
or `"worker"`. Individual counters and histograms are present after their first observation.
Histograms contain `count`, `sumMs`, and `counts`, one noncumulative count per fixed
`latencyBoundsMs` entry plus one overflow count. Counters and histograms are cumulative for a
single process lifetime and reset on restart. Retain the log collector's process/container identity
when computing deltas across more than one process. Snapshot cost strings preserve integer
precision. Queue sampling runs only in the API with one in-flight sample and a 500 ms PostgreSQL
statement timeout. `queueSampledAt` describes the last successful sample. An unavailable sample is
null, and `queueSampleErrors` counts failed queries. Local pool gauges continue during a stalled
queue sample.

## Privacy, limits, and export

Only fixed counter names, latency buckets, process roles, and an allowlist of provider failure
kinds enter metric dimensions. Credential values, prompts, payloads, URL paths, user and workspace
identifiers, and run/task identifiers are absent from metrics. Keep the log sink and any exported
aggregate data operator-only. Ordinary logs and authenticated execution history have separate
redaction rules. [Threat model](THREAT_MODEL.md)

The JSON structure maps to OpenTelemetry monotonic sums, gauges, and explicit-bucket histograms.
An operator can convert the timestamps and millisecond values at their own collector. Resumable
ships no OTLP exporter, tracing backend, hosted dashboard or persisted metric history. A process
that dies before its next snapshot can lose in-memory samples. Use PostgreSQL execution history for
durable per-run evidence. Compare queue gauges with the benchmark methodology when assessing
performance. [Execution collector](../../packages/execution/src/metrics.ts) · [API logging hook](../../apps/api/src/logging/operational-metrics.ts) · [Worker startup](../../apps/worker/src/main.ts)
