# Audit 05 — Approvals, GitHub Integration, SSE, and Frontend

- **Date:** 2026-12-09
- **Status:** Remediated and verified; committed locally
- **Baseline:** `33647f8` (Stages 11–13)
- **Decision record:** [ADR 0018](../adr/0018-audit-05-platform-hardening.md)
- **Next checkpoint:** Owner release review

## Scope

One focused independent audit of Stages 11–13: durable approvals, operator resolution, GitHub PR
analysis, SSE live execution, the React frontend, and the supporting database/test infrastructure.
No paid provider or private repository request was made. No Stage 14 work was started.

## Findings and remediation

| ID     | Severity | Finding                                                                                                                                                                           | Resolution                                                                                                                                                                                              |
| ------ | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A05-01 | P1       | A duplicate approval idempotency key with the opposite decision returned the old terminal approval instead of a conflict.                                                         | Compare the stored terminal event type with the requested decision; conflicting reuse returns `ExecutionConflictError`/HTTP 409. Store and API regressions added.                                       |
| A05-02 | P1       | `resume_safe` set exhausted unknown tasks ready without a new attempt; only direct dependents were re-armed, so A→B→C became inconsistent.                                        | Migration `0016` adds `operator_attempt_allowance`; claim/retry/recovery use it. Operator resume/attestation re-arm eligible cancelled descendants to `pending`. Chain test added.                      |
| A05-03 | P1       | Event append took the per-run advisory lock after row locks, deadlocking with foreign-key checks. PostgreSQL aborted completion and tasks stayed running.                         | Acquire the run event advisory lock before authorization/row/budget locks in every event-producing transaction. Reconciled orphan reservations lock-free first. Stress test now 10/10.                  |
| A05-04 | P2       | Operator-resolution duplicate keys were checked before the run lock; concurrent retries could hit the unique constraint, and a reused key with another action silently succeeded. | Lock the run first, then validate action/task/outcome of an existing key. Concurrent duplicate and conflicting-action regressions added.                                                                |
| A05-05 | P2       | SSE revalidation shared heartbeat timing, allowed overlapping transactions, and reported membership revocation as a full logout.                                                  | Independent 5s auth timer with in-flight guard; `authentication_revoked` vs `authorization_revoked` vs `stream_unavailable`; client refreshes memberships instead of clearing login for workspace loss. |
| A05-06 | P2       | SSE/event cursors beyond PostgreSQL `bigint` could reach the query layer.                                                                                                         | Query schemas and `Last-Event-ID` fallback bound cursors to `9223372036854775807`; overflow test expects 400.                                                                                           |
| A05-07 | P2       | GitHub response bodies were fully materialized before the 2 MiB check; pagination links could carry credentials; dot-segment validation was imprecise.                            | Bounded stream read, origin/path/credential Link checks, exact `.`/`..` rejection while allowing `.github`, and oversized/traversal tests.                                                              |
| A05-08 | P2       | Run snapshots, replay details, approval detail, workflow version, API-key secret, and playground links could survive workspace/run switches; manual refresh cleared data.         | Keyed workspace layout, dependency-only query clearing, route-identity guards, stale async guards, and hook/stream tests.                                                                               |
| A05-09 | P2       | Checked-out `pg` clients could emit an unhandled error during an outage.                                                                                                          | Attach the configured pool error handler to every connected client; outage test verifies no uncaught error.                                                                                             |
| A05-10 | P3       | Container-backed suites were timing-flaky when all packages/files ran concurrently.                                                                                               | Serialize files within execution/database/worker/API Vitest projects. No test was skipped or weakened.                                                                                                  |
| A05-11 | P3       | `needs_attention` cancellation is a no-op, and an unrelated parallel cancelled approval cannot be re-approved.                                                                    | Documented as intended conservative behavior/backlog limitation; owner termination remains explicit.                                                                                                    |

## Reproduced defects

- Approval same-key conflict: pre-fix returned the stored approval; post-fix 409. Covered at store and
  HTTP layers.
- Safe resume chain: pre-fix left descendants cancelled; post-fix a pure retry and a three-node chain
  succeed.
- Concurrent worker deadlock: repeated runs produced PostgreSQL `40P01` (`deadlock detected`) and
  tasks stuck `running`; post-fix the concurrent worker test passed ten consecutive runs and the full
  execution suite.
- Operator resolution: pre-fix duplicate-key conflict returned the old action; post-fix conflict.
- SSE logout/expiry/membership: pre-fix test used an invalid empty JSON logout (HTTP 400); corrected
  request obtains 204 and asserts the correct revocation code and timing.
- Frontend stale state: code inspection and hook/stream tests cover clearing and removal on workspace
  or run change.

## Regression tests added or strengthened

- `packages/execution/test/approval-execution.test.ts`: concurrent conflicting decisions, same-key
  conflict, concurrent duplicate resolutions, conflicting resolution action, cancelled-run guard,
  safe-resume three-node chain, terminal agent rejection.
- `apps/api/test/approvals.http.test.ts`: same-key conflicting decision is 409.
- `apps/api/test/runs-stream.http.test.ts`: cursor overflow, logout authentication revocation, session
  expiry, membership revocation, distinct error codes, guaranteed stream cleanup.
- `apps/worker/test/github.test.ts`: `../`, `acme/..`, `.github` acceptance, oversized response.
- `apps/web/test/hooks.test.tsx`: stale data cleared on dependency change, retained during refresh.
- `apps/web/test/run-stream.test.tsx`: duplicate event suppression, authorization vs authentication
  event dispatch, revocation close.
- `packages/database/test/execution-schema.test.ts`: attempt allowance constraint and migration 0016
  round-trip.

## Verification

| Check                       | Result                                                                           |
| --------------------------- | -------------------------------------------------------------------------------- |
| `corepack pnpm verify`      | Passed: Prettier, ESLint, build, typecheck, all Vitest suites                    |
| Vitest                      | **47 files, 331 tests passed, 0 failed, 0 skipped**                              |
| Execution                   | 9 files, 98 tests                                                                |
| Worker                      | 5 files, 14 tests                                                                |
| API                         | 16 files, 84 tests                                                               |
| Web                         | 3 files, 9 tests                                                                 |
| Database                    | 5 files, 43 tests                                                                |
| Engine / LLM / Agent        | 5/61, 3/15, 1/7                                                                  |
| Playwright                  | **4 flows passed** against real PostgreSQL/API/worker/web                        |
| Migration                   | `0016_allow_operator_task_rearm` applied to local PostgreSQL and test containers |
| Production dependency audit | No known vulnerabilities                                                         |
| Full dependency audit       | 4 moderate dev-only Testcontainers advisories (unchanged)                        |
| Compose config              | Valid                                                                            |
| Screenshots                 | Existing six retained; no visual redesign, so no new screenshots                 |

## Residual limitations

- A cancelled approval in an unrelated parallel branch cannot be re-approved; the run must be
  terminated or restarted.
- `needs_attention` is terminal for ordinary cancellation; explicit owner resolution is required.
- Operator resume grants one additional attempt per explicit action and does not reset history.
- Per-run event transactions are serialized on the advisory lock before row locks; run throughput
  under high fan-out is not benchmarked.
- SSE still polls per connection; no LISTEN/NOTIFY, multi-process fan-out, or load benchmark.
- GitHub patches are bounded by JavaScript string length and may truncate; analysis remains
  heuristic and read-only.
- No production reverse proxy/TLS packaging, CLI, SDK, external approval integrations, or GitHub
  write-back.
- Audit 03 final acceptance remains deferred to the owner release review.
