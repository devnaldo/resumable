import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import {
  ResumableAbortError,
  ResumableApiError,
  ResumableConfigurationError,
  ResumableNetworkError,
  ResumableStreamAuthorizationError,
  ResumableStreamError,
  ResumableTimeoutError,
  createClient,
  type ApprovalStatus,
  type ResumableClient,
  type OperatorResolutionInput,
  type ResolutionAction,
  type RunStatus,
  type WorkflowDefinition,
} from '@resumable/sdk';
import {
  CliUsageError,
  flagString,
  intFlag,
  parseArgs,
  rejectUnknownFlags,
  requireFlag,
  type ParsedArgs,
} from './args.js';
import {
  CliConfigurationError,
  DEFAULT_BASE_URL,
  configLocation,
  loadConfig,
  resolveInputPath,
  writeConfigFile,
  type CliEnvironment,
} from './config.js';
import { formatBudget, formatRun, json, table } from './output.js';

class CliConfirmationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CliConfirmationError';
  }
}

export const CLI_VERSION = '0.0.0';

export interface CliContext {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  isTTY?: boolean;
  signal?: AbortSignal;
  confirm?: (message: string) => Promise<boolean>;
  fetch?: typeof fetch;
}

const GLOBAL_FLAGS = ['json', 'help', 'base-url', 'workspace', 'config'] as const;
const COMMAND_FLAGS: Record<string, readonly string[]> = {
  help: [],
  version: [],
  init: ['force'],
  doctor: [],
  'workflow validate': ['file'],
  'workflow publish': ['file', 'name', 'description', 'workflow-id'],
  'workflow list': [],
  'run start': [
    'workflow',
    'version',
    'input',
    'input-file',
    'token-limit',
    'cost-limit-micros',
    'model-call-limit',
    'tool-call-limit',
    'idempotency-key',
  ],
  'run list': ['limit', 'offset'],
  'run status': [],
  'run watch': ['after', 'no-stop-on-terminal', 'max-reconnects'],
  'run cancel': [],
  'run history': ['limit'],
  'run budget': [],
  'approval list': ['status', 'limit', 'offset'],
  'approval decide': ['decision', 'reason', 'idempotency-key'],
  'replay create': [],
  'replay inspect': [],
  'resolution inspect': [],
  'resolution submit': [
    'action',
    'reason',
    'task-id',
    'outcome',
    'outputs',
    'outputs-file',
    'evidence',
    'evidence-file',
    'idempotency-key',
    'yes',
  ],
};

const HELP = `Resumable CLI ${CLI_VERSION}

Usage:
  resumable <command> [options]

Configuration:
  RESUMABLE_BASE_URL       API root (default http://127.0.0.1:4000/api/v1)
  RESUMABLE_API_KEY        API key (preferred; never place it in shell history)
  RESUMABLE_API_KEY_FILE   Path to a chmod 600 API-key file
  RESUMABLE_WORKSPACE_ID   Default workspace UUID
  RESUMABLE_CONFIG         Config path (default .resumable.json)
  --json                 Machine-readable JSON output
  --base-url URL         Override API root
  --workspace UUID       Override workspace
  --config PATH          Override config path
  --help                 Show this help

Commands:
  init [--base-url URL] [--workspace UUID] [--force]
  doctor
  version
  workflow validate --file <definition.json>
  workflow publish --file <definition.json> --name <name> [--description text] [--workflow-id id]
  workflow list
  run start --workflow <id> [--version N] [--input JSON | --input-file path]
            [--token-limit N] [--cost-limit-micros N] [--model-call-limit N]
            [--tool-call-limit N] [--idempotency-key key]
  run list [--limit N] [--offset N]
  run status <runId>
  run watch <runId> [--after cursor] [--no-stop-on-terminal] [--max-reconnects N]
  run cancel <runId>
  run history <runId> [--limit N]
  run budget <runId>
  approval list [--status pending|approved|rejected|expired|cancelled] [--limit N] [--offset N]
  approval decide <approvalId> --decision approve|reject --reason text [--idempotency-key key]
  replay create <runId>
  replay inspect <replayId>
  resolution inspect <runId>
  resolution submit <runId> --action terminate|confirm_failure|attest_task_outcome|resume_safe
                      --reason text [--task-id id] [--outcome succeeded|failed]
                      [--outputs JSON | --outputs-file path] [--evidence JSON | --evidence-file path]
                      [--idempotency-key key] [--yes]

Examples:
  export RESUMABLE_API_KEY_FILE="$HOME/.config/resumable/api-key"
  resumable workflow publish --file examples/workflows/branching-approval.json --name demo
  resumable run start --workflow <workflowId> --input '{"topic":"durability"}'
  resumable run watch <runId>
  resumable run history <runId> --json > history.json
  resumable resolution submit <runId> --action terminate --reason "verified no charge"
  resumable approval decide <approvalId> --decision approve --reason "reviewed"

Exit codes:
  0 success, 1 failed, 2 usage/configuration, 3 authentication/authorization,
  4 not found, 5 conflict, 6 network/timeout, 7 confirmation required,
  130 interrupted.

Credentials are never accepted as command-line flags. Never commit API keys.
`;

