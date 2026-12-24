# Stage 12 — React Developer Workspace and Workflow Interface

- **Date:** 2026-12-08
- **Status:** Implemented and verified; committed locally
- **Stage 11 commit:** `55b9d9d feat(approvals): implement durable human decisions and GitHub risk analysis`
- **Next checkpoint:** Stage 13 — live execution dashboard and flight recorder

## Implemented

### Application

- New `apps/web`: React 19.3.1, Vite 8.4.1, TypeScript 6.0.3, Tailwind CSS 4.3.5, React Router
  8.5.3, React Flow 13.0.3.
- Vite `/api` proxy; same-origin production assumption; HTTP-only session cookies; CSRF from the
  double-submit cookie for mutations; no localStorage session/provider credentials.
- Typed API client, auth context, workspace URL context, unauthorized event handling, loading/error/
  empty states, responsive layout, dark-first theme with accessible light toggle.

### Pages

Login/register, workspace selection/creation, overview, workflow library, workflow detail with
validated JSON publication and read-only DAG, run creation with input/budget fields, run history, run
detail (tasks, input/output, approvals, budget, history/replay panels, owner resolution), approval
inbox/decision form, API-key management with one-time secret, settings/membership, GitHub PR risk
demo, and local failure playground.

### Components

`Layout`, `StatusBadge`, `DagView`, `BudgetPanel`, `Timeline`, `ReplayPanel`,
`ApprovalDecisionForm`, `JsonBlock`, `PageHeader`, `Panel`, `EmptyState`, `ErrorBanner`, `Loading`.
No untrusted HTML rendering; JSON/model/repository content is displayed as text.

### Tests

- 5 component tests: status/budget labels, JSON text safety, read-only DAG, auth validation,
  approval reason validation.
- Vite production build succeeds (React Flow bundle warning documented).
- Browser-level Playwright flows are completed in Stage 13 against the real API/worker/web stack.

## Commands

```bash
corepack pnpm --filter @resumable/web test
corepack pnpm --filter @resumable/web typecheck
corepack pnpm --filter @resumable/web build
```

## Guarantees

- Session tokens and provider credentials are never stored in localStorage.
- Mutations use the session-bound CSRF header.
- Workspace selection is URL-scoped and authorization-aware.
- DAG visualization is read-only; workflow definitions are published as validated JSON.
- Empty/loading/error states and bounded tables are implemented.
- No API capability is invented; missing APIs were implemented in the backend first.

## Not claimed

- Drag-and-drop workflow authoring.
- Production reverse proxy/TLS packaging.
- Offline/client-side persistence.
- Full mobile-native UX.
