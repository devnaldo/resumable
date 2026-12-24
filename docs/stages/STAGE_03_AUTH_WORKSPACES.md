# Stage 3 — Authentication and Workspaces

- **Date:** 2026-12-07
- **Status:** Implemented, verified, and internally reviewed
- **Owner:** Kartik Mohan
- **Stage 2 commit:** `0741d73 feat(database): integrate PostgreSQL with resilient connection lifecycle`
- **Next checkpoint:** Stage 4 — workflow definitions and DAG validation

## Objective

Add a secure local-first identity boundary and workspace tenancy model without implementing
workflow execution, workers, AI providers, a frontend, or an external identity provider.

## Scope

### In scope

- PostgreSQL users, workspaces, memberships, sessions, and API keys.
- Argon2id password hashing.
- Opaque server-side browser sessions with HTTP-only cookies.
- Session expiration, revocation, and logout.
- CSRF protection for cookie-authenticated mutations.
- Scoped API keys with hashed storage, one-time secret display, listing, and revocation.
- Authentication, workspace-role, and scope guards.
- Registration, login, logout, current-user, workspace, membership, and API-key endpoints.
- Fixed-window authentication rate limiting.
- Production cookie settings and explicit CORS allowlist.
- Real PostgreSQL and HTTP regression tests.

### Out of scope

- Workflow definitions and validation (Stage 4).
- Execution engine, workers, leases, checkpoints, retries, and replay.
- Email verification, password recovery, MFA, OAuth/OIDC, SSO, or hosted identity.
- Frontend, CLI, SDK, metrics, and distributed rate limiting.
- Workspace deletion or ownership-transfer workflows beyond role changes.

## Database schema

Migration `0002_create_auth_tables` introduces:

| Table                   | Key constraints                                                                                                                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                 | UUID primary key; unique normalized email; email lowercase/length checks; display-name length; timestamps.                                     |
| `workspaces`            | UUID primary key; creator FK; trimmed-name length check; timestamps.                                                                           |
| `workspace_memberships` | Composite PK `(workspace_id, user_id)`; FKs; `owner`/`member` check; user index; timestamps.                                                   |
| `auth_sessions`         | UUID primary key; user FK; unique token hash; CSRF hash; expiry/revocation/last-used timestamps; user and expiry indexes.                      |
| `api_keys`              | UUID primary key; workspace/creator FKs; unique prefix/hash; `text[]` scopes; allowed-scope and non-empty checks; workspace index; timestamps. |

PostgreSQL also enforces the last-owner invariant with a trigger. It locks the workspace row before
counting remaining owners, so two concurrent owner removals cannot both succeed. The service performs
the same check in a transaction; the trigger is the database backstop.

## Authentication behavior

- Registration normalizes email, hashes the password with Argon2id, inserts the user and a session in
  one transaction, and sets cookies. A concurrent duplicate email race produces one 201 and one 409.
- Login compares the password (or a dummy hash for unknown users) and returns a generic 401 for
  invalid credentials.
- Session tokens are 256-bit random base64url strings. Only SHA-256 digests are stored.
- `GET /auth/me` returns the user and only the relevant workspace memberships; an API key sees only
  its own workspace.
- Logout revokes the session and clears both cookies.
- Expired and revoked sessions fail authentication immediately.

## Cookie and CSRF behavior

| Environment      | Session cookie             | CSRF cookie             | Attributes                                                          |
| ---------------- | -------------------------- | ----------------------- | ------------------------------------------------------------------- |
| production       | `__Host-resumable_session` | `__Host-resumable_csrf` | `Secure`, `Path=/`, `SameSite=Lax`; session `HttpOnly`; no `Domain` |
| development/test | `resumable_session`        | `resumable_csrf`        | `Path=/`, `SameSite=Lax`; session `HttpOnly`                        |

Cookie-authenticated `POST`/`PATCH`/`DELETE` requests require `x-csrf-token` equal to the CSRF cookie
and matching the session's stored CSRF hash. Missing or mismatched tokens return 403. API-key
requests do not require CSRF.

## API keys

- Secret format: `df_<prefix>.<256-bit-secret>`.
- Storage: unique public prefix plus SHA-256 digest of the full token.
- Scopes: `workflows:read`, `workflows:write`.
- Workspace binding: a key can only access its own workspace.
- Role: resolved from the creating user's current membership.
- Lifecycle: create (secret shown once), list metadata, revoke; revoked keys fail immediately.
- Management: owner browser session only.

## Workspaces and authorization

- Owners create workspaces, manage members, change roles, and manage API keys.
- Members can read workspace details and members but cannot mutate membership.
- The last owner cannot be removed or demoted. The service returns 409; PostgreSQL also rejects it.
- Membership changes lock the workspace row and run in a transaction.
- Unknown workspace identifiers and cross-workspace access return 403.
- Workflow resources in Stage 4 are also filtered by workspace ID in every database query.

## HTTP endpoints

