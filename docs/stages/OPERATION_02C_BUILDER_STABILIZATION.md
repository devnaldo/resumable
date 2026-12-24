# Operation 02C · Builder stabilization

[Operation 02 implementation](OPERATION_02_VISUAL_WORKFLOW_BUILDER.md) ·
[Operation 02B acceptance](../product-audit/operation-02b/01_EXECUTIVE_SUMMARY.md) ·
[Development journey](../engineering/DEVELOPMENT_JOURNEY.md#operation-02c--visual-builder-stabilization)

## Scope and changes

| Finding                                      | Cause and change                                                                                                                                                                                                                                       |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| U01 · Intermittently hidden canvas           | Controlled React Flow nodes lost measured dimensions during re-projection. EditorCanvas retains dimensions in the view, waits for complete card bounds, and fits those bounds after restore, viewport resize, auto-layout, or an explicit request.     |
| U02 · Revoked keys shown as active           | ApiKeysPage ignored the existing API revocation timestamp. The page displays persisted state, updates immediately after a successful revoke, then refreshes the list. Revoked rows offer no revoke action.                                             |
| U03 · Member key controls                    | ApiKeysPage rendered the form for both roles even though all key administration endpoints require an owner. Layout and the page now use the active workspace role. Settings and unresolved-run controls retain owner checks.                           |
| U04 · Missing mobile navigation and overflow | The desktop sidebar was hidden below 768 px. The mobile shell now exposes a disclosure for workspace routes and sign-out. Grid tracks and scroll containers constrain the key and member tables.                                                       |
| U05 · Single-response simulator              | The default simulator emits a generic terminal response. The inspector describes that behavior. A scripted test-only provider drives the actual agent and calculator.                                                                                  |
| U06 · Provider setup and availability        | Live providers depend on worker environment credentials and workspace grants. The inspector describes setup and when availability is checked. In-app configuration and preflight availability belong to Operation 03.                                  |
| U07 · Dense flight recorder                  | The flat event stream and detailed payloads are still present. Grouping and diagnosis improvements remain open.                                                                                                                                        |
| Duplicate and rename controls                | Existing document helpers were disconnected from the inspector. Duplicate copies configuration and upstream mappings with a fresh ID and nearby position. Rename updates dependency references and layout atomically. Both use existing undo and redo. |

React Flow dimensions stay outside the authoring document. Measuring the canvas through a fixed
time delay can race restored cards and resize events. Storing a second graph would couple edits
to a second source of truth. The existing draft/version transaction continues to check both
the revision and version head under the shared workflow lock.

The runtime maps terminal output using the configured response format after the tool loop.
Provider request negotiation is unchanged. This keeps tool-call requests compatible while
allowing the agent to map a calculator-backed JSON response to named workflow outputs. A
completed agent reuses the final checkpoint outputs when execution re-enters it.

## Isolated acceptance

The test stack used PostgreSQL on port 15436, API on port 14023, and Vite on port 15023.
The credential-free worker at
[operation-02c-worker.mjs](../../apps/worker/test/fixtures/operation-02c-worker.mjs) uses the real
execution store, agent, calculator, and model executors with two worker slots. The fixture
entrypoint is under tests. Applying and listing migrations through
`node packages/database/dist/cli.js latest` and `node packages/database/dist/cli.js status`
confirmed versions 0001 through 0017 on the disposable database.

The final parallel acceptance passed in 6.8 seconds with one two-slot worker. The process count
was checked before and after the test. It recorded
these UTC model-call intervals on December 12, 2026.

| Branch  | Recorded start | Recorded finish |
| ------- | -------------- | --------------- |
| Summary | 10:31:35.472   | 10:31:36.497    |
| Quality | 10:31:35.614   | 10:31:36.649    |

The overlap was 883 ms. The initial task finished before both branch claims. The final claim
was at 10:31:36.680, after both branches completed. Its two mapped outputs matched the two
model responses. The history contained one ready event per branch, one successful attempt
per task, and four successful task events.

The browser authored three numeric inputs, mapped them into an agent with the calculator
allowlisted, published v1, and ran the immutable version. The final headed Chromium run passed in 1.1 minutes with 300 ms slow motion.
A recorded headless run also passed in 11.3 seconds after earlier headed attempts timed out. The run had four model responses
and three calculator outcomes (25, 60000, and 40). Its eight checkpoints alternated model
response and tool result for three rounds, followed by the fourth model response and final
checkpoint. Recorded replay succeeded and preserved the source model and tool history.

## Evidence

- [Mobile workspace navigation and revoked key](../screenshots/operation-02c/mobile-navigation-revoked-key.png)
- [Saved mobile canvas](../screenshots/operation-02c/restored-canvas-390.png)
- [Renamed and duplicated nodes](../screenshots/operation-02c/renamed-and-duplicated.png)
- [Second editor retains local changes after a conflict](../screenshots/operation-02c/publication-conflict.png)
- [Completed business agent](../screenshots/operation-02c/business-agent-succeeded.png)
- [Recorded business agent walkthrough](../screenshots/operation-02c/business-agent-walkthrough.webm)

## Recovery and budgets

The focused agent integration suite passed 19 tests in 34.31 seconds. The calculator fixture
interrupted after the second model response was committed. The first claim recorded two model
calls and one tool call. The second attempt completed the two remaining model calls and two
remaining tools. The agent retained one execution and checkpoint sequences 1 through 8.
The persisted tool arguments and results were `((150000-120000)/120000)*100 → 25`,
`150000-90000 → 60000`, and `(60000/150000)*100 → 40`. Subsequent requests included every prior
tool result, and the final response used those results. Four model and three tool reservations
reconciled, leaving eight tokens used and zero aggregate reservations. Replay added no calls.
Other tests in the suite exercised iteration, model, and tool limits and ambiguous-effect
handling. Recovery here follows the journal boundary after a completed step.

## Browser verification commands

Run from the repository root against the isolated server, with Node 24.23.0 on PATH.

```bash
export RESUMABLE_WEB_URL=http://127.0.0.1:15023
export RESUMABLE_E2E_API_URL=http://127.0.0.1:15023/api/v1
corepack pnpm --filter @resumable/web exec playwright test e2e/editor-stabilization.spec.ts e2e/workflow-editor.spec.ts e2e/workflow-publication.spec.ts e2e/workspace-permissions.spec.ts
RESUMABLE_OP02C_FIXTURE=1 corepack pnpm --filter @resumable/web exec playwright test e2e/runtime-acceptance.spec.ts --grep 'two worker slots'
RESUMABLE_OP02C_FIXTURE=1 RESUMABLE_OP02C_HEADED=1 corepack pnpm --filter @resumable/web exec playwright test --headed e2e/runtime-acceptance.spec.ts --grep 'multi-step'
corepack pnpm --filter @resumable/execution test test/agent-execution.test.ts
corepack pnpm --filter @resumable/api test test/workflows.http.test.ts
```

The editor and workspace cases passed across the initial batch and desktop retry. The combined
rerun had seven passes and two timeouts under concurrent test load. Both timed-out cases passed
the serial retry in 58.1 seconds. The publication HTTP suite passed 15 tests in 28.24 seconds,
including concurrent version allocation, legacy and draft publication, repeated receipts, and
database immutability. SDK and CLI suites independently passed 13 and 12 tests.

The editor, runtime, and publication workstreams began in parallel. The orchestrator finished
their outstanding browser and integration verification after the workers hit usage limits.

The final owner and member rerun passed both cases in 15.4 seconds after putting status and
revocation actions before horizontally scrollable metadata.

## Repository verification

`npm_config_workspace_concurrency=1 corepack pnpm verify` exited successfully. It ran Prettier,
ESLint, the workspace build, TypeScript checking, and all test scripts. The web build and
repository lint also passed after the mobile status column adjustment. The Vite build emitted
warnings about the large browser chunk and a bundled React compiler directive.

| Package   | Passed | Vitest duration |
| --------- | -----: | --------------: |
| Database  |     44 |         168.06s |
| Engine    |     61 |           873ms |
| SDK       |     13 |           728ms |
| Web       |     22 |           8.45s |
| CLI       |     12 |           1.24s |
| LLM       |     15 |           2.32s |
| Agent     |      8 |           3.54s |
| Execution |    109 |         199.59s |
| API       |     93 |         138.75s |
| Worker    |     18 |          46.07s |

All 395 tests and 11 distinct browser scenarios passed. The browser total counts successful
scenarios across the focused runs and retries. The local Markdown and book link checks passed.
The book retains the historical repeated verification identifiers V-084, V-085, and V-086.
The release audit, live provider setup, paid calls, public deployment, and flight-recorder
grouping were outside this checkpoint's acceptance scope.
