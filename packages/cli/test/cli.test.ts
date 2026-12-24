import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runCli } from '../src/index.js';
import { beginSse, sendJson, startTestServer, type TestServer } from './helpers/http.js';

const WORKSPACE = '00000000-0000-4000-8000-000000000002';
const APPROVAL = '00000000-0000-4000-8000-000000000005';
const RUN = '00000000-0000-4000-8000-000000000001';
const WORKFLOW = '00000000-0000-4000-8000-000000000003';
const VERSION = '00000000-0000-4000-8000-000000000004';

const definition = {
  schemaVersion: '1',
  nodes: [{ id: 'step', type: 'transform', outputs: ['value'], config: {} }],
};

const servers: TestServer[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'resumable-cli-'));
  directories.push(directory);
  return directory;
}

async function invoke(
  argv: string[],
  options: {
    cwd: string;
    baseUrl: string;
    apiKey?: string;
    confirm?: () => Promise<boolean>;
    extraEnv?: Record<string, string>;
  },
): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(argv, {
    cwd: options.cwd,
    env: {
      RESUMABLE_BASE_URL: options.baseUrl,
      ...(options.apiKey !== undefined ? { RESUMABLE_API_KEY: options.apiKey } : {}),
      RESUMABLE_WORKSPACE_ID: WORKSPACE,
      ...options.extraEnv,
    },
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    isTTY: false,
    ...(options.confirm !== undefined ? { confirm: options.confirm } : {}),
  });
  return { code, stdout, stderr };
}

