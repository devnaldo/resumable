# Stage 4 — Workflow Definitions and DAG Validation

- **Date:** 2026-12-07
- **Status:** Independently accepted after Audit 02
- **Owner:** Kartik Mohan
- **Stage 3 commit:** `39def11 feat(auth): implement authentication and workspace isolation`
- **Next checkpoint:** Stage 5 — execution engine and durable runs (not started)

## Objective

Add the declarative workflow-definition layer and immutable version persistence. Validate DAGs and
node configurations without implementing execution, workers, runs, leases, checkpoints, AI
providers, or a frontend.

## Scope

### In scope

- Framework-independent `packages/engine` package.
- Version 1 JSON-compatible workflow schema.
- LLM, tool, agent, human-approval, and transform node declarations.
- Explicit inputs, dependencies, retry/timeout configuration, and output references.
- Iterative graph validation, deterministic ordering, cycle/self-reference rejection.
- Graph-size and payload limits.
- Workspace-owned workflows and immutable versions.
- Transactional, concurrency-safe version numbering.
- Validated workflow HTTP endpoints.
- Unit, property-based, real PostgreSQL, and HTTP tests.
- Example branching/convergence workflow.

### Out of scope

- Execution engine, workers, runs, tasks, steps, leases, checkpoints, retries at runtime, replay.
- AI provider calls, tool execution, approval execution, budgets, or frontend.
- Arbitrary executable user code, eval, or JavaScript expressions.
- Workflow editing or deletion endpoints.
- Run tables or any Stage 5 persistence.

## Engine package

```text
packages/engine/
├── package.json
├── tsconfig.json
├── tsconfig.build.json
├── vitest.config.ts
├── src/
│   ├── constants.ts
│   ├── errors.ts
│   ├── graph.ts
│   ├── index.ts
│   ├── schema.ts
│   ├── types.ts
│   └── validation.ts
└── test/
    ├── example.test.ts
    ├── properties.test.ts
    └── validation.test.ts
```

Public API:

- `workflowDefinitionSchema`
- `validateWorkflowDefinition(input)`
- `validateWorkflowDefinitionJson(raw)`
- `assertValidWorkflowDefinition(input)`
- `WorkflowValidationError`
- constants and normalized/validation types.

The package imports no NestJS, HTTP, or database code.

## Definition schema

Top level: `schemaVersion: "1"`, optional description, inputs, nodes.

- Inputs: name, type (`string|number|boolean|json`), required flag, optional JSON default with
  primitive type compatibility.
- Nodes: stable identifier, type, dependencies, input reference map, declared outputs, optional
  retry `{ maxAttempts, backoffSeconds }`, optional timeout.
- Node configs are strict discriminated objects:
  - `llm`: simulated provider, model, prompt, optional temperature.
  - `tool`: tool name and JSON parameters.
  - `agent`: agent name and optional instructions.
  - `human_approval`: optional instructions.
  - `transform`: optional description only; no code.
- References: `$inputs.<name>` or `$nodes.<id>.outputs.<name>`; the node must be a transitive
  ancestor and the output must be declared.

Limits: 65,536 serialized bytes, 32 JSON nesting levels, 100 nodes, 50 inputs, 20 outputs/node,
50 dependencies/node, 30 input references/node, 64-character identifiers. Reserved `__proto__`
keys in arbitrary JSON are rejected.

## Graph algorithms

- Unique-ID, dependency, self-dependency, and cycle checks.
- Kahn's algorithm for cycle detection/topological sort, O(V + E).
- Binary min-heap for deterministic lexicographic ordering, O(V log V).
- Sorted roots/terminals and adjacency/dependents maps.
- BigInt ancestor bitmasks for O(1) upstream checks within the 100-node limit.
- Iterative traversal; no recursive DFS.

## Persistence

Migration `0003_create_workflow_tables` creates the tables; `0004_adjust_workflow_definition_size` raises the JSONB size backstop to 131,072 bytes while the engine remains at 65,536.

