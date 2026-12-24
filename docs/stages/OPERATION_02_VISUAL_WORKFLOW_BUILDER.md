# Operation 02 checkpoint

The approved builder is implemented as another authoring path for schema-version 1. It includes
the interactive canvas, forms and data mapping, revisioned shared drafts, immutable publication
and version-pinned run launch. Published layouts are stored independently. Provider management,
new trigger and integration types, collaboration and the public website remain deferred.

[Implementation plan](../product-development/visual-workflow-builder/IMPLEMENTATION_PLAN.md) ·
[Architecture decision](../adr/0022-visual-workflow-authoring.md) ·
[Development chronology](../engineering/DEVELOPMENT_JOURNEY.md#operation-02--visual-workflow-builder)

## Verification before browser acceptance

- Engine Vitest, 61 passed.
- Web Vitest, 19 passed across 7 files.
- Workflow HTTP integration, 15 passed on disposable PostgreSQL.
- Database integration and execution schema, 25 passed on disposable PostgreSQL.
- Workspace type-checking, web production build and scoped lint passed.
- API, worker and web images built with direct Buildx. Packaged migrations 0001–0017 succeeded
  in the uniquely named verification project.

## Final packaged browser verification

Chromium passed all six scenarios in 42.9 seconds on the isolated Compose application with
simulated providers. Two scenarios exercised visual authoring, exact-version execution, recorded
LLM input propagation, approval and rejection, reconnect, import/export and canonical hashes,
agent and tool configuration, cycle prevention, keyboard authoring and narrow-screen draft conflicts.
The documented browser walkthrough produced eleven [screenshots](../screenshots/visual-workflow-builder/).

Browser review exposed a canvas timing issue after layout. The editor schedules viewport fitting
after React Flow updates, and the browser test requires the final node to be inside the viewport
before capture. The run output screenshot test uses the collapsible output summary as its target.
The original Compose build command required a newer Buildx plugin than the one installed locally,
so verification used direct Buildx builds and Compose to start the packaged images.

The browser verification workstream became unavailable during the source-run follow-up. The
orchestrator finished the packaged browser run and independently verified the result.
