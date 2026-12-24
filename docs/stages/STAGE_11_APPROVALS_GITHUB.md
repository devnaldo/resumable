# Stage 11 — Human Approvals, Operator Resolution, and GitHub Integration

- **Date:** 2026-12-08
- **Status:** Implemented and verified; committed locally
- **Stage 10 commit:** `0da3be7 feat(observability): implement execution budgets, flight recorder and replay`
- **Next checkpoint:** Stage 12 — React frontend

## Implemented

### Durable approvals

- New `human_approvals` and append-only `human_approval_events`; task status `waiting_approval`.
- `TaskRunner` pauses a human approval task after durably inserting the request, marks the attempt
  succeeded, clears the lease/attention, and releases the worker.
- Approval list/detail/decision APIs (`approvals:read`/`approvals:write`), owner/member decisions,
  workspace isolation, expiry, cancellation, idempotency, and append-only history.
- Worker recovery expires pending approvals; API reads also process expiry defensively.

### Operator resolution

- Append-only `operator_resolutions` with owner/`runs:resolve` authorization.
- `terminate`/`confirm_failure`, `attest_task_outcome`, and safety-gated `resume_safe`.
- Attested outputs/evidence are labeled; unknown attempts are preserved; unsafe effects cannot be
  auto-resumed or charges released.

### GitHub PR risk analyzer

- Worker-local `GithubPrFetcher` and `github_pr_fetch` tool executor with official REST endpoints,
  read-only token, URL/redirect restrictions, pagination via Link, bounded diffs/files, rate-limit
  handling, truncation, and credential-free errors.
- Deterministic `fixture-risk` provider for no-credential demos; prompt-injection content is reported
  as untrusted data.
- `examples/workflows/github-pr-risk.json` validates the fetch -> analyze -> approval -> final DAG.
- No write-back to GitHub; no comments, approvals, merges, or repository mutation.

## Verification

- Execution approval/resolution suite: 8 tests.
- Worker GitHub/risk suites: 5 GitHub/risk tests plus a real-PostgreSQL fixture workflow test.
- API approval/resolution suite: 3 tests.
- Database approval/resolution immutability: included in the execution schema suite (43 database
  tests total).
- Engine example validation: 5 files/61 tests.
- Browser/Stage 12–13 verification follows in later checkpoints.

## Guarantees

- Approval waits consume no worker slot, lease, or open transaction.
- Decisions are transactional and idempotent; duplicate/conflicting submissions are safe.
- Cancellation and expiration are durable and explicit.
- Unknown-outcome operations preserve historical attempts and require explicit operator evidence.
- Unsafe unknown effects cannot be auto-resumed.
- GitHub credentials stay worker-local; repository content cannot grant tools or execute.
- Fixture demo requires no GitHub or paid LLM credentials.

## Not claimed

- Provider-confirmed operator attestations (they are operator-attested).
- Automatic release of potentially incurred charges.
- GitHub write operations, comments, approvals, merges, or external deployment.
- Full Gemini 3 thought-signature support (deferred by ADR 0014).