| Table               | Constraints                                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workflows`         | UUID PK; workspace FK cascade; creator FK restrict; unique `(workspace_id, name)`; name/description checks; timestamps.                                                               |
| `workflow_versions` | UUID PK; workflow FK cascade; positive version; JSONB object; 64-hex definition hash; unique `(workflow_id, version)`; JSON object/size checks; trigger rejects direct UPDATE/DELETE. |

Version creation:

1. Validate definition and compute canonical SHA-256 hash.
2. Begin transaction.
3. Lock the workflow row `FOR UPDATE` within the workspace.
4. Read `max(version)`, insert `max + 1`.
5. Update workflow timestamp.
6. Commit.

The unique constraint is a backstop. Cascaded workflow deletion is allowed by trigger-depth
handling; direct version mutation remains blocked.

## HTTP endpoints

| Method | Path                                                                      | Scope             | Purpose                                 |
| ------ | ------------------------------------------------------------------------- | ----------------- | --------------------------------------- |
| `POST` | `/api/v1/workspaces/:workspaceId/workflows`                               | `workflows:write` | Create metadata.                        |
| `GET`  | `/api/v1/workspaces/:workspaceId/workflows`                               | `workflows:read`  | List metadata + version counts.         |
| `GET`  | `/api/v1/workspaces/:workspaceId/workflows/:workflowId`                   | `workflows:read`  | Metadata.                               |
| `POST` | `/api/v1/workspaces/:workspaceId/workflows/:workflowId/versions`          | `workflows:write` | Validate + persist immutable version.   |
| `GET`  | `/api/v1/workspaces/:workspaceId/workflows/:workflowId/versions`          | `workflows:read`  | List version metadata (no definitions). |
| `GET`  | `/api/v1/workspaces/:workspaceId/workflows/:workflowId/versions/:version` | `workflows:read`  | Exact version + definition.             |
| `POST` | `/api/v1/workspaces/:workspaceId/workflows/definitions/validate`          | `workflows:read`  | Validate without persistence.           |

Sessions bypass API-key scopes. API keys must match the route workspace. Members may author
workflows; owner-only operations remain membership/API-key management. Every database query filters
by workspace ID.

## Example

`examples/workflows/branching-approval.json` contains:

- `outline` root.
- `draft` and `fact_check` branch from `outline`.
- `review` converges both branches.
- `approval` human-approval node.
- `publish` terminal transform.

It validates and produces the deterministic topological order
`outline → draft → fact_check → review → approval → publish`.

## Tests before Audit 02

| Suite     |  Files |   Tests | Result     |
| --------- | -----: | ------: | ---------- |
| Engine    |      3 |      41 | Passed     |
| Database  |      4 |      26 | Passed     |
| API       |     12 |      63 | Passed     |
| **Total** | **19** | **130** | **Passed** |

Engine coverage includes valid DAGs, duplicates, unknown/self dependencies, cycles, deterministic
ordering, limits, invalid configs, unknown keys, input references, malformed JSON, property-based DAG
invariants, and the example.

Database coverage adds workflow/version schema invariants, unique version numbers, direct
immutability, and cascaded parent deletion.

API coverage includes metadata creation/listing, validation without persistence, cycle/config
rejection, exact version retrieval, concurrent version creation, payload limits, cross-workspace
denial, API-key scopes/workspace binding, and creator-removal invalidation.

## Commands and verification

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm --filter @resumable/engine typecheck
corepack pnpm --filter @resumable/engine build
corepack pnpm --filter @resumable/engine test
corepack pnpm --filter @resumable/database typecheck
corepack pnpm --filter @resumable/database test
corepack pnpm --filter @resumable/api typecheck
corepack pnpm --filter @resumable/api test
corepack pnpm format
corepack pnpm verify
corepack pnpm audit --prod
docker compose config --quiet
```

Actual results: engine 41/41, database 26/26, API 63/63; full `verify` passed.

Compiled live smoke against Compose PostgreSQL (after explicit migrations 0002–0004):

