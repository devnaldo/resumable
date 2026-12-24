# Agent Instructions

This file is the operating contract for AI coding agents working on Resumable.

## Autonomous multi-agent workflow

The orchestrator owns the checkpoint and is the only agent allowed to stage or commit changes.

- Delegate independent work concurrently where it is safe: implementation, research, documentation,
  and independent review.
- Assign exclusive file ownership. Never allow two agents to edit the same file concurrently.
- The orchestrator reconciles every subagent result against the actual repository and source code.
- Do not simulate subagent execution or claim parallelism that did not happen. If a subagent is
  unavailable, perform the responsibility sequentially and say so in the checkpoint record.
- Subagents must not commit. Only the orchestrator may create the final checkpoint commit.
- Run installation, builds, tests, Docker commands, and verification through internal shell tools.
- Keep a working chronology in `docs/engineering/DEVELOPMENT_JOURNEY.md` as implementation proceeds;
  reconcile it against final source after verification.

## Decision authority

Make routine engineering decisions autonomously: dependencies with verified compatibility, file
layout, ordinary refactors, test structure, logging details, and routine fixes. Record the decision
and evidence in the engineering book and journey.

Escalate only genuinely critical decisions:

- fundamental architecture changes;
- significant security or data-loss risk;
- changes to execution guarantees;
- major product-scope changes;
- irreversible operations;
- paid infrastructure or external services;
- material compatibility blockers without a safe solution.

An escalation must state only: problem, options, recommendation, trade-offs, and the decision needed.

## Documentation contract

Maintain these living documents:

- `CONTEXT.md` — concise onboarding for agents and tutors.
- `PROJECT_STATUS.md` — current state, limitations, and next checkpoint.
- `docs/engineering/DEVELOPMENT_JOURNEY.md` — central chronological construction record.
- `docs/engineering/API_REFERENCE.md` — implemented and explicitly future API contracts.
- `docs/engineering/REQUEST_LIFECYCLES.md` — startup, request, error, database, and shutdown flows.
- `docs/engineering/DATABASE_REFERENCE.md` — schema, migrations, queries, transactions, and operations.
- `docs/engineering/CODEBASE_MAP.md` — file and symbol map.
- `docs/engineering/TESTING_REFERENCE.md` — test strategy, exact cases, and commands.
- `docs/engineering/RESEARCH_LOG.md` — research questions, findings, and sources.
- `docs/book/RESUMABLE_BOOK.json` — permanent engineering book.
- `docs/stages/` — checkpoint records.

Create additional references only when relevant implementation exists. Distinguish implemented,
verified, planned, deferred, and superseded behavior. Never fabricate chronology, research, or
results. Preserve prior book entries and historical records.

## Before implementation

1. Read `PROJECT_STATUS.md` before making changes.
2. Read the current checkpoint document under `docs/stages/` and the relevant ADRs.
3. Inspect existing files, configuration, and tests before modifying anything.
4. Confirm the assigned checkpoint scope. Do not start work from a later checkpoint.
5. Identify material blockers before changing files. Ask for approval when a decision is
   destructive, irreversible, or outside the approved scope.

## Engineering rules

- Respect the current checkpoint scope. Do not implement future stages "while you are there".
- Preserve existing working functionality.
- Prefer straightforward, maintainable code over clever abstraction.
- Avoid unnecessary abstractions, indirection, and dependencies.
- Explain significant architecture decisions and record them in an ADR when they affect the
  system's structure or guarantees.
- Keep framework-specific concerns out of the core execution engine.
- Add meaningful tests for new behavior. Tests must exercise real behavior, not merely assert that
  mocks were called.
- Never fabricate test results, benchmark numbers, or verification output.
- Never suppress failures, weaken assertions, skip tests, or weaken type settings merely to make a
  check pass.
- If a check cannot run, report it as skipped or unavailable and explain why.
- Never expose secrets, credentials, tokens, or private user data in code, logs, documentation, or
  commits.
- Avoid unrelated refactoring. Keep changes focused on the checkpoint.
- Do not add global dependencies or modify global system configuration without explicit approval.
- Do not stop, remove, or modify unrelated containers, databases, or projects on the host.
- Update the current stage checkpoint documentation with actual results.
- Do not commit or push without explicit approval.
- Stop when the assigned checkpoint is complete.

## Engineering book

`docs/book/RESUMABLE_BOOK.json` is the permanent project engineering book.

After **every completed checkpoint**, update the book before reporting completion:

- Preserve all previous entries. Never rewrite history to make a later decision look inevitable.
- Distinguish `planned`, `implemented`, `verified`, `deferred`, and `superseded` decisions.
- Record problems encountered, the solution chosen, and the trade-offs.
- Record actual commands and verification results. Never invent results.
- Add beginner-friendly explanations for new concepts.
- Add stage-specific interview questions and answers.
- Add documentation links and update the chronological decision log.
- Validate the JSON before finishing.
- Do not generate a PDF.

If an owner-provided book schema exists, preserve it. The current book is explicitly marked
provisional because no original book file was present at Stage 0.

## Verification expectations

- Run all applicable formatting, linting, type-checking, and test commands.
- Distinguish successful checks, skipped checks, and no-op commands.
- Scope formatting and linting commands to the Resumable repository.
- Never report a no-op command as evidence that code works.
- Report the exact commands executed and their outcomes.

## Communication

- Be concise and technically accurate.
- State assumptions and unresolved risks.
- Report blockers instead of silently working around them.
- When a checkpoint is complete, stop and summarize the completed work.