| Method   | Path                                                 | Authentication                  | Authorization                        |
| -------- | ---------------------------------------------------- | ------------------------------- | ------------------------------------ |
| `POST`   | `/api/v1/auth/register`                              | public; rate-limited            | creates user and session             |
| `POST`   | `/api/v1/auth/login`                                 | public; rate-limited            | creates session                      |
| `POST`   | `/api/v1/auth/logout`                                | session/API key guard           | session revocation + cookie clear    |
| `GET`    | `/api/v1/auth/me`                                    | session/API key guard           | current user and scoped workspaces   |
| `POST`   | `/api/v1/workspaces`                                 | session guard                   | creates workspace + owner membership |
| `GET`    | `/api/v1/workspaces`                                 | session guard                   | own memberships                      |
| `GET`    | `/api/v1/workspaces/:workspaceId`                    | session guard + workspace guard | any member                           |
| `GET`    | `/api/v1/workspaces/:workspaceId/members`            | session guard + workspace guard | any member                           |
| `POST`   | `/api/v1/workspaces/:workspaceId/members`            | session + owner                 | add member                           |
| `PATCH`  | `/api/v1/workspaces/:workspaceId/members/:userId`    | session + owner                 | change role                          |
| `DELETE` | `/api/v1/workspaces/:workspaceId/members/:userId`    | session + owner                 | remove member                        |
| `POST`   | `/api/v1/workspaces/:workspaceId/api-keys`           | session + owner                 | create key; secret once              |
| `GET`    | `/api/v1/workspaces/:workspaceId/api-keys`           | session + owner                 | list metadata only                   |
| `DELETE` | `/api/v1/workspaces/:workspaceId/api-keys/:apiKeyId` | session + owner                 | revoke key                           |

All endpoints use the existing safe JSON error envelope and request correlation. Authentication
credentials are never logged or returned in errors.

## Verification

| Check                                | Result                                                           |
| ------------------------------------ | ---------------------------------------------------------------- |
| Database package tests               | 4 files, 24 tests passed                                         |
| API/HTTP tests at Stage 3 checkpoint | 11 files, 52 tests passed                                        |
| Total Stage 3 checkpoint             | 15 files, 76 tests passed                                        |
| Formatting, lint, build, typecheck   | Passed before commit                                             |
| Real PostgreSQL                      | Testcontainers, migrations 0001–0002                             |
| Duplicate-registration race          | One 201, one 409                                                 |
| Session expiry/revocation            | 401 after expiry/logout                                          |
| CSRF                                 | 403 without header; mutation succeeds with matching token        |
| Rate limiting                        | 429 after configured failures                                    |
| API-key lifecycle                    | Secret once; list metadata; revoked key 401                      |
| Cross-workspace access               | 403 with known identifiers                                       |
| Concurrent ownership changes         | One succeeds, one 409; one owner remains                         |
| Credential leakage                   | Sentinel password/session/API-key values absent from logs/bodies |

## Independent review

A read-only independent review ran the API/database suites and inspected security, concurrency,
guards, constraints, and credential handling. It found one high gate failure (database typecheck),
one medium rate-limit bypass, and three low/latent issues. All were resolved before commit:

- workflow insert type now models the database default correctly;
- per-IP login bucket added in addition to the per-account bucket, with map bounds and a
  rotating-email regression test;
- cascade-safe triggers preserve direct immutability/last-owner enforcement while allowing parent
  deletion;
- `WorkspaceGuard` denies a missing workspace identifier;
- duplicate-registration messaging was made generic; the 409 status remains a residual enumeration
  signal until email verification is designed.

Negative tests now cover cross-session CSRF, rotating-email spraying, member API-key management, and
API-key invalidation after membership removal. Policy: workspace members may author workflow
definitions in Stage 4; owner-only operations are membership and API-key management.

## Problems and resolutions

1. **Stage 2 tests assumed one migration.** Updated status/down/concurrency assertions for migrations
   0002 and later 0003.
2. **Environment capture in security tests.** Cookie/CORS behavior is tested at the cookie-service
   and explicit application-option boundaries rather than relying on import-time environment state.
3. **Registration rate-limit bucket reset.** Successful registration no longer resets the IP bucket,
   preventing an account-creation flood; login success still resets its own bucket.
4. **API key `/me` workspace leakage.** API-key current-user responses are filtered to the key's
   workspace.
5. **Last-owner concurrency.** Service row locks and a PostgreSQL trigger prevent ownerless
   workspaces under concurrent demotions.

## Known limitations

- No email verification, password recovery, MFA, OAuth/OIDC, SSO, or hosted identity.
- Rate limiting is process-local and keyed by the immediate client IP; a reverse proxy deployment
  must define trusted proxy behavior later.
- Expired/revoked session rows are retained until a cleanup policy is added.
- No workspace deletion or explicit ownership-transfer endpoint; no deletion endpoint exists, partly
  because the last-owner trigger intentionally blocks cascading owner deletion.
- Production requires TLS termination for Secure cookies.
- No session-management UI or API-key expiration.
- Workflow execution and runs remain out of scope.

## Audit 02 follow-up

Migration 0005 supersedes the original last-owner trigger. It checks the final transaction state
after workspace creation or membership loss, covers membership identity changes and user
cascades, and revokes issuer keys permanently when membership ends. Workspace cascades remain
supported. Existing orphaned workspaces require operator repair before migration. Revocations are
retained on rollback.

Authentication now qualifies last-use updates on credential state. Workspace writes recheck the
session within their transaction. Bearer credentials take precedence over cookies and bearer
logout leaves browser cookies intact. Argon2 admission is capped at four jobs per process, and the
fixed-window limiter preserves active counters at its 20,000-bucket capacity. The immediate peer IP,
process-local state, and duplicate-registration HTTP 409 remain deployment limitations. See the
[Audit 02 record](../engineering/DEVELOPMENT_JOURNEY.md#audit-02--independent-authentication-and-workflow-review).
