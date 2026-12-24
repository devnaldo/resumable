# @resumable/cli

Terminal-first developer CLI built on `@resumable/sdk`. It calls the real Resumable HTTP API and does
not duplicate HTTP logic.

## Runtime and installation

- Node.js **>= 20**.
- ESM, TypeScript declarations exported from `dist/index.d.ts`.
- Private workspace package; not published to npm. Build with `pnpm --filter @resumable/cli build`
  and invoke `packages/cli/dist/bin.js` (or `pnpm exec resumable` from the workspace).

## Credentials

Never pass an API key as a command-line argument. Use one of:

```bash
export RESUMABLE_API_KEY='df_...'
# or a file readable only by your user
export RESUMABLE_API_KEY_FILE="$HOME/.config/resumable/api-key"
chmod 600 "$HOME/.config/resumable/api-key"
```

Flags override environment settings and configuration. The default project-local `.resumable.json`
can select a workspace and use the default API root. For any custom URL, including another localhost
port, set `RESUMABLE_BASE_URL`, pass `--base-url`, or select a trusted file with `--config` /
`RESUMABLE_CONFIG`. Store a file-based credential in a regular file with owner-only Unix permissions.

```bash
export RESUMABLE_BASE_URL=http://127.0.0.1:4000/api/v1
export RESUMABLE_WORKSPACE_ID=<workspace-uuid>
resumable init --base-url http://127.0.0.1:4000/api/v1 --workspace <workspace-uuid>
resumable doctor
```

## Commands

```text
resumable init
resumable doctor
resumable version
resumable workflow validate --file definition.json
resumable workflow publish --file definition.json --name demo
resumable workflow list
resumable run start --workflow <id> [--version N] [--input JSON | --input-file path]
                    [--token-limit N] [--cost-limit-micros N]
                    [--model-call-limit N] [--tool-call-limit N]
                    [--idempotency-key key]
resumable run list
resumable run status <runId>
resumable run watch <runId> [--after cursor] [--no-stop-on-terminal] [--max-reconnects N]
resumable run cancel <runId>
resumable run history <runId>
resumable run budget <runId>
resumable approval list [--status pending|approved|rejected|expired|cancelled]
resumable approval decide <approvalId> --decision approve|reject --reason text
resumable replay create <runId>
resumable replay inspect <replayId>
resumable resolution inspect <runId>
resumable resolution submit <runId> --action terminate|confirm_failure|attest_task_outcome|resume_safe
                              --reason text [--task-id id] [--outcome succeeded|failed]
                              [--outputs JSON | --outputs-file path]
                              [--evidence JSON | --evidence-file path] [--yes]
```

Global options: `--json`, `--base-url`, `--workspace`, `--config`, `--help`.

## Examples

```bash
# Publish the credential-free approval example.
resumable workflow publish --file examples/workflows/branching-approval.json --name approval-demo

# Start with a budget and watch live execution.
resumable run start --workflow <workflowId> --input '{"topic":"durability"}' \
  --token-limit 100000 --idempotency-key demo-1
resumable run watch <runId> --json

# Inspect a finished run.
resumable run history <runId> --json > history.json
resumable run budget <runId>
resumable replay create <runId>
resumable replay inspect <replayId>

# Human decision.
resumable approval list --status pending
resumable approval decide <approvalId> --decision approve --reason "reviewed"

# Sensitive operator action; interactive confirmation or --yes is required.
resumable resolution inspect <runId>
resumable resolution submit <runId> --action terminate --reason "verified no charge"
```

## Exit codes

| Code | Meaning                               |
| ---: | ------------------------------------- |
|    0 | Success                               |
|    1 | Operation failed                      |
|    2 | Usage or configuration error          |
|    3 | Authentication/authorization failure  |
|    4 | Not found                             |
|    5 | Conflict (idempotency/state/approval) |
|    6 | Network, timeout, or stream failure   |
|    7 | Sensitive confirmation required       |
|  130 | Interrupted (Ctrl+C)                  |

`--json` prints one JSON document for ordinary commands and JSON lines for `run watch`. Errors are
printed to stderr as `{"error":{...}}`; credentials are never included. Ctrl+C aborts an active
stream and exits 130. Network failures produce actionable messages; `doctor` reports each check.

## Troubleshooting

- `No API key configured`: set `RESUMABLE_API_KEY` or a chmod 600 `RESUMABLE_API_KEY_FILE`.
- `No workspace configured`: pass `--workspace`, set `RESUMABLE_WORKSPACE_ID`, or run `resumable init`.
- `Remote Resumable connections must use HTTPS`: use a TLS reverse proxy for non-loopback hosts.
- `401/403`: check key scope, workspace binding, and whether the workspace is still accessible.
- `409`: use a stable idempotency key for the same intended request; conflicting decisions are
  rejected by design.
- `stream reconnect attempts were exhausted`: check the API/proxy logs and health endpoint.
