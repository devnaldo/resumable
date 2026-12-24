# ADR 0016: React Frontend Architecture

- **Status:** Accepted
- **Date:** 2026-12-08
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 12

## Context

Resumable needs a serious developer-facing interface for workspaces, workflows, runs, approvals, API
keys, GitHub risk analysis, budgets, history, and replay. It must preserve cookie/CSRF
authentication, avoid credential storage in the browser, and not invent backend capabilities.

## Decisions

### 1. React 19 + Vite 8 + TypeScript, verified dependency set

`apps/web` uses exact pins:

- `react`/`react-dom` 19.3.1
- `vite` 8.4.1, `@vitejs/plugin-react` 6.3.1
- `tailwindcss`/`@tailwindcss/vite` 4.3.5
- `react-router` 8.5.3
- `@xyflow/react` 13.0.3
- `vitest` 5.1.2, jsdom 31.0.1, Testing Library 16.3.3
- `@playwright/test` 1.65.2

Research confirmed Vite 8/plugin-react 6, Tailwind v4 CSS-first setup, React Router v8's removal of
`react-router-dom`, React Flow 13's `@xyflow/react/style.css`, and jsdom's Node 24.15+ floor. The
frontend tsconfig overrides NodeNext with `module: ESNext`, `moduleResolution: Bundler`, DOM libs,
and `jsx: react-jsx`.

### 2. Same-origin API and in-memory/cookie authentication

The Vite development server proxies `/api` to the API; production expects a reverse proxy. The
frontend never stores session tokens or provider credentials in localStorage. Session cookies are
HTTP-only. CSRF uses the non-HTTP-only double-submit cookie (`resumable_csrf`) and the
`x-csrf-token` header on mutations. `credentials: 'include'` is used for API requests.

### 3. Typed API client and route-level workspace context

`src/api/client.ts` is the single typed HTTP boundary. It maps safe API errors, emits an
`resumable:unauthorized` event on 401, and never invents response fields. Workspace identity lives in
the URL (`/w/:workspaceId/...`), not localStorage; the auth context supplies the membership list and
role. Authorization-aware navigation hides owner-only controls, while the API remains authoritative.

### 4. Code-first pages, not a drag-and-drop editor

Required pages are routed: login/register, workspace selection, overview, workflow library,
workflow detail, read-only DAG, run creation/history/detail, approval inbox, PR risk demo, API keys,
settings/membership, and the failure playground. Workflow authors paste validated declarative JSON;
there is no full drag-and-drop authoring platform.

### 5. Read-only DAG and restrained visual language

React Flow renders the normalized DAG with deterministic level positions computed from dependencies.
Nodes are not draggable/connectable. Status colors are meaningful and text labels repeat the state so
colour is not the only signal. The interface is dark-first with a light theme toggle, charcoal/slate
surfaces, restrained accents, monospace identifiers/metadata, responsive layouts, and keyboard-visible
focus rings. Untrusted model/repository content is rendered as text/JSON, never executable HTML.

### 6. Testing layers

Component tests use Vitest + Testing Library + jsdom with React Flow shims. Browser-level Playwright
tests exercise registration, workspace creation, workflow publication, run execution, approvals,
replay, PR risk, and one-time API-key display against the real local stack. Stage 13 adds SSE
dashboard/browser verification and captures screenshots under `docs/screenshots/`.

## Consequences

### Positive

- One typed, same-origin API boundary preserves cookie/CSRF security.
- Workspace context is shareable and explicit.
- The DAG is readable and read-only, matching the code-first product.
- The frontend uses verified versions and can build/test in the workspace gate.
- Browser tests cover the real backend and worker, not mocked CRUD.

### Negative and limiting

- No visual workflow authoring, graph editing, or schema builder.
- No offline mode or client-side persistence.
- React Flow increases the initial bundle size; route-level splitting is future work.
- Production reverse-proxy/TLS packaging is not part of this checkpoint.
- No mobile-native or command-palette experience.
