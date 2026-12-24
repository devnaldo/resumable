# Audit 04 — AI Runtime, Budgets, and Replay

- **Date:** 2026-12-08
- **Baseline:** `0da3be7`, 38 files / 286 tests
- **Status:** Remediated and verified; committed locally
- **Scope:** Stages 8–10 provider integration, durable agents, budgets, flight recorder, replay
- **Verdict:** Accept after remediation; no unresolved P0/P1 findings

## Method

Reviewed AGENTS.md, CONTEXT.md, PROJECT_STATUS.md, ADRs 0011–0013, Stage 8–10 checkpoints, living
engineering references, the release-audit backlog, and the engineering book. Inspected adapter,
agent, execution-store, migration, API, and replay code plus tests. Rechecked official provider
documentation for Chat Completions and Gemini function calling. No paid provider request was made.

## Findings and remediation

| ID     | Priority | Finding                                                                                                                          | Remediation                                                                                                                    | Regression evidence                                                                     |
| ------ | -------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| A04-01 | P1       | Provider requests followed redirects while carrying API keys; non-loopback HTTP and credential-bearing/query URLs were accepted. | Validate base URLs (HTTPS or loopback HTTP, no credentials/query/fragment) in adapters and worker config; refuse redirects.    | `packages/llm/test/openai.test.ts` URL/redirect test; `apps/worker/test/config.test.ts` |
| A04-02 | P1       | Gemini parallel tool responses were split into separate user turns, breaking multi-function-call round trips.                    | Group consecutive tool results into one `user` content with all `functionResponse` parts and IDs.                              | `packages/llm/test/gemini.test.ts` parallel-response test                               |
| A04-03 | P2       | Provider usage could be negative, non-finite, inconsistent, or larger than integer columns; totals could undercount.             | Clamp to non-negative safe integers; force total ≥ input+output; revalidate in the store.                                      | `packages/llm/test/openai.test.ts` usage test; execution overage test                   |
| A04-04 | P2       | Standalone `tool` workflow nodes bypassed the documented run `toolCallLimit`.                                                    | Reserve/finalize a `node_tool` budget unit in `TaskRunner`; add reservation source/attempt columns and orphan/expiry recovery. | `packages/execution/test/budget-execution.test.ts` standalone budget + expiry tests     |
| A04-05 | P2       | Replay silently truncated >100 calls while reporting `succeeded`.                                                                | Detect cardinality overflow and report `missing_recordings: transcript_truncated`.                                             | `packages/execution/test/replay.test.ts` truncation test                                |
| A04-06 | P3       | No cursor pagination for flight-recorder history; it is a bounded snapshot.                                                      | Documented as a nonblocking limitation.                                                                                        | Release-audit backlog                                                                   |
| A04-07 | P3       | Gemini thought signatures are not preserved; Gemini 3 function calling may require them.                                         | Documented provider limitation; no full-support claim.                                                                         | Release-audit backlog                                                                   |
| A04-08 | P3       | Pricing has no HTTP management API and cost is not a billed amount.                                                              | Documented operator SQL workflow and estimate semantics.                                                                       | Release-audit backlog                                                                   |

### Remediation defect found during verification

The first orphan-recovery implementation locked candidate task attempts, including live attempts,
and could stall concurrent tool completion. It was replaced with a single terminal-attempt
`UPDATE … WHERE EXISTS (...) FOR UPDATE SKIP LOCKED` over reservations only. Three consecutive full
execution-suite runs passed after the fix (85/85 each).

## Additional audit coverage added

- Agent crash after model-call admission but before provider invocation: the dispatched call becomes
  unknown, the budget estimate is consumed, and the request is not repeated.
- Stale agent checkpoint writes after lease reassignment reject with `StaleAttemptError`.
- Provider usage exceeding the admission reservation is reconciled and recorded as overage.
- Standalone tool reservation is released on lease expiry and reused cleanly by a retry.
- Replay truncation cannot be reported as complete.

## Verified guarantees

- Provider credentials are not forwarded through redirects and cannot be sent over non-loopback
  HTTP.
- Provider usage is bounded and cannot undercount input+output tokens.
- Gemini multi-tool round trips preserve all function responses and IDs in one turn.
- Standalone and agent tool calls both consume the run tool-call budget.
- Model/tool admission remains fenced and durable; unknown/crash outcomes are not blindly retried.
- Replay remains non-invoking, immutable, workspace-scoped, and now fails completeness explicitly.

## Remaining risks

- Gemini 3 thought-signature preservation is deferred; function calling may need compatible models or
  a future provider-opaque-part extension.
- No live paid provider verification.
- No provider idempotency.
- Cost is a pricing estimate; provider billing can exceed estimates.
- Replay is recorded-output reconstruction, not live graph re-execution.
- Flight-recorder history is a bounded snapshot, not a cursor-export API.
- No pricing-management API/UI.
- No approvals, frontend, CLI, SDK, GitHub integration, or external tools.

## Commands and results

```text
corepack pnpm verify
38 files, 296 tests passed, 0 failed, 0 skipped
formatting, lint, build, typecheck passed

corepack pnpm audit --prod
No known vulnerabilities found

docker compose config --quiet
valid
```

The full audit remediation is committed as `fix(ai-runtime): harden agent execution, budgets and replay`.
