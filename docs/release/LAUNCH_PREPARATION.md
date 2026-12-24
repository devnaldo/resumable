# Launch preparation

## Proposed GitHub repository settings

**Description**

> Local-first durable execution for AI workflows with PostgreSQL-backed recovery, budgets, human approval, and a live execution dashboard.

**Topics**

`durable-execution`, `workflow-engine`, `ai-agents`, `postgresql`, `typescript`, `self-hosted`,
`human-in-the-loop`, `observability`

**Initial version**

`v1.0.0-rc.1` for a source release candidate. Use the [release notes](RELEASE_NOTES.md).
A source release can carry this version while the private workspace packages remain at their
existing versions.

## Demo recording storyboard

| Segment   | What to show                                                                                                                                                                                                |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00–0:45 | Open a synthetic workspace from the Compose quickstart. Start a mock run and show the graph, task attempts, and live events.                                                                                |
| 0:45–1:45 | Start the human approval scenario. Open the inbox, enter a synthetic reason, approve, and show the dependent step resume.                                                                                   |
| 1:45–3:00 | Run the recovery demonstration in a disposable environment. Show the slow task, the worker process exit, the expired attempt, and the replacement attempt. Point out the unchanged completed upstream step. |
| 3:00–3:45 | Inspect the flight recorder and create a recorded-output replay. Show the source workflow version and reconstructed transcript.                                                                             |
| 3:45–4:30 | Start the budget exhaustion scenario and show the recorded admission rejection. Close with the local setup and measured worker scaling reference.                                                           |

Use synthetic prompts, workspace names and input data. Check the recording for visible API keys,
cookies, environment files, local accounts, or unrelated terminal output before sharing it.

## Draft technical launch post

> I'm preparing Resumable, a local-first workflow engine for AI applications that need to survive
> worker failures. It uses PostgreSQL for task leases, durable progress, budgets, approvals, and
> execution history. Start it with Docker Compose and try the deterministic examples without a
> model provider account.
>
> The demo walks through a human approval, an interrupted worker, and a replay reconstructed from
> recorded output. A retried task can run again. When a worker loses evidence about the outcome of
> an external operation, Resumable puts the run into operator review. The local benchmark includes
> observed throughput, queue delay, and the contention we saw with four workers.
>
> The first candidate targets one trusted host. If you run it, I'm interested in reproducible
> failure cases and improvements to the local developer workflow.
>
> Repository and demo: [owner to insert approved public URLs]

## Owner review and manual actions

- Review the exact release commit, local verification, feature matrix, third-party attribution,
  and intended license and author information. [Release checklist](RELEASE_CHECKLIST.md) · [License](../../LICENSE)
- Decide repository visibility and configure the actual security-reporting channel before opening
  it. Confirm support, community moderation and vulnerability report handling. [Security policy](../../SECURITY.md) · [Support](../../SUPPORT.md)
- Review tracked files and the historical synthetic screenshot finding before changing repository
  visibility. Coordinate any decision about history separately.
- Run the pinned CI workflows on GitHub and verify their results. Confirm repository permissions,
  branch rules, and displayed checks.
- Review the demo recording and final public URLs. Publish the repository, source release and post
  only after owner approval. Apply the chosen tag to the exact reviewed commit.
- Treat real provider-account checks, remote TLS and multi-architecture builds as separate
  validations. Decide on public npm packages only if distribution scope changes.