function writeStdout(context: CliContext, text: string): void {
  (context.stdout ?? ((value: string) => process.stdout.write(value)))(redactOutput(text));
}

function writeStderr(context: CliContext, text: string): void {
  (context.stderr ?? ((value: string) => process.stderr.write(value)))(redactOutput(text));
}

function redactOutput(text: string): string {
  // Only the public key prefix is safe to display. Escape terminal controls
  // without changing JSON's syntax or normal tab/newline formatting.
  // eslint-disable-next-line no-control-regex
  const terminalControls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;
  return text
    .replace(/\bdf_[A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g, '[redacted]')
    .replace(
      terminalControls,
      (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'),
    );
}

function clientFor(
  config: { baseUrl: string; apiKey?: string; workspaceId?: string },
  context: CliContext,
): ResumableClient {
  return createClient({
    baseUrl: config.baseUrl,
    ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
    ...(config.workspaceId !== undefined ? { workspaceId: config.workspaceId } : {}),
    ...(context.fetch !== undefined ? { fetch: context.fetch } : {}),
  });
}

async function readJsonFile(path: string, cwd: string): Promise<unknown> {
  const resolved = resolveInputPath(cwd, path);
  let text: string;
  try {
    text = await readFile(resolved, 'utf8');
  } catch {
    throw new CliUsageError(`Could not read JSON file ${resolved}.`);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new CliUsageError(`File ${resolved} is not valid JSON.`);
  }
}

function parseJsonFlag(value: string, name: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new CliUsageError(`Option --${name} is not valid JSON.`);
  }
}

function asObject(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CliUsageError(`${name} must be a JSON object.`);
  }
  return value as Record<string, unknown>;
}

function asDefinition(value: unknown): WorkflowDefinition {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new CliUsageError('Workflow definition must be a JSON object.');
  }
  return value as WorkflowDefinition;
}

async function jsonFromFlags(
  args: ParsedArgs,
  inlineName: string,
  fileFlag: string,
  cwd: string,
): Promise<unknown> {
  const inline = flagString(args, inlineName);
  const file = flagString(args, fileFlag);
  if (inline !== undefined && file !== undefined) {
    throw new CliUsageError(`Use only one of --${inlineName} or --${fileFlag}.`);
  }
  if (inline !== undefined) return parseJsonFlag(inline, inlineName);
  if (file !== undefined) return readJsonFile(file, cwd);
  return undefined;
}