- registration `201`, workspace `201`;
- validation `200`, `valid: true`, roots `["outline"]`, terminals `["publish"]`;
- workflow metadata `201`, version `201` with version `1` and 64-character hash;
- exact version retrieval `200` with the six expected nodes;
- SIGTERM exit `143` in 15 ms; ports 4000/5434 released; no Resumable containers left.

## Problems and resolutions

1. **Stage 3 migration tests assumed two migrations.** Stage 4 updated status/down/concurrency
   assertions for `0003_create_workflow_tables` and `0004_adjust_workflow_definition_size`.
2. **Database typecheck required DB-default columns on insert.** Workflow `description` and generated
   UUIDs were typed as insert-optional/generated.
3. **Concurrent version numbering needed serialization.** The workflow row is locked before reading
   the maximum version; the unique constraint is a backstop.
4. **Canonical hashing needed stable property order.** A recursive canonical JSON serializer sorts
   object keys before SHA-256.
5. **Payload limits at the API layer.** The body is re-serialized and validated against the 65,536
   byte engine limit; Fastify also enforces 128 KiB.
6. **Independent review findings.** See the review section below.

## Independent review

A read-only independent graph/persistence review validated graph algorithms against a reference
implementation, schema strictness, package boundaries, version concurrency, immutability, and
authorization. It found two P2 and two P3 issues; all were resolved:

- **P2 — deeply nested JSON threw `RangeError` and became a 500.** Added an iterative 32-level depth
  check before Zod parsing, a `RangeError` guard, and object/JSON regressions. Validation now returns
  a safe invalid result for deep objects.
- **P2 — JSONB text formatting could exceed the 65,536-byte database check for a valid engine
  definition.** Raised the database backstop to 131,072 bytes while keeping the engine/API limit at
  65,536, mapped `23514` to a safe 400, and added a near-limit persistence test.
- **P3 — arbitrary `__proto__` keys were silently stripped by Zod.** The engine now rejects reserved
  JSON keys with a safe issue.
- **P3 — unrecognized key names were echoed through issue paths.** Paths for unknown keys are now
  generic, and tests assert the sentinel key is absent from the serialized API response.

The review confirmed correct Kahn/lexicographic ordering, ancestor checks, cycle handling, package
boundaries, row-locked version numbering, immutability/cascade behavior, workspace filtering, scopes,
and canonical hashing.

## Known limitations

- No execution engine, workers, runs, tasks, leases, checkpoints, or replay.
- No AI provider/tool/approval execution.
- No workflow editing/deletion endpoint; changes require a new immutable version.
- 100-node V1 limit; no large-graph benchmark.
- Reference validation checks declared outputs, not runtime output types.
- Workflow deletion policy is not exposed; trigger cascade behavior is tested at the database layer.
- No frontend graph editor.

## Audit 02 independent acceptance

Audit 02 verified and strengthened Stage 3 authentication and workspace behavior alongside Stage 4.
The [development journey](../engineering/DEVELOPMENT_JOURNEY.md#audit-02--independent-authentication-and-workflow-review)
records the findings, regression evidence, trade-offs, and future learning exercises.

- Migrations 0005 and 0006 strengthen ownership, issuer-key revocation, and version immutability.
  They preserve genuine parent cascades. The 0004 rollback test verifies transactional refusal
  for incompatible JSONB rows.
- Workflow writes recheck the active credential and tenant membership in their transaction.
  Preview and publication share the compact normalized and JSONB text limits.
- Independent algorithms checked 150 generated DAGs. Real PostgreSQL tests cover ownership
  races at two isolation levels, concurrent version numbering, and canonical JSONB round trips.
- Node 24.23.0 and pnpm 10.34.9 ran frozen installation, Compose configuration validation, and
  the complete gate. The production advisory check was clean. The full advisory check reported
  four moderate development-only Testcontainers findings. No dependency override was added.
- The full gate finished with 47 engine, 29 database, and 71 API tests in 20 files, all passing.
  Remote CI remains unverified. Stage 5 has not started.
