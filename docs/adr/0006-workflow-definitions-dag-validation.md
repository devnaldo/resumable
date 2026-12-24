# ADR 0006: Workflow Definitions, DAG Validation, and Immutable Versions

- **Status:** Accepted
- **Date:** 2026-12-07
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 4

## Context

Stage 3 added identity and workspace tenancy. Stage 4 must add the declarative workflow-definition
layer that future execution will consume, without implementing the execution engine, workers, runs,
leases, checkpoints, AI providers, or a frontend.

Definitions must be validated before persistence, remain immutable once published, be isolated by
workspace, and expose enough graph metadata for a future engine and UI. Validation and graph
algorithms must be testable without NestJS, HTTP, or PostgreSQL.

## Decisions

### 1. Add a framework-independent `@resumable/engine` package

The package owns the declarative schema, graph algorithms, reference validation, and safe error
types. It depends only on Zod and Node built-ins. It imports no NestJS, Fastify, Kysely, or `pg`
code. The API adapts it at the controller/service boundary.

### 2. Version 1 declarative schema, no executable user code

A definition contains `schemaVersion: "1"`, optional description, workflow inputs, and 1–100 nodes.
Node types are `llm`, `tool`, `agent`, `human_approval`, and `transform`. Each has a strict typed
config; `transform` is descriptive only. No `eval`, JavaScript expressions, or arbitrary code is
accepted.

Node fields include stable identifier, dependencies, input references, declared outputs, optional
retry policy, and optional timeout. This accommodates future LLM/tool/agent/approval execution while
executing nothing in Stage 4.

### 3. Explicit limits and JSON payload validation

| Limit                 | Value              |
| --------------------- | ------------------ |
| Serialized definition | 65,536 UTF-8 bytes |
| JSON nesting depth    | 32                 |
| Nodes                 | 100                |
| Workflow inputs       | 50                 |
| Node outputs          | 20                 |
| Node dependencies     | 50                 |
| Node input references | 30                 |
| Identifier length     | 64                 |

Unknown object keys are rejected. The API serializes the parsed body and revalidates the byte limit
before persistence. Fastify additionally enforces a 128 KiB HTTP body limit.

### 4. Iterative deterministic graph analysis

Validation checks unique node IDs, unique dependency entries, existing dependencies, self-dependency
rejection, and cycles. Graph construction and traversal are iterative; no recursive DFS is used.

- Kahn's algorithm computes cycle detection and topological order in O(V + E).
- A binary min-heap makes the topological order lexicographically deterministic in O(V log V).
- Roots and terminals are sorted deterministically.
- Adjacency and dependents maps are built in O(V + E).
- Transitive ancestors are represented as BigInt bitmasks for O(1) ancestry checks; construction is
  O(V + E) bit operations for the permitted 100-node graph.

Input references use `$inputs.<name>` or `$nodes.<id>.outputs.<name>`. Validation resolves the
input/node/output and requires the referenced node to be a transitive ancestor. Self-references and
downstream references fail. Validation never echoes arbitrary user-supplied values in issue
messages.

### 5. Persist workflows and immutable versions

Migration `0003_create_workflow_tables` adds the tables; `0004_adjust_workflow_definition_size` raises the JSONB size backstop to 131,072 bytes to allow formatting headroom above the 65,536-byte engine limit.

- `workflows`: UUID, workspace FK, unique name per workspace, description, creator, timestamps.
- `workflow_versions`: UUID, workflow FK, positive integer version, JSONB definition, SHA-256
  definition hash, creator, timestamp, unique `(workflow_id, version)`.

Database checks require the definition to be a JSON object no larger than 131,072 bytes (allowing
JSONB text-formatting headroom above the 65,536-byte engine limit) and the hash to be 64 lowercase
hex characters. A trigger rejects direct UPDATE/DELETE of versions. Cascaded
workflow deletion is permitted by trigger-depth handling; direct version mutation remains blocked.

Version creation validates before opening a transaction, locks the workflow row with
`SELECT ... FOR UPDATE`, computes `max(version) + 1`, inserts, and updates the workflow timestamp.
The unique constraint is a backstop. Concurrent creation therefore yields unique sequential versions
rather than a retry race.

`definition_hash` is computed over canonical JSON with sorted object keys, so the same declarative
definition produces the same hash regardless of property order.

### 6. Add validated versioned workflow endpoints

All routes live under `/api/v1/workspaces/:workspaceId/workflows` and require authentication plus
workspace membership/API-key binding. API keys additionally need `workflows:read` or
`workflows:write`; browser sessions bypass API-key scopes.