describe('Resumable CLI', () => {
  it('prints help and version as human and JSON output', async () => {
    const cwd = await tempDir();
    const help = await invoke(['--help'], { cwd, baseUrl: 'http://127.0.0.1:1/api/v1' });
    expect(help.code).toBe(0);
    expect(help.stdout).toContain('resumable workflow publish');
    const version = await invoke(['version', '--json'], {
      cwd,
      baseUrl: 'http://127.0.0.1:1/api/v1',
    });
    expect(version.code).toBe(0);
    expect(JSON.parse(version.stdout)).toEqual({ version: '0.0.0' });
  });

  it('writes configuration without credentials and rejects credential-bearing config', async () => {
    const cwd = await tempDir();
    const init = await invoke(['init', '--base-url', 'http://127.0.0.1:4000/api/v1'], {
      cwd,
      baseUrl: 'http://127.0.0.1:1/api/v1',
    });
    expect(init.code).toBe(0);
    const content = await readFile(join(cwd, '.resumable.json'), 'utf8');
    expect(content).toContain('baseUrl');
    expect(content).not.toContain('apiKey');
    const repeat = await invoke(['init'], { cwd, baseUrl: 'http://127.0.0.1:1/api/v1' });
    expect(repeat.code).toBe(2);
    await writeFile(join(cwd, '.resumable.json'), JSON.stringify({ apiKey: 'secret' }));
    const rejected = await invoke(['workflow', 'list'], {
      cwd,
      baseUrl: 'http://127.0.0.1:1/api/v1',
      apiKey: 'df_test',
    });
    expect(rejected.code).toBe(2);
    expect(rejected.stderr).toContain('Do not store API keys');
  });

  it.each(['https://example.test/api/v1', 'http://127.0.0.1:1/api/v1'])(
    'refuses a custom baseUrl %s from a project-local config file',
    async (baseUrl) => {
      const cwd = await tempDir();
      await writeFile(join(cwd, '.resumable.json'), JSON.stringify({ baseUrl }));
      let stderr = '';
      const code = await runCli(['doctor'], {
        cwd,
        env: { RESUMABLE_API_KEY: 'df_secret', RESUMABLE_CONFIG: '' },
        stdout: () => undefined,
        stderr: (text) => {
          stderr += text;
        },
        isTTY: false,
      });
      expect(code).toBe(2);
      expect(stderr).toContain('Refusing a custom baseUrl');
    },
  );

  it('rejects world-readable key files and command-line credentials', async () => {
    const cwd = await tempDir();
    const keyPath = join(cwd, 'key');
    await writeFile(keyPath, 'df_secret\n');
    await chmod(keyPath, 0o644);
    const exposed = await invoke(['doctor'], {
      cwd,
      baseUrl: 'http://127.0.0.1:1/api/v1',
      extraEnv: { RESUMABLE_API_KEY_FILE: keyPath },
    });
    expect(exposed.code).toBe(2);
    expect(exposed.stderr).toContain('chmod 600');

    const argv = await invoke(['doctor', '--api-key', 'df_secret'], {
      cwd,
      baseUrl: 'http://127.0.0.1:1/api/v1',
    });
    expect(argv.code).toBe(2);
    expect(argv.stderr).toContain('Unknown option --api-key');
  });

  it('checks key-file permissions on the file read and bounds the key content', async () => {
    const cwd = await tempDir();
    const keyPath = join(cwd, 'key');
    await writeFile(keyPath, 'a'.repeat(4097), { mode: 0o600 });
    const oversized = await invoke(['doctor'], {
      cwd,
      baseUrl: 'http://127.0.0.1:1/api/v1',
      extraEnv: { RESUMABLE_API_KEY_FILE: keyPath },
    });
    expect(oversized.code).toBe(2);
    expect(oversized.stderr).toContain('File exceeds 4096 bytes');

    if (process.platform !== 'win32') {
      const linkPath = join(cwd, 'key-link');
      await symlink(keyPath, linkPath);
      const linked = await invoke(['doctor'], {
        cwd,
        baseUrl: 'http://127.0.0.1:1/api/v1',
        extraEnv: { RESUMABLE_API_KEY_FILE: linkPath },
      });
      expect(linked.code).toBe(2);
      expect(linked.stderr).toContain('could not be read');
    }
  });

  it('reports doctor checks and maps authentication failure', async () => {
    const server = await startTestServer((request, response) => {
      if (request.url === '/api/v1/health/live') {
        sendJson(response, 200, { status: 'ok' });
      } else if (request.url === '/api/v1/auth/me') {
        if (request.headers['authorization'] !== 'Bearer df_secret') {
          sendJson(response, 401, { message: 'Authentication required.' });
          return;
        }
        sendJson(response, 200, {
          authType: 'apiKey',
          user: { id: 'u', email: 'dev@example.com', displayName: 'Dev', createdAt: '' },
          workspaces: [{ id: WORKSPACE, name: 'Dev', role: 'owner' }],
          apiKey: { id: 'k', workspaceId: WORKSPACE, scopes: ['runs:read'] },
        });
      } else {
        sendJson(response, 404, { message: 'not found' });
      }
    });
    servers.push(server);
    const cwd = await tempDir();
    const ok = await invoke(['doctor', '--json'], {
      cwd,
      baseUrl: server.baseUrl,
      apiKey: 'df_secret',
    });
    expect(ok.code).toBe(0);
    expect(JSON.parse(ok.stdout).ok).toBe(true);

    const invalidKey = await invoke(['doctor'], {
      cwd,
      baseUrl: server.baseUrl,
      apiKey: 'df_bad',
    });
    expect(invalidKey.code).toBe(1);
  });

  it('publishes a workflow and starts a run through the SDK', async () => {
    const server = await startTestServer((request, response) => {
      if (request.method === 'POST' && request.url.endsWith('/workflows/definitions/validate')) {
        sendJson(response, 200, {
          valid: true,
          graph: {
            nodeCount: 1,
            edgeCount: 0,
            topologicalOrder: ['step'],
            roots: ['step'],
            terminals: ['step'],
            adjacency: {},
            dependents: {},
          },
        });
      } else if (request.method === 'POST' && request.url.endsWith('/workflows')) {
        sendJson(response, 201, {
          id: WORKFLOW,
          name: 'demo',
          description: '',
          versionCount: 0,
          latestVersion: null,
          createdAt: '',
          updatedAt: '',
        });
      } else if (request.url.endsWith(`/workflows/${WORKFLOW}/versions`)) {
        sendJson(response, 201, {
          version: {
            id: VERSION,
            workflowId: WORKFLOW,
            version: 1,
            definitionHash: 'a',
            createdBy: 'u',
            createdAt: '',
          },
          graph: {
            nodeCount: 1,
            edgeCount: 0,
            topologicalOrder: ['step'],
            roots: ['step'],
            terminals: ['step'],
            adjacency: {},
            dependents: {},
          },
        });
      } else if (request.url.endsWith(`/workflows/${WORKFLOW}/runs`)) {
        sendJson(response, 201, {
          created: true,
          run: {
            id: RUN,
            workspaceId: WORKSPACE,
            workflowId: WORKFLOW,
            workflowVersionId: VERSION,
            workflowVersion: 1,
            status: 'pending',
            input: {},
            output: null,
            error: null,
            createdAt: '',
            startedAt: null,
            finishedAt: null,
            cancelRequestedAt: null,
          },
        });
      } else {
        sendJson(response, 404, { message: 'not found' });
      }
    });
    servers.push(server);
    const cwd = await tempDir();
    const file = join(cwd, 'workflow.json');
    await writeFile(file, JSON.stringify(definition));
    const publish = await invoke(
      ['workflow', 'publish', '--file', file, '--name', 'demo', '--json'],
      {
        cwd,
        baseUrl: server.baseUrl,
        apiKey: 'df_secret',
      },
    );
    expect(publish.code).toBe(0);
    expect(JSON.parse(publish.stdout).version.version).toBe(1);
    const start = await invoke(
      ['run', 'start', '--workflow', WORKFLOW, '--input', '{}', '--json'],
      {
        cwd,
        baseUrl: server.baseUrl,
        apiKey: 'df_secret',
      },
    );
    expect(start.code).toBe(0);
    expect(JSON.parse(start.stdout).run.id).toBe(RUN);
  });

  it('maps API conflicts to exit code 5 and redacts credentials', async () => {
    const server = await startTestServer((_request, response) => {
      sendJson(
        response,
        409,
        {
          statusCode: 409,
          code: 'HTTP_409',
          message: 'Conflict involving df_do_not_print',
          requestId: 'req-1',
        },
        { 'x-request-id': 'req-1' },
      );
    });
    servers.push(server);
    const cwd = await tempDir();
    const result = await invoke(
      ['approval', 'decide', APPROVAL, '--decision', 'approve', '--reason', 'ok'],
      {
        cwd,
        baseUrl: server.baseUrl,
        apiKey: 'df_do_not_print',
      },
    );
    expect(result.code).toBe(5);
    expect(result.stderr).not.toContain('df_do_not_print');
    expect(result.stderr).toContain('[redacted]');
    expect(result.stderr).toContain('req-1');
  });

  it('requires explicit confirmation for operator resolution', async () => {
    const server = await startTestServer((_request, response) => {
      sendJson(response, 201, {
        id: 'resolution',
        runId: RUN,
        taskId: null,
        resolutionType: 'terminate',
        outcome: null,
        reason: 'verified',
        evidence: null,
        operatorUserId: 'u',
        idempotencyKey: 'key',
        createdAt: '',
      });
    });
    servers.push(server);
    const cwd = await tempDir();
    const args = ['resolution', 'submit', RUN, '--action', 'terminate', '--reason', 'verified'];
    const refused = await invoke(args, {
      cwd,
      baseUrl: server.baseUrl,
      apiKey: 'df_secret',
      confirm: async () => false,
    });
    expect(refused.code).toBe(7);
    expect(server.requests).toHaveLength(0);
    const accepted = await invoke([...args, '--yes', '--json'], {
      cwd,
      baseUrl: server.baseUrl,
      apiKey: 'df_secret',
      confirm: async () => false,
    });
    expect(accepted.code).toBe(0);
    expect(JSON.parse(accepted.stdout).resolutionType).toBe('terminate');
    expect(server.requests).toHaveLength(1);
  });

  it('maps exhausted stream reconnects to exit code 6', async () => {
    const server = await startTestServer((_request, response) => {
      beginSse(response);
      response.end();
    });
    servers.push(server);
    const cwd = await tempDir();
    const result = await invoke(['run', 'watch', RUN, '--json', '--max-reconnects', '0'], {
      cwd,
      baseUrl: server.baseUrl,
      apiKey: 'df_secret',
    });
    expect(result.code).toBe(6);
    expect(result.stderr).toContain('stream_reconnect_exhausted');
    expect(result.stderr).not.toContain('df_secret');
  });

  it('streams live JSON events and stops at terminal state', async () => {
    const server = await startTestServer((_request, response) => {
      beginSse(response);
      response.write(
        `event: snapshot\ndata: ${JSON.stringify({
          run: {
            id: RUN,
            workspaceId: WORKSPACE,
            workflowId: WORKFLOW,
            workflowVersionId: VERSION,
            workflowVersion: 1,
            status: 'succeeded',
            input: {},
            output: null,
            error: null,
            createdAt: '',
            startedAt: '',
            finishedAt: '',
            cancelRequestedAt: null,
          },
          tasks: [],
          budget: {
            runId: RUN,
            tokenLimit: null,
            costLimitMicros: null,
            modelCallLimit: null,
            toolCallLimit: null,
            reservedTokens: 0,
            reservedCostMicros: '0',
            usedTokens: 0,
            usedCostMicros: '0',
            modelCalls: 0,
            toolCalls: 0,
            createdAt: '',
            updatedAt: '',
          },
          approvals: [],
          lastEventId: '0',
          generatedAt: '',
        })}\n\n`,
      );
      response.end();
    });
    servers.push(server);
    const cwd = await tempDir();
    const result = await invoke(['run', 'watch', RUN, '--json'], {
      cwd,
      baseUrl: server.baseUrl,
      apiKey: 'df_secret',
    });
    expect(result.code).toBe(0);
    const line = JSON.parse(result.stdout.trim().split('\n')[0]!);
    expect(line.kind).toBe('snapshot');
    expect(line.snapshot.run.status).toBe('succeeded');
  });
});