async function defaultConfirm(message: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await lines.question(`${message} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    lines.close();
  }
}

function exitCodeFor(error: unknown): number {
  if (error instanceof CliConfirmationError) return 7;
  if (error instanceof CliUsageError || error instanceof CliConfigurationError) return 2;
  if (error instanceof ResumableAbortError) return 130;
  if (error instanceof ResumableConfigurationError) return 2;
  if (error instanceof ResumableTimeoutError || error instanceof ResumableNetworkError) return 6;
  if (error instanceof ResumableStreamError) return 6;
  if (error instanceof ResumableStreamAuthorizationError) return 3;
  if (error instanceof ResumableApiError) {
    if (error.status === 401 || error.status === 403) return 3;
    if (error.status === 404) return 4;
    if (error.status === 409) return 5;
    if (error.status === 429) return 6;
    return 1;
  }
  return 1;
}

function errorDetails(error: unknown): {
  kind: string;
  message: string;
  status?: number;
  code?: string;
  requestId?: string;
  lastEventId?: string;
} {
  if (error instanceof CliConfirmationError)
    return { kind: 'confirmation', message: error.message };
  if (error instanceof CliUsageError) return { kind: 'usage', message: error.message };
  if (error instanceof CliConfigurationError)
    return { kind: 'configuration', message: error.message };
  if (error instanceof ResumableConfigurationError)
    return { kind: 'configuration', message: error.message };
  if (error instanceof ResumableAbortError) return { kind: 'interrupted', message: error.message };
  if (error instanceof ResumableTimeoutError) return { kind: 'timeout', message: error.message };
  if (error instanceof ResumableNetworkError) return { kind: 'network', message: error.message };
  if (error instanceof ResumableStreamError) {
    return {
      kind: 'stream',
      message: error.message,
      code: error.code,
      lastEventId: error.lastEventId,
    };
  }
  if (error instanceof ResumableStreamAuthorizationError) {
    return {
      kind: 'authorization',
      message: error.message,
      ...(error.requestId !== undefined ? { requestId: error.requestId } : {}),
    };
  }
  if (error instanceof ResumableApiError) {
    return {
      kind: 'api',
      message: error.message,
      status: error.status,
      ...(error.code !== undefined ? { code: error.code } : {}),
      ...(error.requestId !== undefined ? { requestId: error.requestId } : {}),
    };
  }
  if (error instanceof Error) return { kind: 'error', message: error.message };
  return { kind: 'error', message: 'Unknown error.' };
}

function reportError(error: unknown, context: CliContext, jsonOutput: boolean): number {
  const details = errorDetails(error);
  if (jsonOutput) writeStderr(context, `${JSON.stringify({ error: details })}\n`);
  else {
    writeStderr(
      context,
      `error: ${details.message}${details.requestId ? ` (request ${details.requestId})` : ''}\n`,
    );
  }
  return exitCodeFor(error);
}

function commandKey(args: ParsedArgs): string {
  if (args.command === undefined) return 'help';
  return args.subcommand === undefined ? args.command : `${args.command} ${args.subcommand}`;
}

function validateFlags(args: ParsedArgs): void {
  const key = commandKey(args);
  const allowed = COMMAND_FLAGS[key];
  if (allowed === undefined) {
    throw new CliUsageError(
      args.command === undefined
        ? 'No command provided. Use --help.'
        : `Unknown command ${key}. Use --help.`,
    );
  }
  rejectUnknownFlags(args, [...GLOBAL_FLAGS, ...allowed]);
}

function printHelp(context: CliContext): void {
  writeStdout(context, HELP);
}

export async function runCli(argv: readonly string[], context: CliContext = {}): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    return reportError(error, context, argv.includes('--json'));
  }
  const jsonOutput = args.flags.get('json') === true;
  if (args.flags.get('help') === true || args.command === undefined || args.command === 'help') {
    if (jsonOutput) writeStdout(context, json({ help: HELP }));
    else printHelp(context);
    return 0;
  }
  try {
    validateFlags(args);
  } catch (error) {
    return reportError(error, context, jsonOutput);
  }

  const env = (context.env ?? process.env) as CliEnvironment;
  const cwd = context.cwd ?? process.cwd();

  try {
    if (args.command === 'version') {
      if (jsonOutput) writeStdout(context, json({ version: CLI_VERSION }));
      else writeStdout(context, `resumable ${CLI_VERSION}\n`);
      return 0;
    }

    if (args.command === 'init') {
      const { path: configPath, explicit: explicitConfig } = configLocation(cwd, args, env);
      const baseUrl = flagString(args, 'base-url') ?? DEFAULT_BASE_URL;
      if (!explicitConfig && baseUrl !== DEFAULT_BASE_URL) {
        throw new CliConfigurationError(
          'Refusing to write a custom baseUrl into project-local .resumable.json. Use --config for an explicit user-level path or set RESUMABLE_BASE_URL.',
        );
      }
      createClient({ baseUrl });
      const workspaceId = flagString(args, 'workspace');
      await writeConfigFile(
        configPath,
        { baseUrl, ...(workspaceId !== undefined ? { workspaceId } : {}) },
        args.flags.get('force') === true,
      );
      if (jsonOutput) writeStdout(context, json({ configPath, baseUrl, workspaceId }));
      else {
        writeStdout(
          context,
          [
            `Wrote ${configPath}`,
            'No credential was stored. Put the API key in RESUMABLE_API_KEY or a chmod 600 file referenced by RESUMABLE_API_KEY_FILE.',
            `Next: export RESUMABLE_API_KEY_FILE=...`,
          ].join('\n') + '\n',
        );
      }
      return 0;
    }

    const config = await loadConfig({
      cwd,
      flags: args,
      env,
      requireApiKey: args.command !== 'doctor',
    });
    const key = config.apiKey;
    if (key !== undefined) {
      const output = context;
      context = {
        ...output,
        stdout: (text) => writeStdout(output, text.replaceAll(key, '[redacted]')),
        stderr: (text) => writeStderr(output, text.replaceAll(key, '[redacted]')),
      };
    }
    const client = clientFor(config, context);

    if (args.command === 'doctor') {
      const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
      let ok = true;
      try {
        await client.healthLive();
        checks.push({ name: 'api', ok: true, detail: config.baseUrl });
      } catch (error) {
        ok = false;
        checks.push({ name: 'api', ok: false, detail: errorDetails(error).message });
      }
      let workspace = config.workspaceId;
      if (config.apiKey === undefined) {
        ok = false;
        checks.push({
          name: 'auth',
          ok: false,
          detail: 'RESUMABLE_API_KEY or RESUMABLE_API_KEY_FILE is not configured.',
        });
      } else {
        try {
          const me = await client.me();
          workspace = me.authType === 'apiKey' ? me.apiKey.workspaceId : workspace;
          checks.push({ name: 'auth', ok: true, detail: `authenticated as ${me.user.email}` });
          checks.push({
            name: 'workspace',
            ok: workspace !== undefined,
            detail: workspace ?? 'no workspace selected',
          });
          if (workspace === undefined) ok = false;
        } catch (error) {
          ok = false;
          checks.push({ name: 'auth', ok: false, detail: errorDetails(error).message });
        }
      }
      if (jsonOutput)
        writeStdout(context, json({ ok, baseUrl: config.baseUrl, workspace, checks }));
      else {
        for (const check of checks) {
          writeStdout(
            context,
            `${check.ok ? 'ok' : 'FAIL'}  ${check.name.padEnd(10)} ${check.detail}\n`,
          );
        }
      }
      return ok ? 0 : 1;
    }

    if (args.command === 'workflow' && args.subcommand === 'validate') {
      const definition = asDefinition(await readJsonFile(requireFlag(args, 'file'), cwd));
      const result = await client.validateWorkflow(definition);
      if (jsonOutput) writeStdout(context, json(result));
      else if (result.valid) {
        writeStdout(
          context,
          `valid workflow: ${result.graph.nodeCount} nodes, ${result.graph.edgeCount} edges\nroots ${result.graph.roots.join(', ')}\nterminals ${result.graph.terminals.join(', ')}\n`,
        );
      } else {
        for (const issue of result.issues) {
          writeStdout(context, `${issue.path.join('.') || '<root>'}: ${issue.message}\n`);
        }
      }
      return result.valid ? 0 : 1;
    }

    if (args.command === 'workflow' && args.subcommand === 'publish') {
      const definition = asDefinition(await readJsonFile(requireFlag(args, 'file'), cwd));
      const validation = await client.validateWorkflow(definition);
      if (!validation.valid) {
        if (jsonOutput) writeStdout(context, json(validation));
        else writeStdout(context, json(validation));
        return 1;
      }
      const workflowId = flagString(args, 'workflow-id');
      const workflow =
        workflowId === undefined
          ? await client.createWorkflow({
              name: requireFlag(args, 'name'),
              ...(flagString(args, 'description') !== undefined
                ? { description: requireFlag(args, 'description') }
                : {}),
            })
          : await client.getWorkflow(workflowId);
      const created = await client.publishWorkflowVersion(workflow.id, definition);
      const output = { workflow, version: created.version, graph: created.graph };
      if (jsonOutput) writeStdout(context, json(output));
      else {
        writeStdout(
          context,
          `published ${workflow.name} version ${created.version.version}\nworkflow ${workflow.id}\nversion ${created.version.id}\n`,
        );
      }
      return 0;
    }

    if (args.command === 'workflow' && args.subcommand === 'list') {
      const workflows = await client.listWorkflows();
      if (jsonOutput) writeStdout(context, json(workflows));
      else {
        writeStdout(
          context,
          table(
            ['ID', 'NAME', 'VERSIONS', 'LATEST'],
            workflows.map((item) => [
              item.id,
              item.name,
              item.versionCount,
              item.latestVersion ?? '-',
            ]),
          ),
        );
      }
      return 0;
    }

    if (args.command === 'run' && args.subcommand === 'start') {
      const workflowId = requireFlag(args, 'workflow');
      const inputValue = await jsonFromFlags(args, 'input', 'input-file', cwd);
      const input = inputValue === undefined ? {} : asObject(inputValue, 'run input');
      const version = intFlag(args, 'version', 1);
      const tokenLimit = intFlag(args, 'token-limit');
      const costLimitMicros = intFlag(args, 'cost-limit-micros');
      const modelCallLimit = intFlag(args, 'model-call-limit');
      const toolCallLimit = intFlag(args, 'tool-call-limit');
      const budget = {
        ...(tokenLimit !== undefined ? { tokenLimit } : {}),
        ...(costLimitMicros !== undefined ? { costLimitMicros } : {}),
        ...(modelCallLimit !== undefined ? { modelCallLimit } : {}),
        ...(toolCallLimit !== undefined ? { toolCallLimit } : {}),
      };
      const idempotencyKey = flagString(args, 'idempotency-key');
      const result = await client.startRun(workflowId, {
        ...(version !== undefined ? { version } : {}),
        input,
        ...(Object.keys(budget).length > 0 ? { budget } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      });
      if (jsonOutput) writeStdout(context, json(result));
      else writeStdout(context, formatRun(result.run));
      return 0;
    }

    if (args.command === 'run' && args.subcommand === 'list') {
      const limit = intFlag(args, 'limit', 1);
      const offset = intFlag(args, 'offset');
      const runs = await client.listRuns({
        ...(limit !== undefined ? { limit } : {}),
        ...(offset !== undefined ? { offset } : {}),
      });
      if (jsonOutput) writeStdout(context, json(runs));
      else {
        writeStdout(
          context,
          table(
            ['ID', 'STATUS', 'WORKFLOW', 'VERSION', 'CREATED'],
            runs.map((run) => [
              run.id,
              run.status,
              run.workflowId,
              run.workflowVersion,
              run.createdAt,
            ]),
          ),
        );
      }
      return 0;
    }

    if (args.command === 'run' && (args.subcommand === 'status' || args.subcommand === 'cancel')) {
      const runId = args.positionals[0];
      if (runId === undefined) throw new CliUsageError('A run ID is required.');
      if (args.subcommand === 'cancel') {
        const run = await client.cancelRun(runId);
        if (jsonOutput) writeStdout(context, json(run));
        else writeStdout(context, formatRun(run));
        return 0;
      }
      const run = await client.getRun(runId);
      if (jsonOutput) writeStdout(context, json(run));
      else {
        writeStdout(context, formatRun(run));
        const tasks = await client.listTasks(runId);
        writeStdout(
          context,
          `\n${table(
            ['NODE', 'STATUS', 'ATTEMPTS', 'EFFECT'],
            tasks.map((task) => [
              task.nodeId,
              task.status,
              `${task.attemptCount}/${task.maxAttempts + task.operatorAttemptAllowance}`,
              task.effectSafety,
            ]),
          )}`,
        );
      }
      return 0;
    }

    if (args.command === 'run' && args.subcommand === 'watch') {
      const runId = args.positionals[0];
      if (runId === undefined) throw new CliUsageError('A run ID is required.');
      let finalStatus: RunStatus | undefined;
      const maxReconnects = intFlag(args, 'max-reconnects');
      const result = await client.streamRun(runId, {
        ...(flagString(args, 'after') !== undefined ? { after: requireFlag(args, 'after') } : {}),
        stopOnTerminal: args.flags.get('no-stop-on-terminal') !== true,
        ...(maxReconnects !== undefined ? { reconnect: { maxAttempts: maxReconnects } } : {}),
        ...(context.signal !== undefined ? { signal: context.signal } : {}),
        onSnapshot: (snapshot) => {
          finalStatus = snapshot.run.status;
          if (jsonOutput) {
            writeStdout(context, `${JSON.stringify({ kind: 'snapshot', snapshot })}\n`);
          } else {
            writeStdout(
              context,
              `run ${snapshot.run.status}  event ${snapshot.lastEventId}  ${snapshot.generatedAt}\n`,
            );
          }
        },
        onEvent: (event) => {
          if (jsonOutput) {
            writeStdout(context, `${JSON.stringify({ kind: 'event', event })}\n`);
          } else {
            writeStdout(
              context,
              `event ${event.id.padStart(6)}  ${event.type}${event.taskId ? `  task ${event.taskId.slice(0, 8)}` : ''}\n`,
            );
          }
        },
        onReconnect: (attempt, cursor) => {
          if (jsonOutput) {
            writeStdout(context, `${JSON.stringify({ kind: 'reconnect', attempt, cursor })}\n`);
          } else {
            writeStderr(context, `reconnecting (${attempt}) at cursor ${cursor}\n`);
          }
        },
      });
      if (!jsonOutput) {
        writeStdout(context, `\nstream ${result.reason}; final ${finalStatus ?? 'unknown'}\n`);
      }
      return 0;
    }

    if (args.command === 'run' && args.subcommand === 'history') {
      const runId = args.positionals[0];
      if (runId === undefined) throw new CliUsageError('A run ID is required.');
      const historyLimit = intFlag(args, 'limit', 1);
      const history = await client.getHistory(runId, {
        ...(historyLimit !== undefined ? { limit: historyLimit } : {}),
      });
      if (jsonOutput) writeStdout(context, json(history));
      else {
        writeStdout(
          context,
          `run ${history.run.id} ${history.run.status}${history.bounded.truncated ? ' (bounded)' : ''}\n\n${table(
            ['NODE', 'STATUS', 'ATTEMPTS', 'EFFECT'],
            history.tasks.map((task) => [
              task.nodeId,
              task.status,
              `${task.attemptCount}/${task.maxAttempts}`,
              task.effectSafety,
            ]),
          )}`,
        );
      }
      return 0;
    }

    if (args.command === 'run' && args.subcommand === 'budget') {
      const runId = args.positionals[0];
      if (runId === undefined) throw new CliUsageError('A run ID is required.');
      const budget = await client.getBudget(runId);
      if (jsonOutput) writeStdout(context, json(budget));
      else writeStdout(context, formatBudget(budget));
      return 0;
    }

    if (args.command === 'approval' && args.subcommand === 'list') {
      const status = flagString(args, 'status') as ApprovalStatus | undefined;
      if (
        status !== undefined &&
        !['pending', 'approved', 'rejected', 'expired', 'cancelled'].includes(status)
      ) {
        throw new CliUsageError(`Invalid --status ${status}.`);
      }
      const approvalLimit = intFlag(args, 'limit', 1);
      const approvalOffset = intFlag(args, 'offset');
      const approvals = await client.listApprovals({
        ...(status !== undefined ? { status } : {}),
        ...(approvalLimit !== undefined ? { limit: approvalLimit } : {}),
        ...(approvalOffset !== undefined ? { offset: approvalOffset } : {}),
      });
      if (jsonOutput) writeStdout(context, json(approvals));
      else {
        writeStdout(
          context,
          table(
            ['ID', 'STATUS', 'RUN', 'REASON', 'EXPIRES'],
            approvals.map((item) => [
              item.id,
              item.status,
              item.runId,
              item.reason ?? item.instructions ?? '',
              item.expiresAt ?? '-',
            ]),
          ),
        );
      }
      return 0;
    }

    if (args.command === 'approval' && args.subcommand === 'decide') {
      const approvalId = args.positionals[0];
      if (approvalId === undefined) throw new CliUsageError('An approval ID is required.');
      const decision = requireFlag(args, 'decision');
      if (decision !== 'approve' && decision !== 'reject') {
        throw new CliUsageError('--decision must be approve or reject.');
      }
      const reason = requireFlag(args, 'reason');
      const idempotencyKey = flagString(args, 'idempotency-key') ?? randomUUID();
      const approval = await client.decideApproval(approvalId, {
        decision,
        reason,
        idempotencyKey,
      });
      if (jsonOutput) writeStdout(context, json(approval));
      else writeStdout(context, `approval ${approval.id} ${approval.status}\n`);
      return 0;
    }

    if (args.command === 'replay' && args.subcommand === 'create') {
      const runId = args.positionals[0];
      if (runId === undefined) throw new CliUsageError('A run ID is required.');
      const replay = await client.createReplay(runId);
      if (jsonOutput) writeStdout(context, json(replay));
      else
        writeStdout(
          context,
          `replay ${replay.id} ${replay.status} digest ${replay.digest.slice(0, 16)}…\n`,
        );
      return 0;
    }

    if (args.command === 'replay' && args.subcommand === 'inspect') {
      const replayId = args.positionals[0];
      if (replayId === undefined) throw new CliUsageError('A replay ID is required.');
      const replay = await client.getReplay(replayId);
      if (jsonOutput) writeStdout(context, json(replay));
      else {
        writeStdout(
          context,
          `replay ${replay.id}\nstatus ${replay.status}\nsource ${replay.sourceRunId}\ndigest ${replay.digest}\n\n${json(replay.transcript)}`,
        );
      }
      return 0;
    }

    if (args.command === 'resolution' && args.subcommand === 'inspect') {
      const runId = args.positionals[0];
      if (runId === undefined) throw new CliUsageError('A run ID is required.');
      const resolutions = await client.listResolutions(runId);
      if (jsonOutput) writeStdout(context, json(resolutions));
      else if (resolutions.length === 0) writeStdout(context, `no resolutions for ${runId}\n`);
      else {
        writeStdout(
          context,
          table(
            ['ID', 'TYPE', 'OUTCOME', 'TASK', 'REASON', 'CREATED'],
            resolutions.map((item) => [
              item.id,
              item.resolutionType,
              item.outcome ?? '-',
              item.taskId ?? '-',
              item.reason,
              item.createdAt,
            ]),
          ),
        );
      }
      return 0;
    }

    if (args.command === 'resolution' && args.subcommand === 'submit') {
      const runId = args.positionals[0];
      if (runId === undefined) throw new CliUsageError('A run ID is required.');
      const action = requireFlag(args, 'action') as ResolutionAction;
      if (
        !['terminate', 'confirm_failure', 'attest_task_outcome', 'resume_safe'].includes(action)
      ) {
        throw new CliUsageError('Invalid --action.');
      }
      const reason = requireFlag(args, 'reason');
      const taskId = flagString(args, 'task-id');
      const outcome = flagString(args, 'outcome');
      if (outcome !== undefined && outcome !== 'succeeded' && outcome !== 'failed') {
        throw new CliUsageError('--outcome must be succeeded or failed.');
      }
      const outputs = await jsonFromFlags(args, 'outputs', 'outputs-file', cwd);
      const evidence = await jsonFromFlags(args, 'evidence', 'evidence-file', cwd);
      const confirmed =
        args.flags.get('yes') === true
          ? true
          : await (context.confirm ?? defaultConfirm)(
              `Submit ${action} for run ${runId}? This is an audited operator action.`,
            );
      if (!confirmed) {
        throw new CliConfirmationError(
          'Sensitive operator resolution requires explicit confirmation (--yes or interactive confirmation).',
        );
      }
      const input: OperatorResolutionInput = {
        action,
        reason,
        idempotencyKey: flagString(args, 'idempotency-key') ?? randomUUID(),
        ...(taskId !== undefined ? { taskId } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
        ...(outputs !== undefined ? { outputs: asObject(outputs, 'outputs') } : {}),
        ...(evidence !== undefined ? { evidence } : {}),
      };
      const resolution = await client.submitResolution(runId, input);
      if (jsonOutput) writeStdout(context, json(resolution));
      else writeStdout(context, `resolution ${resolution.id} ${resolution.resolutionType}\n`);
      return 0;
    }

    throw new CliUsageError(`Unknown command ${commandKey(args)}.`);
  } catch (error) {
    return reportError(error, context, jsonOutput);
  }
}
