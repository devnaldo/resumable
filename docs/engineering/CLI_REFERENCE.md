# CLI Reference

- **Package:** `packages/cli` (`@resumable/cli`, private workspace package)
- **Binary:** `resumable` → `dist/bin.js`
- **Runtime:** Node.js >= 20
- **Implementation:** thin command layer over `@resumable/sdk`

## Configuration

```bash
export RESUMABLE_BASE_URL=http://127.0.0.1:4000/api/v1
export RESUMABLE_WORKSPACE_ID=<workspace-uuid>
export RESUMABLE_API_KEY_FILE="$HOME/.config/resumable/api-key"
chmod 600 "$HOME/.config/resumable/api-key"
resumable doctor
```

Flags override environment settings and configuration. The default project-local `.resumable.json`
can select a workspace and use the default API root. Set `RESUMABLE_BASE_URL`, pass `--base-url`, or
select a trusted file with `--config` / `RESUMABLE_CONFIG` for a custom API root, including a custom
loopback port. `RESUMABLE_API_KEY` and `RESUMABLE_API_KEY_FILE` are mutually exclusive. Use a regular
credential file with owner-only permissions on Unix. The CLI accepts up to 4 KiB from the key file.

`resumable init` writes a non-secret config file and prints credential instructions. It does not
store a key.

## Command reference

| Command                                   | Purpose                                                            |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `help`, `--help`                          | Usage and examples                                                 |
| `version`                                 | CLI version                                                        |
| `init`                                    | Write non-secret local config                                      |
| `doctor`                                  | API health, auth, workspace checks                                 |
| `workflow validate --file`                | Server-side definition validation; invalid → exit 1                |
| `workflow publish --file --name`          | Create workflow (or `--workflow-id`) and publish immutable version |
| `workflow list`                           | List workspace workflows                                           |
| `run start --workflow`                    | Start with input/budget/idempotency key                            |
| `run list`, `run status`                  | Run listing/detail plus task summary                               |
| `run watch`                               | SSE live output; stops on terminal unless `--no-stop-on-terminal`  |
| `run cancel`                              | Request cancellation                                               |
| `run history`, `run budget`               | Flight recorder and budget                                         |
| `approval list`, `approval decide`        | Human inbox and decision                                           |
| `replay create`, `replay inspect`         | Recorded-output reconstruction                                     |
| `resolution inspect`, `resolution submit` | Owner-only audited resolution                                      |

## Output and exit codes

`--json` emits one JSON document for normal commands and JSON lines for `run watch`. Errors go to
stderr as `{"error":{kind,message,status?,code?,requestId?}}`. The CLI redacts API keys.

| Code | Meaning                         |
| ---: | ------------------------------- |
|    0 | Success                         |
|    1 | Operation failed                |
|    2 | Usage/configuration             |
|    3 | Authentication/authorization    |
|    4 | Not found                       |
|    5 | Conflict                        |
|    6 | Network/timeout/stream          |
|    7 | Sensitive confirmation required |
|  130 | Interrupted                     |

Operator resolution requires an interactive confirmation or `--yes`. In non-interactive use without
`--yes`, it exits 7 before making a request.

## Examples

```bash
resumable workflow publish --file examples/workflows/branching-approval.json --name demo
resumable run start --workflow <id> --input '{"topic":"durability"}' --token-limit 100000
resumable run watch <runId> --json
resumable run history <runId> --json > history.json
resumable approval list --status pending
resumable approval decide <approvalId> --decision approve --reason "reviewed"
resumable replay create <runId>
resumable replay inspect <replayId>
resumable resolution inspect <runId>
resumable resolution submit <runId> --action terminate --reason "verified no charge"
```

## Tests

`packages/cli/test/cli.test.ts` covers help/version, JSON output, init, project-local URL
rejection, chmod checks, unknown flags, doctor, publish/start through the SDK, exit-code mapping,
credential redaction, sensitive confirmation, SSE watch, and stream-failure exit 6. The API integration suite runs `run status` and
`workflow list` against the real API.
