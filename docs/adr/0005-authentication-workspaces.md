# ADR 0005: Authentication, Sessions, API Keys, and Workspaces

- **Status:** Accepted
- **Date:** 2026-12-07
- **Decision owners:** Kartik Mohan
- **Checkpoint:** Stage 3

## Context

Stage 2 established PostgreSQL, Kysely, explicit migrations, and bounded readiness. Stage 3 must add
the identity and tenancy boundary without implementing execution, workers, AI providers, or a
frontend.

The implementation must be secure by default, local-first, testable against real PostgreSQL, and
compatible with the Audit 01 error/logging guarantees. Browser sessions and programmatic API keys
serve different clients and need different transport and CSRF rules.

## Decisions

### 1. Server-side opaque sessions, not JWTs

Browser authentication uses 256-bit random opaque tokens. Only a SHA-256 digest is stored in
`auth_sessions`; the raw token exists only in the HTTP-only cookie. Sessions have an absolute
expiration, `last_used_at`, and `revoked_at`.

Server-side sessions were chosen over JWTs because revocation, logout, expiration, and membership
changes are immediate and do not require a key-rotation or blocklist design. The cost is one session
lookup per authenticated request, which is acceptable for the local-first V1.

### 2. Argon2id with explicit OWASP baseline parameters

Passwords are hashed with Argon2id using 19 MiB memory, 2 iterations, parallelism 1, and a 32-byte
output. These are the OWASP Password Storage Cheat Sheet baseline parameters. Unknown-user login
attempts verify a throwaway Argon2id hash to reduce timing differences. Password hashes are never
returned, logged, or included in error messages.

### 3. Secure cookies and CSRF bound to the session

Production uses `__Host-resumable_session` and `__Host-resumable_csrf` with `Secure`, `Path=/`,
`SameSite=Lax`, and no `Domain`. The session cookie is `HttpOnly`; the CSRF cookie is readable by
browser JavaScript. Non-production uses unprefixed names and non-secure cookies so local HTTP works.

Every cookie-authenticated mutation requires an `x-csrf-token` header that matches the CSRF cookie
and the session's stored CSRF hash. This is a double-submit token bound to the server-side session,
not a cookie-only check. API-key authentication does not use CSRF because it is not cookie-based.

### 4. Scoped, hashed API keys

API keys use a public lookup prefix and a 256-bit random secret (`df_<prefix>.<secret>`). Only a
SHA-256 digest of the full token is stored. Keys are workspace-scoped, carry explicit scopes
(`workflows:read`, `workflows:write`), expose the secret exactly once at creation, and support
listing and revocation.

API-key authentication resolves the creating user's current workspace membership. Removing or
demoting that user therefore changes or invalidates the key's effective role. API-key management
requires an owner browser session, preventing a workflow-scoped key from minting new keys.

### 5. Workspace roles and database-backed invariants

Workspaces have `owner` and `member` roles. Membership is unique per `(workspace_id, user_id)`.
Important invariants are enforced in PostgreSQL:

- unique normalized user emails;
- foreign keys and role checks;
- unique workspace membership;
- unique API-key prefix/hash and an allowed-scope check;
- a trigger that rejects removing or demoting the last owner.

Membership mutations lock the workspace row inside a transaction. The trigger is a database-level
backstop; the service also checks the invariant and returns a safe 409. Concurrent ownership changes
therefore serialize rather than leaving a workspace ownerless.

### 6. Guard-based authentication and workspace isolation

