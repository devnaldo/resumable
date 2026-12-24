# Release-Audit Backlog

- **Snapshot:** 2026-12-09, after Stage 14
- **Purpose:** track deferred acceptance and known non-blocking limitations that must be reviewed
  before release. Items here are not represented as implemented or independently accepted.

## V1 reconciliation

The numbered entries below retain their checkpoint context. Stage 15 accepted Audit 03, added the
application SBOM, and switched GitHub patch bounds to UTF-8 bytes. Stage 16 added default-off
telemetry and measured bounded local load. Its outage experiment proved later work in the same
processes after PostgreSQL restart. Stage 17 verified source packaging and local archives. Current
limitations are consolidated in the [V1 feature matrix](../release/FEATURE_MATRIX.md),
[threat model](THREAT_MODEL.md), and [release checkpoint](../stages/STAGE_17_RELEASE_CANDIDATE.md).

## Deferred acceptance

1. **Audit 03 final acceptance (resolved at Stage 15).** Audit 03 was interrupted after reporting four correctness gaps.
   The orchestrator reproduced and remediated all four; Stage 7 verification passed at 223 tests.
   The independent Stage 15 review accepted the local-first guarantees and fixed one additional
   stale-dispatch window. [Final Audit 03 evidence](../stages/AUDIT_03_DISTRIBUTED_EXECUTION.md)

## Provider and model execution

2. **No live paid provider verification.** OpenAI-compatible and Gemini adapters were verified against
   official contracts and loopback HTTP fixtures. No paid request was made; model/catalog drift remains
   an operational risk.
3. **No provider idempotency.** Chat Completions and Gemini `generateContent` document no idempotency
   key. Timeout/network/5xx outcomes remain `unknown_outcome` and require operator reconciliation.
4. **Gemini thought signatures are not fully preserved.** The normalized message contract does not
   carry provider-opaque parts; Gemini 3+ function calling may require additional preservation.
5. **Context limits are byte-based.** `maxContextBytes` is a storage/request guard, not a tokenizer or
   model context-window calculation.
6. **No pricing-management API.** Budgets use versioned `model_pricing` rows that an operator must
   insert/activate in PostgreSQL; there is no HTTP surface for pricing.
7. **Cost is an estimate, not a billed amount.** Reconciliation uses provider-reported token usage and
   configured integer micros. Provider invoices, cached-token pricing, and billing adjustments are not
   represented. Token estimates are byte heuristics, not tokenizer-accurate.

## Agents and tools

8. **Demo tools only.** Calculator, transform, lookup, and simulated side effect are local fixtures;
   no external integration or credential delegation exists.
9. **Agent state is bounded JSONB.** Very large conversations need summarization or a future external
   state store.
10. **Superseded:** unknown agent outcomes now have owner resolution APIs/UI (Audit 05); the run remains
    `needs_attention`.
11. **Flight-recorder payloads are bounded and key-redacted, not a full archive.** Prompt/result text
    can contain business secrets; semantic field-level redaction is not implemented.
12. **No cross-worker agent cancellation mid-call.** Cancellation is observed through the task
    signal/lease path; provider/tool cancellation is cooperative (`AbortSignal`).

## Stage 10 residual limitations

19. **Replay is recorded-output reconstruction, not live re-execution.** It reads the exact workflow
    version and recorded calls, creates immutable `execution_replays` records, and never invokes a
    provider or tool. It does not replay a workflow graph, partial/running runs, or transcripts over
    1 MiB.
20. **Divergence detection is limited.** It compares recorded LLM task outputs and agent final
    checkpoints to stored task outputs. A tool workflow node's recorded output is accepted without an
    independent recomputation.
21. **Call counts count admitted attempts.** A crash/retry of a standalone tool or agent call consumes
    another attempt unit; the ledger does not deduplicate retries by logical effect.
22. **Run token counters use PostgreSQL `integer`.** Extremely large lifetime token budgets are not
    supported by this schema.
23. **No budget/pricing management UI or API.** Operators need direct PostgreSQL access to configure
    prices and no endpoint changes limits after run creation.

## Audit 04 residual limitations

24. **Flight-recorder history has no cursor export API.** It is a bounded snapshot with per-collection
    limits; large histories require changing the limit or querying PostgreSQL directly.
25. **Gemini 3 thought signatures are not preserved.** Function calling on models that mandate
    provider-opaque signatures may require a future message-contract extension or compatible models.
26. **Provider base URLs are operator-trusted.** The adapter rejects credentials/query/fragment,
    non-loopback HTTP, and redirects, but a trusted operator can still point an HTTPS URL at another
    host. Provider configuration is not writable through the API.
27. **No live paid provider verification.** Deterministic loopback fixtures remain the automated
    compatibility evidence.

## Stage 11–13 residual limitations

28. **Approvals are workspace-internal.** There is no email/Slack/SSO/external approver integration;
    session users must be workspace members, and API keys need `approvals:read`/`write`.
