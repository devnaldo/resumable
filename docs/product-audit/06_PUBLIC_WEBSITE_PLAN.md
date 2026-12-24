# Public website plan

The public site should teach one central idea through an example: completed work survives a worker interruption, while an ambiguous external call can require a deliberate decision. The production application should support that developer once they install Resumable. Use separate domains or origins and keep the demo free of application authentication and production credentials.

## Information architecture

| Area                      | Content and user action                                                                                                                                                                        |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home                      | Definition, recovery story, run evidence, workflow/agent distinction, deployment boundary, links to the demo and quickstart.                                                                   |
| Interactive demo          | Guided recovery, failure and budget scenarios. Show what is simulated before a visitor runs them. Offer shareable URLs for fixture names or fixed scenarios.                                   |
| Examples                  | Text review, structured extraction, parallel assessments and PR risk. Provide tested definition downloads and link to authoring docs.                                                          |
| Documentation             | Install and verify a local stack, create the first workflow, understand each node and reference syntax, connect providers, operate approvals and ambiguous outcomes, use the API, SDK and CLI. |
| Self-hosting and upgrades | Versioned configuration reference, network and data boundaries, migration verification, compatibility, backups, restore, troubleshooting and upgrade ordering.                                 |
| Architecture              | One diagram for API/worker/PostgreSQL/provider. Explain leases, effect admission, agent checkpoints, budgets and replay alongside evidence and boundaries.                                     |
| Project                   | Link to the repository, license, contribution guide, issue tracker, releases and security reporting when publication is authorized.                                                            |

Use the hero and secondary action from the [pitch](02_PRODUCT_PITCH.md). Make first-run instructions available immediately from the homepage. Publish from versioned documentation or link to a single maintained source rather than letting setup guides drift.

## Demonstration sequence

1. Open a sample document review with validated input. Show the graph and start a fixture run.
2. Step through analysis completion and save its output visibly. Animate the relationship between worker and database only when an event changes.
3. Let the visitor stop and replace the simulated worker. Show a durable completed result and eligible pending work without resetting the timeline. Tag the affected attempt and avoid promising immediate recovery.
4. Let the visitor approve or reject the pending decision while the worker is offline. Show the resulting path after recovery.
5. Offer a separate ambiguous request branch. Stop after simulated dispatch and show why an operator sees unknown outcome. Keep human business approval distinct from operator reconciliation.
6. Show a reservation that succeeds and reconciles, then a separate budget admission failure. Label estimates and recorded usage as separate values.
7. Reconstruct recorded output and show a provider-call counter staying unchanged. Add an optional replay with missing evidence.
8. Offer PR risk as a second example with synthetic changes, bounded analysis, a reviewer decision and a downloadable template. Keep the fixture badge visible through the report.

Use keyboard-operable controls, a textual event list, pause/step/reset, and reduced-motion behavior. Avoid looping background motion. Use consistent status words with the product and explain each status next to its first appearance.

## Relocate discovery while preserving functionality

| Current surface                                   | Proposed destination                                                                                                                                                  | Preserve                                                                                                                                                                                                                                                             |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Failure Playground                                | Public guided demo and a credential-free quickstart template. An operator-only diagnostics link can live under workspace settings if ongoing support use warrants it. | Deterministic scenarios valuable in developer testing, run paths, fault and budget examples, and internal regression fixtures. Route removal should not change run execution semantics or expose a fault-injection endpoint.                                         |
| PR Risk                                           | Public example and optional importable template inside workflow creation.                                                                                             | Read-only GitHub fetch executor and bounded report pipeline, human review, data-truncation signaling, and fixture tests. Offer a fixture template first and instructions for replacing the fixture provider and fetch mode when a user has an authorized repository. |
| Run detail, graph, recorder, replay and approvals | Production navigation and links on related work.                                                                                                                      | Full operator evidence, approvals, execution actions and normal account authorization. In the site, illustrate their behavior using synthetic data only.                                                                                                             |

Current demonstration UI lives in [PlaygroundPage.tsx](../../apps/web/src/pages/PlaygroundPage.tsx) and [PrRiskPage.tsx](../../apps/web/src/pages/PrRiskPage.tsx). The repository also ships a [PR fixture definition](../../examples/workflows/github-pr-risk.json) and [GitHub executor](../../apps/worker/src/github.ts). Preserve the executor and template semantics while adjusting the navigation and funnel.

The current PR instructions suggest changing the tool parameter to `fixture: false`. The tool uses fixture data if **either** the parameter or the mapped input is true, and the checked-in workflow defaults `useFixture` to true. The PR page also submits `useFixture: true`. The real-data guide should document both switches and explain that the bundled `fixture-risk` model is deterministic. A live model requires its own authorized provider and a republished version. [PR page](../../apps/web/src/pages/PrRiskPage.tsx) · [GitHub executor](../../apps/worker/src/github.ts) · [Example definition](../../examples/workflows/github-pr-risk.json)

## Client simulation and isolated backend

The first site can be static. Define a fixed set of synthetic run traces and a client-side state machine for start, pause, terminate worker, replacement, approve, reject, token reservation and replay. Allow preset inputs or strictly bound local synthetic text. Render the data, graph and timeline from the same fixture state. Bundle prewritten PR excerpts. No visitor code, provider calls, external fetches, cookies from the application or owner credentials are necessary. Keep fixture revisions near the engine scenarios and use snapshot checks to detect semantic drift. State plainly that this illustrates the model of execution.

An optional real-engine demo would need a separate deployment, data store, worker pool, test identities and disposable sessions. Expose only fixed scenario endpoints with bounded input sizes, run quotas, request and session timeouts, concurrency limits and short TTL retention. Deny outbound access by default and use deterministic mock providers and fixture tools. Accept neither arbitrary workflow or code execution nor arbitrary destinations from anonymous requests. Keep demo network and database access physically or logically segregated from private workspaces, credentials and production cookies. Instrument resource usage and abuse signals with synthetic data. An actual worker-termination demonstration belongs here only if each session owns its worker or if a curated recorded trace can establish the same lesson. Make isolation and operational ownership prerequisites for this phase.

Live repository analysis, provider use, long-lived account data or arbitrary workflows would change the public demo’s risk and cost model. The client-only version can explain every core concept without them.
