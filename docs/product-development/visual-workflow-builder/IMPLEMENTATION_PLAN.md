# Approved visual workflow builder plan

1. Add a canonical definition editor and interactive React Flow projection.
2. Add forms for all five node types, workflow inputs, eligible references and lossless JSON import/export.
3. Store one shared draft per workflow, use revision compare-and-swap, and publish immutable versions and independent layouts atomically.
4. Run the selected published version and inspect persisted execution with existing streams and history. Verify the complete browser journey with simulated providers.

## Open the builder locally

Use Node 24.23.0 and pnpm 10.34.9. Follow the repository's self-hosted quickstart with a distinct
Compose project and a free loopback port if another Resumable stack is running. Build images with
distinct tags for the new project, apply the migration to its own PostgreSQL database, then start
API, worker, and web. Leave provider credentials unset for the Simulated provider.

Register or sign in, choose a workspace, create a workflow, and select **Open visual editor**.
Declare workflow inputs, add steps, connect prerequisites, and choose mapped values in the
inspector. Save, publish, and choose **Run vN** to test a published version. The run page displays
the version's graph, approval actions and execution evidence.

Example from the repository root with Docker Buildx 0.17 or newer. Port 18082 must be free.
Use a different project name and port if this project already exists.

```sh
export RESUMABLE_PORT=18082
export RESUMABLE_API_IMAGE=resumable-builder-api:local
export RESUMABLE_WORKER_IMAGE=resumable-builder-worker:local
export RESUMABLE_WEB_IMAGE=resumable-builder-web:local
export OPENAI_API_KEY= GEMINI_API_KEY= GITHUB_TOKEN= LLM_CREDENTIAL_WORKSPACE_IDS=
export DATABASE_URL=postgres://resumable:resumable_local_only@postgres:5432/resumable
export POSTGRES_USER=resumable POSTGRES_PASSWORD=resumable_local_only POSTGRES_DB=resumable
dc() { docker compose -p resumable-builder -f compose.selfhosted.yaml "$@"; }
dc build api worker web
dc up -d --wait postgres
dc run --rm --no-deps migrate
dc up -d --wait --no-build api worker web
```

Open `http://127.0.0.1:18082`. The example uses disposable local database credentials and
is intended for loopback use.
