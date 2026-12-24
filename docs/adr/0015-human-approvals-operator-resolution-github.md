# ADR 0015: Durable Human Approvals, Operator Resolution, and GitHub PR Analysis

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 11

## Context

Resumable needs a first-class human decision boundary, a restricted way to reconcile unknown external
outcomes, and a practical GitHub pull-request risk workflow. None may hold a worker slot or lease
while waiting, silently repeat an uncertain effect, or expose repository/provider credentials.

## Decisions

### 1. Human approval pauses the task, not the worker

A `human_approval` task creates one durable `human_approvals` row keyed by `(run_id, task_id)`.
`TaskRunner` completes the current attempt as succeeded, clears `tasks.current_attempt_id`, and moves
the task to `waiting_approval`. The worker slot, lease heartbeat, and transaction are released.

The approval row stores instructions, reason, bounded request context, requester, optional expiration,
status, decider, decision reason, and timestamps. `pending -> approved|rejected|expired|cancelled`
is the only transition; terminal approval rows are immutable. `human_approval_events` is append-only
and carries actor, reason, idempotency key, and payload. Generic execution events mirror the lifecycle.

### 2. Decisions are transactional, idempotent, and authorization-aware

The approval API requires `approvals:read`/`approvals:write` for API keys; session users must be
workspace members. Owners and members may approve; workspace isolation applies to every read/write.

A decision locks the run, approval, and task. `pending` decisions transition atomically. Reusing an
idempotency key returns the existing terminal approval; a different decision after the terminal
state conflicts. Approve marks the task succeeded, schedules dependents, and finalizes/resumes the
run. Reject or expiry fails the task, records `APPROVAL_REJECTED`/`APPROVAL_EXPIRED`, and terminates
the run through existing failure semantics. Run cancellation cancels pending approvals and waiting
tasks. Expiry is processed by the worker recovery loop and lazily by approval reads.

### 3. Operator resolution is restricted and evidence-preserving

`operator_resolutions` is append-only with workspace/run/task identity, action, reason, bounded
evidence, operator user, idempotency key, and timestamp. Only workspace owners or API keys with
`runs:resolve` may act. Actions:

- `terminate` / `confirm_failure`: mark a `needs_attention` run failed with an operator-attested
  error; attempts and existing evidence are not overwritten.
- `attest_task_outcome`: only for an `unknown_outcome` task. The operator explicitly supplies the
  outcome, reason, evidence, and optional outputs. Success resumes direct cancelled dependents;
  failure terminates the run.
- `resume_safe`: only when every unknown task is `pure`/`idempotent` and no dispatched model/tool
  calls remain. It resets those tasks to ready and the run to running. Unsafe/unknown effects cannot
  be auto-resumed.

Operator-attested outcomes are labeled as such and are distinct from provider-confirmed outcomes.
Potentially incurred charges are not automatically released.

### 4. GitHub access is worker-local, read-only, and bounded

The worker owns the optional `GITHUB_TOKEN` (fine-grained `pull_requests:read` +
`contents:read`), the API base URL, timeouts, file/diff limits, and a demo-fixture switch. Credentials
never enter run/task records, events, errors, replay data, or logs.

The `github_pr_fetch` tool calls only:

- `GET /repos/{owner}/{repo}/pulls/{number}`
- `GET /repos/{owner}/{repo}/pulls/{number}/files`

Base URLs follow the provider URL policy (HTTPS or loopback HTTP, no credentials/query/fragment);
redirects are refused. Owner/repo/number are validated, Link-header pagination is restricted to the
same origin and expected path, and pages/files/diff bytes are bounded. 404 is treated as not found or
unauthorized; 403/429 rate limits are retryable where safe; response errors are normalized without
credentials. Patches are optional/truncated; `changed_files` mismatch marks truncation. V1 never
comments, approves, merges, or modifies repositories.

Repository title/body/filenames/patches are untrusted data. The demonstration analyzer is a
deterministic worker-local `fixture-risk` provider; it reports instruction-like content as an
injection signal, never grants tools, and never executes repository content. Production LLM prompts
carry the same boundary. The fixture workflow requires no GitHub or paid LLM credential.

## Lifecycle

```mermaid
sequenceDiagram
    participant W as Worker
    participant R as TaskRunner
    participant S as ExecutionStore
    participant A as human_approvals
    participant U as Approver

    W->>R: claim human_approval task
    R->>S: requestApprovalAndWait
    S->>A: insert pending + requested event
    S->>S: attempt succeeded, task waiting_approval, clear attempt
    R-->>W: accepted (worker released)
    U->>S: idempotent approve/reject
    S->>A: lock + terminal transition + event
    alt approved
        S->>S: task succeeded, schedule dependents, finalize run
    else rejected/expired
        S->>S: task failed, cancel downstream, run failed
    end
```

## Consequences

### Positive

- Waiting approvals consume no worker slot, lease, or open transaction.
- Decisions survive restarts and are safe under concurrency.
- Cancellation, expiry, and rejection have explicit durable outcomes.
- Unknown external effects are reconciled without erasing evidence or blindly retrying.
- GitHub credentials remain worker-local; repository content cannot grant permissions.
- Deterministic fixture demo runs without external credentials.

### Negative and limiting

- No drag-and-drop approval designer; workflow authors configure the node.
- Gemini 3 thought-signature preservation remains deferred by ADR 0014.
- GitHub V1 is read-only and does not post comments or approve/merge PRs.
- Diff analysis is bounded; large PRs are explicitly truncated.
- Operator-attested outcomes are not provider-confirmed and remain labeled as such.
- No external tool integration beyond the GitHub read-only demo.

## Verification

- Approval wait without worker occupation, restart survival, idempotent/conflicting decisions,
  cancellation, expiry, member/owner authorization, API-key scopes, cross-workspace isolation.
- Operator termination, duplicate submissions, evidence preservation, unsafe-resume rejection, and
  attested continuation.
- GitHub pagination, rate limits, 404, redirect refusal, credential isolation, oversized diffs,
  malicious repository content, and fixture PR-risk workflow execution.
- Full Stage 11 gate recorded in `docs/stages/STAGE_11_APPROVALS_GITHUB.md`.