| Method | Path                             | Purpose                                           |
| ------ | -------------------------------- | ------------------------------------------------- |
| `POST` | `/`                              | Create workflow metadata.                         |
| `GET`  | `/`                              | List workflows with version count/latest version. |
| `GET`  | `/:workflowId`                   | Workflow metadata.                                |
| `POST` | `/:workflowId/versions`          | Validate and persist an immutable version.        |
| `GET`  | `/:workflowId/versions`          | List version metadata without definitions.        |
| `GET`  | `/:workflowId/versions/:version` | Retrieve an exact version and definition.         |
| `POST` | `/definitions/validate`          | Validate without persisting.                      |

Workspace members may author workflow definitions; owner-only operations remain membership and
API-key management. Every query filters by workspace ID, so known identifiers do not bypass tenancy.

### 7. Do not create execution tables yet

No runs, tasks, steps, leases, checkpoints, events, budgets, or approvals tables are introduced.
Future runs must reference a workflow version ID and its immutable definition. Execution semantics
belong to Stage 5.

## Consequences

### Positive

- Validation is reusable without HTTP, NestJS, or PostgreSQL.
- Graph behavior is deterministic and tested with unit, property, and PostgreSQL/HTTP tests.
- Invalid graphs, cycles, bad references, bad configs, and oversized payloads fail before storage.
- Published versions are immutable and uniquely numbered under concurrency.
- Workspace isolation and API-key scopes are enforced on every workflow route.
- The example demonstrates branching, convergence, review, and approval without executing anything.

### Negative and limiting

- Only schema version 1 and five declarative node kinds exist.
- 100 nodes is a deliberate V1 limit; larger graphs require a future limit/performance decision.
- No definition editing endpoint; changes require a new version.
- No run/task/lease table or execution semantics.
- Workflow deletion is not exposed; the immutability trigger has cascade behavior but no API policy.
- Reference validation checks declared outputs, not runtime output types.
- No performance benchmark beyond algorithm complexity and test-sized graphs.

## Rejected alternatives

- **Arbitrary JavaScript/expression execution:** unsafe and outside the product boundary.
- **Recursive DFS for cycle detection/topological sort:** stack-risk on permitted graph sizes.
- **Unordered DFS topological output:** non-deterministic tests and UI behavior.
- **Mutable published versions:** future runs could change meaning retroactively.
- **Application-only version numbering:** concurrent requests could collide; row lock + unique
  constraint is required.
- **Storing version numbers derived from timestamps:** not stable or collision-free.
- **Adding run/task/lease tables in Stage 4:** premature execution scope.
- **Putting validation in a Nest service:** would prevent framework-independent unit/property tests.
- **Allowing unknown node config keys:** typos and incompatible future fields would be silently
  accepted.

## Independent review findings

A read-only independent review found two P2 and two P3 issues; all were fixed before the final gate:

- deep JSON nesting now returns a safe invalid result instead of a `RangeError`/500;
- the database JSONB size backstop now allows formatting headroom while the engine keeps the
  65,536-byte limit, and check violations map to a safe 400;
- reserved `__proto__` keys in arbitrary JSON are rejected instead of silently stripped;
- unrecognized key names are no longer echoed through validation paths.

Regressions cover deep objects/JSON, reserved keys, unknown-key redaction, and a near-limit valid
definition that persists successfully.

## Verification

Stage 4 was verified with the engine unit/property suite, real PostgreSQL schema/concurrency tests,
API integration tests, and the existing authentication/readiness/shutdown regressions. Exact counts
and commands are recorded in the Stage 4 checkpoint and testing reference.

## Audit 02 decisions

- The engine checks compact UTF-8 limits both before and after default expansion. The API applies
  the database text-size budget to the normalized definition for both validation and version
  creation, since JSONB output expands whitespace and exponent-form numbers.
- Workflow writes take a shared workspace lock, recheck membership and the current credential,
  then acquire the exclusive workflow row lock for version allocation. Independent workflows can
  advance concurrently. Reads are authorized when their guards finish.
- Migration 0006 supersedes trigger-depth immutability. Cascaded deletion depends on the parent's
  absence. Direct updates, deletes, and truncation are rejected under ordinary SQL DML.
- Canonical hashes preserve array order. Object keys sort deterministically, with JavaScript
  enumerating integer-index keys numerically. This local format makes no cross-language
  canonicalization claim. Persisted hash and definition remain unchanged on reads.
- Sorting adjacency lists adds comparison work to the linear graph traversal. Ancestor checks
  operate on BigInt values bounded by the 100-node cap. Runtime output types are outside this ADR.