`AuthGuard` accepts either an API-key bearer token or a session cookie, rejects malformed or missing
credentials, and enforces CSRF for session mutations. `WorkspaceGuard` verifies membership (or an
API key's workspace binding) and attaches the role. Role and scope decorators are checked by the
workspace and scope guards.

Every workspace workflow query also filters by `workspace_id`; authorization is not based only on a
known resource identifier. Cross-workspace access returns 403.

### 7. Local fixed-window authentication rate limiting

Login attempts consume a per-IP bucket and a per-account (IP + hashed email) bucket. Successful
logins reset only the account bucket, so password spraying across many accounts is still bounded.
Registration uses a separate IP bucket that is not reset on success, limiting account-creation
floods. The limiter is process-local and documented as unsuitable for a multi-instance deployment
without a shared store.

### 8. Explicit CORS allowlist, disabled by default

CORS is disabled unless `CORS_ORIGINS` is configured. Origins must be exact `http`/`https` origins,
never `*` or paths. When enabled, credentials are allowed only for the explicit allowlist. This keeps
the default local-first API closed to cross-origin browser access until a client exists.

### 9. Deferred identity capabilities

Email verification, password recovery, OAuth/OIDC, enterprise SSO, MFA, session-management UI,
API-key expiration, and distributed rate limiting are deferred. No external identity provider is
introduced in V1.

## Consequences

### Positive

- Immediate session revocation and logout without JWT revocation infrastructure.
- Password hashes and API-key hashes are never exposed.
- CSRF protection is bound to the same server-side session used for authorization.
- Last-owner and workspace-isolation invariants are tested under real PostgreSQL concurrency.
- API keys are scoped, hashed, workspace-bound, and owner-managed.
- Production cookies and CORS are safe by default.
- Existing readiness, shutdown, safe-error, and safe-logging regressions remain intact.

### Negative and limiting

- Every authenticated request performs a database session/key lookup.
- Sessions and keys are bearer credentials; TLS termination is required in production.
- The rate limiter is process-local.
- Password recovery, email verification, MFA, and SSO are not implemented.
- A database trigger makes direct workspace deletion with cascading memberships unsuitable until a
  deliberate deletion policy exists; no workspace deletion endpoint is exposed.
- API-key management is owner/session-only; keys cannot manage workspace membership.

## Rejected alternatives

- **JWTs for browser sessions:** revocation and logout would require a blocklist or short-lived
  tokens plus refresh infrastructure.
- **Storing raw session or API-key tokens:** a database read would become an immediate credential
  compromise.
- **Cookie-only CSRF checks or `SameSite` alone:** insufficient for a security boundary; the token
  is bound to the server-side session.
- **Password hashing with fast general-purpose hashes:** unsuitable for passwords.
- **Unsalted API-key hashes with no lookup prefix:** unnecessary and operationally slower.
- **Application-only last-owner checks:** concurrent changes could leave zero owners; the database
  trigger and row lock close that race.
- **Wildcard CORS with credentials:** invalid and unsafe.
- **OAuth/SSO/email recovery in V1:** scope expansion without a product requirement.

## Independent review findings

A read-only independent review found one high gate failure, one medium rate-limit gap, and three
low/latent issues. All material findings were resolved:

- **High:** the database typecheck failed because the workflow table insert type required a
  description despite the database default. The insert type is now optional.
- **Medium:** login throttling was per IP+email, so rotating emails bypassed it. A per-IP login
  bucket was added and the in-memory map is bounded under abuse. Tests cover rotating-email
  spraying.
- **Low (latent):** last-owner and version-immutability triggers blocked cascaded parent deletes.
  Triggers now skip only cascaded deletes; direct child mutation remains blocked, with a cascade
  regression test.
- **Low:** `WorkspaceGuard` now denies a missing `:workspaceId` instead of allowing it.
- **Low:** the duplicate-registration response no longer states that the email exists. A 409 remains
  an enumeration signal until an email-verification/always-accept flow is justified; this is
  documented as a residual limitation.

Additional negative coverage was added for cross-session CSRF, rotating-email login limits,
member API-key management, and API-key invalidation after creator membership removal.

## Verification

Stage 3 was verified with real PostgreSQL/Testcontainers suites: 24 database tests and 52 API/HTTP
tests at the Stage 3 checkpoint. The cases include duplicate-registration races, password checks,
expiration/revocation, CSRF, rate limiting, API-key lifecycle/scopes, cross-workspace denial,
concurrent ownership changes, and credential-leak sentinels. See the Stage 3 checkpoint and testing
reference for exact cases and commands.

## Audit 02 decisions

Migration 0005 supersedes the original nested-trigger heuristic. Deferred checks support atomic
ownership transfer and reject orphaned workspaces at transaction boundaries. A parent row write
serializes owner-loss checks even for a fixed snapshot. Only deletion of the workspace parent
excuses the final-owner invariant. Membership removal or identity change revokes the former
issuer's workspace keys permanently. Workspace writes take the parent lock and recheck the current
owner and session.

Local auth throttling retains live buckets and refuses new buckets at capacity. A separate
four-operation admission limit bounds native Argon2 jobs. The dummy hash is prepared at startup.
Credentialed CORS remains an explicit allowlist. A supplied bearer header takes precedence and
never falls back to a cookie. Bearer logout is a 204 no-op for browser state.
