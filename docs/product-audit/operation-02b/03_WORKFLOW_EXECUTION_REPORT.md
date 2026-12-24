# Workflow execution evidence

All runs used synthetic inputs and disposable workspaces on the packaged verification stack. The
browser authored the definitions except when exercising the bundled Playground and PR fixtures or
the explicit import/export path. Runtime assertions read persisted records using the same
synthetic sessions.

## A · Article reviewer

`article → LLM review → LLM rewrite → Human approval → Transform`

The workflow used a required text input, the Simulated provider with model names `review-model`
and `rewrite-model`, mapped review feedback into the rewrite node alongside the original article,
and passed the rewrite value to the final transform. The input was “A fictional article about
testing durable workflows.”

The headed Chromium scenario recovered a saved draft after reload, published v1, inspected
approval context and succeeded on approval. On a separate run, rejection produced a failed run
and withheld successful continuation. One deliberate SSE disconnect recovered. The rewrite
call's persisted request contained the exact article and the upstream task's recorded feedback.
The final report matched the rewrite output. Export/import produced equal normalized definitions
and equal canonical hashes. The full scripted scenario took 44.9 seconds at 300 ms slow motion.
[Canvas](screenshots/06-complete-workflow.png) · [Output](screenshots/11-final-output.png) ·
[Headed recording](videos/article-review.webm)

### Replay and accounting follow-up

Run `7379b502-2748-4910-a764-5addd51dccfc` succeeded with two recorded model calls and final
report “Mock response from rewrite-model.” Both calls reconciled to four tokens in total and
zero outstanding reservations. The zero estimated cost is not a provider invoice. Recorded-output
replay `e79ed57b-9123-4134-904b-742748dfb1ff` succeeded. **PASS** for persisted execution and
replay. Canvas rendering after draft reload was intermittent in a separate faster run.
[Article replay](screenshots/independent-article-replay.png)

## B · Business agent

`business → AI agent (calculator allowed, four iterations maximum) → report output`

The visual form configured a business-analysis agent and accepted “Revenue 1200, expenses 800,
prior revenue 1000.” Run `32599db4-23be-41e7-8b79-fbe5332ad509` succeeded with one simulated model
call, two checkpoints and zero tool calls. Its report was “Mock response from mock-model.”
Expected business values were 20% revenue growth, 400 profit and approximately 33.33% profit
margin. The simulated provider did not request calculator execution, so these values and a
multi-turn tool loop were not verified. **PARTIAL.**
[Business agent run](screenshots/independent-business-agent-run.png)

## C · Parallel Document Analysis

**PASS for dependency scheduling and fan-in.** Browser built and published `document` (required text) into two independent simulated LLMs (models `summary-fixture` and `quality-fixture`). Each mapped the document into its request and declared a named output. The transform depended on both and mapped both values. Synthetic input was “Synthetic quarterly review.” Run `51c0de7a-595e-4b43-b7b1-40d44ccf46e7` succeeded on all three nodes. The transform returned both deterministic mock responses. Two tasks were marked ready before the first claim, each model call completed before the other started in this trace, and the transform was made ready after both succeeded. This demonstrates concurrent eligibility without demonstrating overlap in C. Persisted accounting shows two model calls and four used tokens. Replay and actual text analysis were outside this scenario. [Fan-in screenshot](screenshots/supplementary-parallel-fanin.png)

## D · Human Approval and Rejection

**PASS.** Browser published `Human Approval → Transform` with a 60-second expiry and decision mapping. Approval `5ea7de77-b211-491a-ba75-72f3365c7042` stayed pending across browser refresh, then succeeded with transform output `decision: approved`. Rejection `eb55a9ac-2d5d-40bc-8c53-18a0c7e0347d` failed with `APPROVAL_REJECTED` and cancelled the transform. Cancellation `20f44690-6ab9-418c-b9cb-4193ba179e0d` recorded `approval_cancelled`, cancelled both tasks, and left output empty. The untouched run `84676e06-edb2-4c7b-9f25-d2376647fe4d` emitted `approval_expired`, failed with `APPROVAL_EXPIRED`, and cancelled its transform. No model or tool calls. [Pending after refresh](screenshots/supplementary-approval-reload.png)

## E · Budget-Controlled AI Workflow

