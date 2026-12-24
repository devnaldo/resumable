# Reliability experiments

Experiments use disposable PostgreSQL containers, named Compose projects, synthetic workflows,
and local worker processes. [Audit 03](../stages/AUDIT_03_DISTRIBUTED_EXECUTION.md) records the
independent execution acceptance and its boundaries.

## Reproduce

```bash
corepack pnpm build
node tests/reliability/packaged.mjs
RUN_PLAYWRIGHT=1 VERIFY_METRICS=1 RUN_RELIABILITY=1 corepack pnpm test:selfhosted
corepack pnpm --filter @resumable/worker exec vitest run test/worker-crash.test.ts
```

The experimental script uses a distinct throwaway project and a local provider fixture within the
test worker. Its durations are milliseconds from failure injection or restart command to the
specified observation. Docker control-plane time and polling detection time are included. The
script checks persisted evidence through the API, and records process identity to distinguish the
original API and worker reconnecting to PostgreSQL from processes that were restarted. The combined command builds once and runs the recovery experiments in a separate disposable stack using those images. A standalone early run spent its 300-second deadline building images and reached no experiments. The revised standalone build allows up to 720 seconds.

## Experiment boundaries

- The worker process test suspends the original process after admission and budget reservation,
  lets two independent replacement workers contend, and resumes the original process after
  replacement completion. The stale result is fenced. This models a stalled event loop.
- The packaged verifier kills a worker during a five-second synthetic task. It checks one expired
  attempt and one successful replacement with one prior upstream attempt. It then kills the
  replacement after observing durable completion, proves a follow-up run succeeds, and compares
  the previous attempt rows and output.
- The PostgreSQL restart experiment interrupts a lock-waiting worker query. A subsequent run can
  establish recovery in the original worker and API processes. The interrupted query itself does
  not survive a server restart. The worker's pool obtains a usable connection for later work.
- The SSE experiment tracks a single SDK subscription across API restart. It records the cursor
  used by the same subscription, request IDs from each connection, and event ordering after the
  restarted API serves the durable approval.
- The model reservation experiment kills a worker while the loopback wire fixture is handling a
  dispatched model request. Its reservation moves to `unknown` and the run needs attention.
  The experiment checks that there is one actual admission and no automatic repeat.
- Full stack replacement uses `down` followed by `up` with the same synthetic database volume.
  The repeated migration check exercises the migrator twice and requires a no-op on the second run.

## Initial packaged observations

| Experiment                                                          | Expected invariant                                                       | Observed persisted state                                                                                                 |                                         Elapsed | Verdict |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------: | ------- |
| SIGKILL while the five-second safe tool has a committed reservation | Preserve earlier outputs and allow only the fenced replacement to finish | Upstream task retained one attempt. The tool had an expired attempt followed by a successful attempt. The run succeeded. | 9,893 ms from kill through terminal observation | Pass    |
| SIGKILL after durable completion is visible through the API         | Starting a fresh worker must leave completed state and history unchanged | The follow-up workflow succeeded. Output and both recorded attempts of the earlier tool still matched.                   | 3,988 ms through follow-up terminal observation | Pass    |

These samples are from the first Stage 16 packaged run with no metrics collection. A later run
checks the same invariants alongside the enabled log telemetry. Process launch and database lease
settings affect both elapsed values.

## Final Stage 16 observations

| Initial condition and fault                                                      | Expected invariant                                                   | Observed persisted state and recovery                                                                                                                                                                          |                           Elapsed | Verdict |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------: | ------- |
| Safe tool with an admitted reservation, then worker SIGKILL                      | Preserve the upstream output and expire only the interrupted attempt | Upstream retained one attempt. The slow tool finished on its second attempt after the original expired.                                                                                                        |                         10,667 ms | Pass    |
| SIGKILL shortly after the previous run finishes                                  | Preserve completed output and attempt history                        | Kill command started 178 ms after durable finish. The replacement completed a follow-up run, and earlier output and both attempt rows still matched.                                                           |        3,483 ms through follow-up | Pass    |
| Live worker query waiting on a PostgreSQL lock, then stop and restart PostgreSQL | Original live processes survive and can complete subsequent work     | Readiness changed to 503 during the outage, liveness stayed 200, and readiness returned to 200. API and worker process identities matched. A later run succeeded.                                              |                          3,189 ms | Pass    |
| Pending approval with one live SDK stream, then restart API and worker           | Resume from the delivered cursor and keep approval actionable        | Same SDK subscription reconnected in 3,940 ms, recorded five reconnect attempts, two connection snapshots, and 23 increasing event IDs. The pre-existing approval was approved and the run succeeded.          | 5,516 ms through resumed workflow | Pass    |
| Docker project recreation using the same initialized volume                      | Preserve run, approval and budget evidence                           | The succeeded run, approved decision, 831 recorded tokens, and both reservation rows matched.                                                                                                                  |                         14,295 ms | Pass    |
| Already applied all migrations, then rerun migrator                              | Idempotent schema setup                                              | All 16 migrations applied in the fresh project, and the second invocation reported no pending migrations.                                                                                                      |          13,038 ms for both calls | Pass    |
| Loopback model fixture receives a request, then worker SIGKILL                   | Preserve the ambiguous reservation and prevent repeat dispatch       | One fixture request, one admitted model call, one task attempt. Run became `needs_attention`; reservation became `unknown`. The reserved balance dropped to zero and retained 70 tokens as conservative usage. |                          4,910 ms | Pass    |

The Stage 15 independent process-suspension regression also passed with two competing recovery
workers, containment of the original stale write, and durable upstream output. Its controlled
pause supplies the event-loop stall case. The PostgreSQL experiment above verified later work
through the live process and pool; the interrupted individual SQL query did not resume.
[Audit 03 process evidence](../stages/AUDIT_03_DISTRIBUTED_EXECUTION.md)