29. **Operator attestations are not provider-confirmed.** Attested outcomes are explicitly labeled and
    do not automatically release potentially incurred provider charges.
30. **GitHub integration is read-only and fixture-tested.** It does not post comments, approve, merge,
    or modify repositories. No live paid/private GitHub integration test is part of the automated gate.
31. **GitHub content is untrusted.** Bounded diff/patch content can be truncated; prompt-injection
    detection is heuristic and not a security certification.
32. **SSE uses per-connection PostgreSQL polling.** No LISTEN/NOTIFY or multi-process fan-out; high
    fan-out/load behavior is not benchmarked. Streams are bounded per process/workspace.
33. **Flight-recorder history has no cursor export.** The dashboard is a bounded snapshot/timeline.
34. **No production web packaging.** The React app uses a Vite dev proxy; TLS/reverse-proxy deployment,
    CSP, and static hosting are not verified.
35. **Superseded for CLI/SDK/self-hosting (Stage 14).** No drag-and-drop workflow builder; Stages 15–17 remain planned.

## Audit 05 residual limitations

36. **Unrelated cancelled approvals cannot be re-approved.** If a parallel branch is waiting for
    approval when another branch becomes `needs_attention`, the approval is cancelled. Attesting the
    unknown branch does not revive that unrelated approval; the run must be terminated or restarted.
37. **`needs_attention` cancellation is a no-op.** Ordinary run cancellation returns the terminal
    `needs_attention` run unchanged; owners must use `terminate`/`confirm_failure` or
    `attest_task_outcome`.
38. **Operator safe resume grants one extra attempt per explicit action.** It does not reset attempt
    history, and repeated operator actions can grant repeated attempts by design.
39. **Per-run event transactions serialize on an advisory lock before row locks.** This removes the
    commit-order/FK deadlock but bounds per-run write concurrency; no throughput benchmark is claimed.
40. **SSE remains per-connection polling.** No LISTEN/NOTIFY, multi-process fan-out, or load benchmark.
41. **GitHub patch limits use JavaScript string length.** Multi-byte content can exceed the nominal
    byte label while remaining response-bounded; analysis is heuristic and read-only.
42. **No production web packaging, CLI, SDK, external approval integration, or GitHub write-back.**
43. **Container-backed tests run serially within packages.** This stabilizes Testcontainers timing but
    increases local gate duration.

## Stage 14 residual limitations

44. **SDK contracts are manually derived.** There is no OpenAPI generation; controller changes must
    be reconciled with `packages/sdk/src/types.ts` and tests.
45. **SDK is API-key-only.** Workspace/API-key management remains browser-session-only; there is no
    cookie/session SDK.
46. **SDK and CLI are private workspace packages.** No npm publication, package-name availability,
    signing, or release automation is claimed.
47. **Compose buildx fallback.** `docker compose build` requires buildx >=0.17; use
    `scripts/selfhosted-build.sh` on older hosts. Images are verified on the local amd64 host only.
48. **No TLS automation or public deployment.** Remote HTTPS termination, certificate management,
    proxy hardening, and firewall policy are operator responsibilities.
49. **Backups are manual.** `pg_dump`/`pg_restore` procedures are documented but not scheduled or
    automatically verified.
50. **No multi-architecture images, Kubernetes manifests, SBOM/signing, or hosted deployment.**
51. **Packaged Playwright is optional** (`RUN_PLAYWRIGHT=1`) because browsers may not be installed in
    every environment; the default packaged verifier uses SDK/CLI and proxy HTTP/SSE.
52. **Local cookie override risk.** `COOKIE_SECURE=false` must never be used for remote HTTP; TLS and
    `COOKIE_SECURE=true` are mandatory outside loopback.
53. **Single nginx proxy and per-connection SSE polling.** No proxy HA/load test or multi-process
    stream fan-out is benchmarked.
54. **Trusted-proxy assumption.** Nginx overwrites `X-Forwarded-For` with `$remote_addr`; replacing
    it with another proxy requires equivalent header hygiene and a correct trust configuration.
55. **Delimiter-containing PostgreSQL passwords require an explicit `DATABASE_URL`.** The Compose
    default builds the URL from simple variables; set an encoded `DATABASE_URL` for `/`, `?`, or `#`.

## Execution and operations

13. **No live mid-query database reconnect test.** Pool recreation after outage is covered; an
    in-flight query reconnect is not.
14. **No throughput, fairness, or load benchmarks.** Correctness tests do not establish capacity.
15. **No automatic backup/restore, production migration rollout, read replicas, or pooler.**
16. **No metrics/tracing/security headers.** Request IDs and metadata-only logs exist.
17. **Remote CI execution is unverified.** The workflow definition exists and is pinned.
18. **Superseded for frontend, read-only GitHub integration, and human approvals (Stages 11–13).** CLI and SDK remain absent.
