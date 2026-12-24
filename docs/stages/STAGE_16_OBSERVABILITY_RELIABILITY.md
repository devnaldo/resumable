# Stage 16 — Observability, performance, and reliability

- **Baseline:** `0ef2f2c`, verified Stage 15 security and execution checkpoint.
- **Scope:** Periodic process telemetry, a reproducible local load matrix, and isolated PostgreSQL,
  API, worker, and packaged recovery experiments.
- **Design:** [ADR 0021](../adr/0021-local-operational-telemetry.md) · [Telemetry reference](../engineering/OBSERVABILITY_REFERENCE.md)
- **Evidence:** [Benchmarks](../engineering/BENCHMARK_REFERENCE.md) · [Recovery experiments](../engineering/RELIABILITY_EXPERIMENTS.md)

## Benchmark findings

The initial two-repetition matrix found eleven false attention states across sixteen contested
budget runs. The first correction used a definitive model-call receipt, leaving nine attention
states with no model receipt. The final correction makes the built-in standalone model executor
record its durable journal requirement at admission. Under the transaction's run lock, a marked
attempt with no provider receipt or a settled receipt can finish normally after a sibling failure.
An unknown or dispatched call still requires attention. An admission without the contract may
perform unjournaled work, so legacy and custom executors keep the conservative path. Twenty real
PostgreSQL budget tests cover this distinction.

The executor registry initially stripped the new journal flag from its frozen descriptor, so the
third matrix still found false attention states. The registry now preserves the flag. A real
`TaskRunner` integration test checks the committed admission record. Both completed final harness
processes exited with all 26 cases passing. The retained result shows 480 successful API reads,
344 created runs, 2,595 task claims, zero failed requests, zero incomplete runs, and 16 expected
budget failures with a single model admission and zero unknown attempts. The two final processes
overlapped on this host, so their comparative timing is limited. The benchmark reference includes
the quiet timing observations and the earlier negative results.

Observed high fan-out lock waits warrant keeping the current ordering guarantee explicit. Per-run
event locks serialize those writes. No database index, polling change, or infrastructure service was
added on the strength of the initial measurements.

## Verification approach

The packaged verifier publishes a synthetic workflow with a completed upstream task and a slow,
safe tool. It waits for that tool's committed budget reservation, terminates the isolated worker,
and starts a replacement. It checks that PostgreSQL records one expired attempt and one successful
replacement while retaining exactly one upstream attempt. After observing the second task's
durable completion, it terminates the worker again and checks that a new run can finish without
changing the previous task's output or attempt history.

The benchmark and experiments use disposable containers and synthetic inputs. Results include
the workload, host constraints, observed errors, and persisted states. The local measurements are
specific to the recorded environment and concurrency settings.

## Verification results

| Command                                                                                                    | Observed result                                                                                                                                                     |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node scripts/benchmark.mjs`                                                                               | 26 final trials passed. Earlier failed trials and timing limits are in the benchmark reference.                                                                     |
| `corepack pnpm --filter @resumable/execution exec vitest run test/budget-execution.test.ts`                | 20 real PostgreSQL cases passed, including the registry-to-admission path and legacy/unknown cases.                                                                 |
| `RUN_PLAYWRIGHT=1 VERIFY_METRICS=1 RUN_RELIABILITY=1 corepack pnpm test:selfhosted`                        | 31 checks passed, including 4 browser flows and 5 separate reliability experiments. The verifier took 454.5 s.                                                      |
| `corepack pnpm --filter @resumable/web test:e2e`                                                           | Final development run passed all 4 flows in 12.9 s.                                                                                                                 |
| `npm_config_workspace_concurrency=1 corepack pnpm verify` and `corepack pnpm --filter @resumable/api test` | Formatting, lint, workspace build, typecheck, and all 381 tests across 53 files passed across the complete set of checks. The isolated API run passed all 92 cases. |

An earlier full gate stopped when Testcontainers could not bind the PostgreSQL port for the replay
suite. Its skipped tests were recorded as a failed attempt. The following attempt passed all
execution tests and found a stale expected configuration shape in the API tests. The default shape
now includes disabled telemetry, and the test checks enabled and out-of-range configuration. The
first development browser invocation did not deliver Vite assets to its first page. An isolated
rerun passed all four flows.

The distributed execution suite passed all 108 cases in the second aggregate attempt. A later
aggregate attempt encountered a transient health check failure in the approval suite. The final
configuration change only touched API test assertions, and the dedicated API run passed every
case. The checkpoint lists the aggregate and scoped runs together.