**PASS for token and call ceilings.** The browser launched the published C workflow with synthetic “Synthetic budget report” input. A 10,000-token ceiling succeeded in `afa64a6e-0aad-40c3-a2da-d916a45db4f9`. Two model calls reserved and reconciled budget, leaving four used and zero reserved tokens. A one-token ceiling in `8850e901-c65c-4aed-ac69-2d5b5aa5bdd2` failed with `BUDGET_EXHAUSTED`, zero reservations and zero recorded model calls. A one-model ceiling in `90e81f12-4c59-48d2-81bc-4b80fb61e250` allowed one call, then failed the sibling with `BUDGET_MODEL_CALL_LIMIT` and cancelled fan-in. For a separate browser-published PR Risk fixture template with fictitious PR #1, zero tool calls in `a5d28c7f-31c0-4305-9b63-1a5da8746284` gave `BUDGET_TOOL_CALL_LIMIT`, zero tool or model dispatches and cancelled downstream nodes. The displayed cost was estimated zero for these fixtures. A paid model bill and explicit cost ceiling were not tested. [Token failure](screenshots/supplementary-budget-failure.png) · [Tool ceiling](screenshots/supplementary-tool-budget-failure.png)

## F · Failure and Recovery

The browser's Playground produced deterministic success in `0f30aa7e-3425-4e7f-9df7-9cf16885471f`. The retryable fixture `dda0084f-c0fc-42c9-a2c4-f0e35ea131c4` scheduled a retry after its first simulated failure, recorded two budgeted tool attempts, then failed with `SIMULATED_RETRYABLE`. The normal delayed fixture finished at attempt 1 in `f1734ce1-a442-4dc9-b1b5-08250f9ccfcb`, establishing a no-crash baseline. The permanent pre-dispatch budget rejection in `5438f17b-9cef-4756-a3f4-5e43648e4bdd` failed without retry or model dispatch. The uncertain fixture `0622ec1d-6808-404c-a9a5-f85b90ae3551` entered `needs_attention`, with one admitted effect and no automatic retry. The browser's owner resolution action terminated the run as `failed` with `OPERATOR_TERMINATED` and preserved the task's `unknown_outcome`. [Uncertain run](screenshots/supplementary-uncertain-outcome.png)

Some Playground control names describe exercises that require manual worker intervention. In particular, Create run on Worker crash / recovery only launches a delay, as its note explains. Local worker operations were scoped to the isolated verification Compose project.

**PASS for actual recovery.** In `87a47a01-c87e-45b4-91ca-b1cc8b3fdd97`, a completed transform fed approval context. An operator approved through the browser with the worker stopped. PostgreSQL persisted `approval_approved` and the dependent transform became ready. It executed after worker start, returning `decision: approved`; the original result retained `attemptNumber: 1`. In `756ca407-da28-4c42-8af5-cae28e6cc298`, the isolated worker received SIGKILL when the delayed fixture had durably recorded `effect_admitted` and a reservation but had not finished. The restarted worker recorded `attempt_expired`, reconciled the prior reservation and scheduled the retry. Attempt 1 remained expired and attempt 2 succeeded, with output `attemptNumber: 2`. There were two budgeted test tool calls and zero remaining reservation. The worker was left running after success. [Offline approval](screenshots/supplementary-approval-worker-offline.png) · [Recovered lease](screenshots/supplementary-recovered-lease.png)

## G · Bundled GitHub PR fixture

`Fixture fetch → Fixture risk model → Human approval → Final report`

The headed scenario used **Create and run demo** and approved in the inbox. The follow-up
approved from run detail and inspected run `57f435f3-9efb-48e8-a4bd-ba111eb48517`. Fetch,
analysis, approval, and final nodes all succeeded. Fetch recorded repository, pull request, files,
truncation, and limits in task outputs. The flight recorder contained one model call and zero
entries in its separate tool-call list despite the successful standalone fetch task. The final
node exposed risk and approval outputs. Replay `d5c369da-0995-4a5f-a9a7-c99b612ba52a` succeeded
without adding a model call to the source run. **PASS** for the fixture.
[Approval evidence](screenshots/pr-risk-approval.png) · [Replay](screenshots/independent-pr-replay.png) ·
[Headed recording](videos/pr-risk.webm)

## H · Immutable version compatibility

`Manual run → Transform → report output`

Through the visual editor, v1 used description “Version one marker” and v2 used “Version two
marker.” Three browser starts returned version references 1, 2 and 1, with run IDs
`3b9ccef8-ea34-41b4-9147-21a8168300dc`, `6e299645-d6eb-42df-8a28-de088bb91e1d`, and
`373d4dd2-0c6b-4bef-91b5-1362227a1043`, respectively. All succeeded and each output contained
its version's marker. Historical v1 was loaded through **Edit from version 1** and explicitly
executed as v1 after v2 existed. Persisted definitions remained distinct. Version hashes were
`cfb81f2a15c4ffb4ffb9a4d5aca0766ce561107f17a39faa3735c5b895cfb8e0` and
`756d5ed3baeb9a4bb6aaede4bc8a266951c06df520e8979a120d6bb3ae6d24b2`. **PASS.**
[Historical v1 run](screenshots/independent-version-one-run.png)
