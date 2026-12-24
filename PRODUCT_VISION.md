# Product Vision

## Summary

Resumable is an open-source, local-first durable execution and orchestration platform for AI
workflows. Its promise is simple: **build AI agents that survive failure**.

AI applications increasingly combine language models, tools, external APIs, human decisions, and
long-running processes. Traditional request/response code and simple job queues do not provide the
execution guarantees these workflows need. A crash, timeout, malformed model response, or
duplicated retry can lose work, repeat side effects, or produce an unreliable result.

Resumable aims to provide the execution infrastructure that makes AI workflows dependable and
understandable.

## Who it is for

- AI engineers building agentic products and internal automation.
- Small teams that need durable execution without operating a complex distributed platform.
- Developers who want to self-host execution state and use their own model credentials.
- Operators who need visibility into cost, failures, retries, and approvals.
- People learning how durable execution systems work through a real, documented codebase.

## Problems addressed

1. **Lost progress.** A worker crash should not erase completed steps or force a workflow to start
   over.
2. **Duplicated operations.** At-least-once task retries can repeat work. Effect-specific
   idempotency and an explicit operator path for uncertain outcomes keep that risk visible.
3. **Invalid model output.** Structured outputs must be validated at the boundary, with failures
   visible and recoverable.
4. **Uncontrolled spending.** Reserve call and token budgets before dispatch, and reconcile them
   with recorded usage. Actual provider charges remain a separate accounting boundary.
5. **Difficult debugging.** Every run should have a flight recorder: inputs, model responses, tool
   calls, retries, state transitions, and approvals.
6. **Unreproducible failures.** Recorded outputs should support deterministic replay and testing
   without repeatedly calling paid models.
7. **Unsafe automation.** Human approval gates should be a first-class part of workflows that take
   consequential actions.

## Product principles

- **Local-first and self-hosted.** Execution state belongs to the operator.
- **Durable by design.** Persistence and recovery are core behavior, not add-on features.
- **Observable by default.** A failed run should explain what happened.
- **Budget-aware.** Cost controls are part of the execution model.
- **Replayable.** Recorded execution should be reproducible for debugging and tests.
- **Honest guarantees.** Claims are limited to behavior proven by tests. Resumable will not claim
  exactly-once external effects.
- **Straightforward engineering.** Prefer a small number of well-understood components over a
  distributed platform adopted prematurely.
- **Open source.** The code and architecture are available under the MIT License.

## Initial MVP scope

- Durable workflow execution engine with persistent checkpoints.
- PostgreSQL-backed API and worker processes.
- Static DAG definitions with checkpointed dynamic agent execution.
- AI agent runtime with validated tool calling and structured outputs.
- Budget controls and execution history.
- Execution inspector and recorded-output replay.
- Human approval gates.
- React execution dashboard.
- Developer CLI and TypeScript SDK.
- Self-hosted Docker Compose distribution.

The original 14-day sprint target and delivery checkpoints are recorded in the roadmap. The V1
matrix lists implemented, limited, deferred, and unsupported behavior. [Roadmap](ROADMAP.md) ·
[V1 feature matrix](docs/release/FEATURE_MATRIX.md)

## Distribution and open-source model

Resumable is distributed under the MIT License. The initial product is self-hosted: operators run
their own API, worker, PostgreSQL database, and model integrations. The local playground uses
simulated or recorded responses. A hosted playground and hosted storage of provider credentials
are outside the V1 distribution.

The open-source model is intended to make the execution engine inspectable, auditable, and
extensible. A hosted offering may be explored later, but it is not part of the initial commitment.

## Explicit non-goals for the initial release

- Executing arbitrary user-provided code in the worker or playground.
- Storing external users' LLM credentials in a hosted service.
- Claiming exactly-once delivery for external side effects.
- Operating Kafka, Redis, Kubernetes, or microservices without a demonstrated need.
- Publishing reliability or performance claims that are not backed by reproducible tests.

## Success criteria

- A replacement worker safely recovers eligible work after lease expiry and retains completed
  steps. Uncertain external effects enter operator review.
- Fenced completion and durable effect records keep retries and ambiguous effects visible.
- Invalid structured model output fails predictably and visibly.
- Budget admission blocks calls beyond configured reservations and accounts for recorded usage.
- A recorded run can be replayed without calling a live model.
- Every significant claim in the documentation is supported by an automated test or clearly marked
  as planned.

## Questions explored during the sprint

- Which workflow definition format best balances static validation and dynamic agent behavior?
- How should approval timeouts and escalation policies work?
- Which idempotency contract should tool integrations expose?
- What is the minimum useful self-hosted deployment footprint?
- How should replay handle non-deterministic external tools?

The current design uses versioned JSON DAGs, persisted approval deadlines, execution effect
classes, one-host Compose packaging, and reconstruction from recorded tool and model outputs.
Future changes require their own evidence and scope decision. [Engineering decisions](docs/adr/) ·
[Future opportunities](docs/FUTURE_OPPORTUNITIES.md)
