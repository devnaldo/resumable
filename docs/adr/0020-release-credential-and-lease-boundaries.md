# ADR 0020 — Release credential and lease boundaries

- **Status:** Accepted for Stage 15.
- **Context:** The local-first deployment uses one worker pool and database. Workflow authors control
  workflow data, and an operator controls worker configuration. PostgreSQL can acknowledge a
  committed transaction after the worker's execution lease has elapsed.

## Decisions

1. Configured live provider credentials require an explicit workspace UUID grant. Use the durable
   claim's workspace identity. The GitHub token additionally requires a matching repository grant.
   Mock providers and public unauthenticated GitHub reads remain available. Enforce the policy in
   the worker because the API never holds these credentials. Existing self-hosters enabling live
   credentials must supply the corresponding grants to every worker that processes those workflows.
2. Begin the worker's conservative local lease timer before the admission request. Repeat a fenced
   renewal if admission and reservation take at least half the dispatch window. Check the live
   attempt at standalone model completion as well as agent model completion. An already dispatched
   external call can remain ambiguous even when the local attempt loses its lease.
3. Honor the owner role inside the operator-resolution transaction. Preserve established lease,
   cancellation, and unknown-outcome transitions. API and stream reads retain their existing trust
   boundary around workspace execution data.

## Consequences

Per-workspace credentials are an operator deployment policy. A shared credential still shares
its upstream quota among explicitly granted workspaces. The fallback renewal adds a database round
trip when admission returns slowly. These decisions preserve the PostgreSQL-backed worker topology
and avoid a second authorization or lease authority.

[Final audit](../engineering/FINAL_SECURITY_AUDIT.md) · [Threat model](../engineering/THREAT_MODEL.md) · [Audit 03 evidence](../stages/AUDIT_03_DISTRIBUTED_EXECUTION.md)
