# Deployment Reference

## Distribution

Resumable V1 is distributed as source + Docker Compose. The packaged stack contains:

| Service    | Image              | Purpose                            | Host exposure                       |
| ---------- | ------------------ | ---------------------------------- | ----------------------------------- |
| `web`      | unprivileged nginx | SPA + same-origin `/api` proxy     | `127.0.0.1:${RESUMABLE_PORT:-8080}` |
| `api`      | Node non-root      | NestJS/Fastify HTTP API            | internal `:4000`                    |
| `worker`   | Node non-root      | PostgreSQL-backed execution worker | none                                |
| `postgres` | PostgreSQL 18.7    | durable state                      | internal `:5432` only               |
| `migrate`  | API image          | explicit migration command         | none (profile `tools`)              |

The web image proxies `/api/` to a fixed internal API service. It buffers neither SSE nor JSON
responses and limits API request bodies to 128 KiB. The proxy replaces client forwarding headers
and records method, status and timings in its access log. The PostgreSQL port stays inside the
Compose network.

## Fresh install

```bash
git clone <repository>
cd resumable
cp .env.selfhosted.example .env.selfhosted
chmod 600 .env.selfhosted
# Edit POSTGRES_PASSWORD and, if needed, RESUMABLE_PORT/COOKIE_SECURE.
# If the password contains /, ?, or #, also set DATABASE_URL with a URL-encoded password.
./scripts/selfhosted-build.sh
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml run --rm migrate
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml up -d
curl -fsS http://127.0.0.1:8080/api/v1/health/ready
```

Open `http://127.0.0.1:8080`, register, create a workspace, create an API key, and use the SDK/CLI
or web workflow pages. `docker compose build` is equivalent to the build script on hosts with
buildx >= 0.17.

The automated verification (`corepack pnpm test:selfhosted`) performs these steps plus a
credential-free quickstart, packaged Playwright (when `RUN_PLAYWRIGHT=1`), restart persistence, and
cleanup of its isolated Compose project/volume. Measured Stage 14 run: **266.1 seconds overall**
(91.8 s API image, 70.7 s worker image, 43.0 s web image, 9.3 s migration, 7.7 s start,
13.7 s packaged Playwright, 15.1 s restart), with base images already present. This is an observed local measurement, not a guarantee.

## Migrations

Migrations are explicit and ordered. API/worker startup never migrates.

```bash
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml run --rm migrate
```

Repeat runs are no-ops. Do not edit an applied migration; add a new migration and rebuild the API
image. A failed migration leaves the transaction rolled back; inspect logs and restore a verified
backup before retrying if the schema was partially changed outside a transaction. Destructive down
migrations are not automatic.

## Persistence and restart

The named `postgres_data` volume persists database state. `docker compose down` stops/removes
containers but keeps the volume; `down -v` deletes data and is never the default.

```bash
# Stop services, keep data
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml down

# Start again; runs/replays/keys remain
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml up -d
```

Repeated startup does not reinitialize the database.

## Backup and restore

```bash
# Backup (writes a plaintext dump; protect it)
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc > resumable.dump

# Restore into an empty/verified database after stopping API/worker
docker compose ... stop api worker
docker compose ... exec -T postgres \
  pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists < resumable.dump
docker compose ... start api worker
```

Test restores in a separate environment. The dump contains workflow inputs, approvals, and
flight-recorder evidence; treat it as sensitive.

## Updates

```bash
git pull
./scripts/selfhosted-build.sh
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml run --rm migrate
docker compose --env-file .env.selfhosted -f compose.selfhosted.yaml up -d
```

No `down -v` is required. Read the release notes for migration/behavior changes first. If the
PostgreSQL password contains URL delimiters, set `DATABASE_URL` explicitly with the encoded value;
the Compose default builds it from `POSTGRES_PASSWORD` for simple passwords.

## Operations

```bash
docker compose ... ps
docker compose ... logs -f api
docker compose ... logs -f worker
docker compose ... logs -f web
docker compose ... restart worker
docker compose ... stop
docker compose ... up -d
```

Worker restart is safe: leases expire and unfinished attempts are recovered. Provider/GitHub
credentials are only in the worker environment. API/web containers must not receive them.

## TLS and remote access

The packaged default is loopback HTTP. For remote access:

1. Terminate TLS at a trusted reverse proxy/load balancer.
2. Keep the Compose web port bound to loopback and proxy to it, or restrict the host firewall.
3. Set `COOKIE_SECURE=true` and `TRUST_PROXY=true`.
4. Do not set `CORS_ORIGINS=*`; same-origin proxy is preferred.
5. Never expose PostgreSQL, the API, or the worker directly.

The packaged proxy derives the API rate-limit address from its direct peer. When a separate TLS
proxy sits in front of nginx, users can share the same API rate-limit bucket.

No public production deployment is claimed secure without TLS, host hardening, backup policy, and
secret management.

## Resources

Compose defaults: PostgreSQL 1 CPU/1 GiB, API 1 CPU/512 MiB, worker 1 CPU/768 MiB, web 0.5 CPU/
128 MiB, migrate 0.5 CPU/256 MiB. The local benchmark uses a separate process and database configuration;
its measurements describe that host and workload. Docker images use multi-stage builds and run their
application services as non-root users. [Benchmark reference](BENCHMARK_REFERENCE.md)

## Troubleshooting

- **`compose build requires buildx 0.17`**: use `scripts/selfhosted-build.sh`, then `up -d --no-build`.
- **API unhealthy**: check `logs api`, `DATABASE_URL`, and whether migrations were applied.
- **Worker errors after schema change**: rerun the explicit migration service.
- **Login cookie not retained over HTTP**: set `COOKIE_SECURE=false` for loopback HTTP only.
- **SSE disconnects**: ensure the reverse proxy has buffering off and long read timeouts; the
  packaged nginx config already does.
- **Port conflict**: change `RESUMABLE_PORT`; do not expose internal service ports.
- **Data loss risk**: never run `down -v`, `pg_restore --clean`, or migration down commands without a
  verified backup and explicit approval.
