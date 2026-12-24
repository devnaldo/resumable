# Product pitch

## One sentence

Resumable is a self-hosted runtime that saves each step of an AI workflow so it can recover from worker failures, wait for human approval and show what happened.

## Plain-language explanation

Imagine asking AI to review a document, then having a teammate approve the review. Resumable keeps the review and the decision in a database. The two steps can happen hours apart, and the original process can stop in the meantime. If a model request disappeared before returning a result, Resumable gives you a record of what it knows so you can decide what to do.

## 30-second spoken pitch

I’m building Resumable for developers who’ve gone from calling a model once to running AI jobs with several steps. Once you add retries or ask a person to approve something, it gets hard to tell what already happened after a crash. Resumable saves the progress as it goes. You can inspect the model calls and decisions, see when a request might have gone through, and replay what was recorded without calling the model again.

## 60-second technical pitch

A model API call is easy to add. A four-step pipeline that must survive restarts, account for model usage, and wait overnight for human approval needs much more infrastructure. Resumable is a self-hosted execution service for those pipelines. An application submits a run against a published JSON workflow version. PostgreSQL stores the dependency graph’s execution state, attempts and evidence, and a separate worker claims ready work with leases and fencing. Nodes can transform data, call models, use supported tools, wait for approval or run a bounded agent loop. Model calls can reserve per-run budget before dispatch. If a worker loses an ambiguous external result, the run can surface it for operator review. The operator can inspect the graph and timeline, and reconstruct recorded outputs without another live request. The first fit is a small team operating a narrow internal AI process on one host.

## Interview explanation

The interesting boundary is between a durable database write and an external operation. A worker might send a model request, stop before receiving the response and leave no way to know whether the provider charged or completed it. Resumable uses a fenced claim and records effect admission before execution. Durable completion rejects stale claimants. Reassignable work can progress after expiry, and ambiguous external operations can be surfaced for operator review. Agents persist checkpoints and model/tool call evidence inside a bounded workflow node. Budget admission serializes reservations so parallel tasks respect a shared limit. Replay reads recorded evidence and can surface missing information. I would show the specific isolated recovery experiment and run records, describe the limits of the single-host release candidate, and reserve conclusions about adoption or large-scale operation until measured.

## GitHub positioning

**Repository description**

Self-hosted durable execution for AI workflows, with PostgreSQL-backed recovery, approvals, run budgets and recorded-output replay.

**Tagline**

AI workflows with progress you can recover and inspect.

**Proposed README opening**

> Resumable runs versioned AI workflows as durable background jobs. Connect transform, model, tool, agent and approval steps in JSON, then start runs from your app or the web console.
>
> Keep completed work in PostgreSQL, see when a request’s outcome is uncertain, and inspect the attempts, model usage and human decisions behind a run. Start locally with Docker Compose and a built-in mock workflow.

Below the opening, show a real run with partial progress or an outstanding approval, link to the credential-free quickstart, then provide author/publish/run instructions and clear deployment limits. Name the target audience directly as backend and platform developers building repeatable AI pipelines. Reasons to try are a local run without a live API credential, isolated runs against immutable definitions, explicit recovery semantics and consolidated run evidence. The core features are durable workflow execution, bounded tools and agent loops, shared per-run admission controls, approval decisions, run history and reconstruction. [Current implementation and examples](01_PRODUCT_UNDERSTANDING.md)

## Public website positioning

**Hero**

Keep AI workflows moving through failures and human waits.

**Supporting line**

Run versioned AI jobs on your own infrastructure. See completed steps, inspect model and tool calls, and learn when an interrupted request needs a human decision.

**Primary action**

Try the simulated recovery demo.

**Secondary action**

Run Resumable locally.

Explain a concrete review, then show durable progress and uncertain effects, human review, per-run limits and the execution record. Begin with a completed analysis, interrupt the simulated worker, show pending work and the preserved result, decide approval, then replay what was recorded. Follow with a separate ambiguous request and a budget rejection. [Detailed website plan](06_PUBLIC_WEBSITE_PLAN.md)

## Competitive positioning

This is a conceptual selection guide informed by current official documentation. It does not compare throughput, operational burden under load, maturity or total cost.

| Alternative               | Overlap and practical selection                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Temporal                  | Both use persisted execution history to withstand failures. Temporal exposes general-purpose Workflows and Activities, with event-history semantics. Favor it when the team needs a wider code-defined orchestration model. Consider Resumable when the narrower declarative AI step set and one console for budgets, approvals and recorded outputs fit the job. [Temporal durable execution](https://docs.temporal.io/durable-execution) |
| LangGraph                 | Both address checkpointed AI execution and human interrupts. Favor LangGraph when configurable Python agent control flow and thread-scoped state are central. Consider Resumable for a service boundary around fixed workflow versions, with bounded agent behavior nested in a step. [LangGraph persistence](https://docs.langchain.com/oss/python/langgraph/persistence)                                                                 |
| n8n                       | Both connect workflow steps and expose execution inspection. Favor n8n when authoring visually and connecting a broad set of services drive the requirement. Consider Resumable when explicit handling of ambiguous model effects and model-specific accounting explain the adoption decision. [n8n workflows](https://docs.n8n.io/build/understand-workflows.md)                                                                          |
| Inngest                   | Both preserve completed steps and support waits and durable execution. Favor Inngest when the app is already structured around functions, event triggers and flow controls. Consider Resumable when workflows should be published as data and operated through the self-hosted AI execution console. [Inngest execution concepts](https://www.inngest.com/docs/durable-execution/concepts)                                                 |
| A custom queue and worker | Familiar infrastructure and complete control may be sufficient for one or two idempotent operations. Resumable becomes attractive when approvals, accounting, ambiguous outcomes and inspectable evidence recur across workflows.                                                                                                                                                                                                          |

Avoid declaring exclusive capabilities. Describe the concrete combination a developer can try and its constraints.
