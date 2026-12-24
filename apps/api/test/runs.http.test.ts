import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient } from '@resumable/database';
import { ExecutionStore, TaskRunner } from '@resumable/execution';
import { ExecutorRegistry, type NodeExecutor } from '@resumable/engine';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';
import {
  apiKeyHeaders,
  createWorkspace,
  jsonHeaders,
  register,
  sessionHeaders,
  type TestSession,
} from './helpers/auth-client.js';
import { DATABASE_CLIENT } from '../src/database/database.constants.js';

const EXAMPLE = JSON.parse(
  readFileSync(
    new URL('../../../examples/workflows/branching-approval.json', import.meta.url),
    'utf8',
  ),
) as Record<string, unknown>;

const LINEAR = {
  schemaVersion: '1',
  nodes: [
    { id: 'a', type: 'transform', outputs: ['value'], config: {} },
    {
      id: 'b',
      type: 'transform',
      dependencies: ['a'],
      inputs: { value: '$nodes.a.outputs.value' },
      outputs: ['value'],
      config: {},
    },
  ],
};

async function createWorkflowVersion(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
  definition: unknown,
): Promise<{ workflowId: string; versionId: string }> {
  const workflowResponse = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/workflows`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify({ name: `Runs workflow ${Date.now()}-${Math.random()}` }),
  });
  const workflow = (await workflowResponse.json()) as { id: string };
  expect(workflowResponse.status).toBe(201);

  const versionResponse = await fetch(
    `${baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.id}/versions`,
    {
      method: 'POST',
      headers: jsonHeaders(session),
      body: JSON.stringify({ definition }),
    },
  );
  const version = (await versionResponse.json()) as { version: { id: string } };
  expect(versionResponse.status).toBe(201);
  return { workflowId: workflow.id, versionId: version.version.id };
}

async function startRun(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
  workflowId: string,
  body: Record<string, unknown> = {},
): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflowId}/runs`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify(body),
  });
}

async function drainRun(app: TestApplication['app'], runId: string): Promise<void> {
  const database = app.get<DatabaseClient>(DATABASE_CLIENT);
  const store = new ExecutionStore(database);
  const runner = new TaskRunner(store);
  for (let index = 0; index < 50; index += 1) {
    const record = await runner.claimAndExecute('http-test-worker', 30_000, runId);
    if (!record) return;
    expect(record.completion.accepted).toBe(true);
  }
  throw new Error('Run did not drain');
}

describe('workflow runs and execution API', () => {
  let testApplication: TestApplication;

  beforeAll(async () => {
    testApplication = await startTestApplication();
  });

  afterAll(async () => {
    if (testApplication) await testApplication.app.close();
  });

  it('starts, executes, and inspects a linear run', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Run API');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflowVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      LINEAR,
    );

    const started = await startRun(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.workflowId,
      { version: 1, input: {} },
    );
    const startedBody = (await started.json()) as { run: { id: string; status: string } };
    expect(started.status).toBe(201);
    expect(startedBody.run.status).toBe('running');

    await drainRun(testApplication.app, startedBody.run.id);

    const detail = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${startedBody.run.id}`,
      { headers: sessionHeaders(session) },
    );
    const detailBody = (await detail.json()) as {
      status: string;
      output: { nodes: Record<string, unknown> };
    };
    expect(detail.status).toBe(200);
    expect(detailBody.status).toBe('succeeded');
    expect(Object.keys(detailBody.output.nodes).sort()).toEqual(['a', 'b']);

    const tasksResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${startedBody.run.id}/tasks`,
      { headers: sessionHeaders(session) },
    );
    const tasks = (await tasksResponse.json()) as Array<{
      id: string;
      nodeId: string;
      status: string;
    }>;
    expect(tasks.map((task) => task.status)).toEqual(['succeeded', 'succeeded']);

    const taskDetail = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${startedBody.run.id}/tasks/${tasks[0]!.id}`,
      { headers: sessionHeaders(session) },
    );
    const taskBody = (await taskDetail.json()) as {
      attempts: Array<{ state: string; fenceToken: string }>;
    };
    expect(taskBody.attempts).toHaveLength(1);
    expect(taskBody.attempts[0]?.state).toBe('succeeded');
    expect(taskBody.attempts[0]?.fenceToken).toMatch(/^[0-9]+$/);

    const eventsResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${startedBody.run.id}/events?limit=100`,
      { headers: sessionHeaders(session) },
    );
    const events = (await eventsResponse.json()) as Array<{ type: string }>;
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        'run_started',
        'task_ready',
        'task_claimed',
        'task_succeeded',
        'run_succeeded',
      ]),
    );

    const listed = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs?limit=10`,
      { headers: sessionHeaders(session) },
    );
    const listedBody = (await listed.json()) as Array<{ id: string }>;
    const listEntry = listedBody.find((run) => run.id === startedBody.run.id);
    expect(listEntry).toBeDefined();
    expect(listEntry).not.toHaveProperty('input');
    expect(listEntry).not.toHaveProperty('output');
    expect(listEntry).not.toHaveProperty('error');
  });

  it('returns the same run for duplicate idempotency requests and rejects a mismatched input', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Run idempotency');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflowVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      LINEAR,
    );

    const first = await startRun(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.workflowId,
      {
        version: 1,
        input: {},
        idempotencyKey: 'http-idempotency-1',
      },
    );
    const second = await startRun(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.workflowId,
      {
        version: 1,
        input: {},
        idempotencyKey: 'http-idempotency-1',
      },
    );
    const firstBody = (await first.json()) as { run: { id: string } };
    const secondBody = (await second.json()) as { run: { id: string }; created: boolean };
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(secondBody.created).toBe(false);
    expect(secondBody.run.id).toBe(firstBody.run.id);

    const mismatch = await startRun(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.workflowId,
      {
        version: 1,
        input: { changed: true },
        idempotencyKey: 'http-idempotency-1',
      },
    );
    expect(mismatch.status).toBe(409);
  });

  it('rejects invalid runtime input and malformed pagination', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Run validation');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflowVersion(testApplication.baseUrl, session, workspaceId, {
      schemaVersion: '1',
      inputs: [{ name: 'topic', type: 'string', required: true }],
      nodes: [{ id: 'a', type: 'transform', config: {} }],
    });

    const invalid = await startRun(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.workflowId,
      { version: 1, input: { topic: { sentinel: 'SENTINEL-INPUT-VALUE' } } },
    );
    expect(invalid.status).toBe(400);
    expect(JSON.stringify(await invalid.json())).not.toContain('SENTINEL-INPUT-VALUE');

    let deep: unknown = 'topic';
    for (let index = 0; index < 40; index++) deep = [deep];
    for (const input of [
      null,
      { topic: deep },
      { topic: 'Topic\0name' },
      {
        topic: 'valid',
        'SENTINEL-INPUT-FIELD': 'value',
      },
    ]) {
      const rejected = await startRun(
        testApplication.baseUrl,
        session,
        workspaceId,
        workflow.workflowId,
        { input, idempotencyKey: 'invalid-input' },
      );
      expect(rejected.status).toBe(400);
      expect(JSON.stringify(await rejected.json())).not.toContain('SENTINEL-INPUT-FIELD');
    }

    const badLimit = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs?limit=101`,
      { headers: sessionHeaders(session) },
    );
    expect(badLimit.status).toBe(400);

    const overflow = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/00000000-0000-4000-8000-000000000000/events?after=9223372036854775808`,
      { headers: sessionHeaders(session) },
    );
    expect(overflow.status).toBe(400);
  });

  it('cancels a run while an in-flight attempt finishes durably', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Run cancellation');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflowVersion(testApplication.baseUrl, session, workspaceId, {
      schemaVersion: '1',
      nodes: [
        {
          id: 'slow',
          type: 'tool',
          outputs: ['value'],
          config: { tool: '__simulate__', parameters: { mode: 'delay', delayMs: 100 } },
        },
        { id: 'after', type: 'transform', dependencies: ['slow'], outputs: ['value'], config: {} },
      ],
    });

    const started = await startRun(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.workflowId,
      { version: 1, input: {} },
    );
    const runId = ((await started.json()) as { run: { id: string } }).run.id;

    const database = testApplication.app.get<DatabaseClient>(DATABASE_CLIENT);
    const store = new ExecutionStore(database);
    let markStarted: () => void = () => undefined;
    let release: () => void = () => undefined;
    const executionStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const executor: NodeExecutor = {
      type: 'tool',
      effectSafety: 'pure',
      async execute() {
        markStarted();
        await gate;
        return { kind: 'success', outputs: { value: { ok: true } } };
      },
    };
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([executor]),
    });
    const claim = await store.claimTask('cancel-test-worker', 30_000, runId);
    expect(claim?.node.id).toBe('slow');
    const execution = runner.executeClaim(claim!);
    await executionStarted;

    const cancelled = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/cancel`,
      { method: 'POST', headers: sessionHeaders(session) },
    );
    const cancelledBody = (await cancelled.json()) as { status: string };
    expect(cancelled.status).toBe(200);
    expect(cancelledBody.status).toBe('cancel_requested');

    release();
    const result = await execution;
    expect(result.completion.accepted).toBe(true);

    const final = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}`,
      { headers: sessionHeaders(session) },
    );
    expect(((await final.json()) as { status: string }).status).toBe('cancelled');
  });

  it('enforces run API-key scopes and workspace binding', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Run scopes');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflowVersion(
      testApplication.baseUrl,
      owner,
      workspaceId,
      LINEAR,
    );

    const readKeyResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ name: 'runs read', scopes: ['runs:read'] }),
      },
    );
    const readKey = (await readKeyResponse.json()) as { secret: string };
    expect(readKeyResponse.status).toBe(201);

    const readList = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs`,
      { headers: apiKeyHeaders(readKey.secret) },
    );
    expect(readList.status).toBe(200);

    const readStart = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.workflowId}/runs`,
      {
        method: 'POST',
        headers: apiKeyHeaders(readKey.secret),
        body: JSON.stringify({ version: 1, input: {} }),
      },
    );
    expect(readStart.status).toBe(403);

    const writeKeyResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ name: 'runs write', scopes: ['runs:write'] }),
      },
    );
    const writeKey = (await writeKeyResponse.json()) as { secret: string };
    const writeStart = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.workflowId}/runs`,
      {
        method: 'POST',
        headers: apiKeyHeaders(writeKey.secret),
        body: JSON.stringify({ version: 1, input: {} }),
      },
    );
    expect(writeStart.status).toBe(201);

    const otherWorkspace = await createWorkspace(testApplication.baseUrl, owner, 'Other runs');
    const otherId = otherWorkspace.body['id'] as string;
    const cross = await fetch(`${testApplication.baseUrl}/api/v1/workspaces/${otherId}/runs`, {
      headers: apiKeyHeaders(readKey.secret),
    });
    expect(cross.status).toBe(403);
  });

  it('prevents cross-workspace run access with known identifiers', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const outsider = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Private runs');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflowVersion(
      testApplication.baseUrl,
      owner,
      workspaceId,
      LINEAR,
    );
    const started = await startRun(
      testApplication.baseUrl,
      owner,
      workspaceId,
      workflow.workflowId,
      { version: 1, input: {} },
    );
    const runId = ((await started.json()) as { run: { id: string } }).run.id;

    const response = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}`,
      { headers: sessionHeaders(outsider) },
    );
    expect(response.status).toBe(403);

    const start = await startRun(
      testApplication.baseUrl,
      outsider,
      workspaceId,
      workflow.workflowId,
      { version: 1, input: {} },
    );
    expect(start.status).toBe(403);
  });

  it('exposes bounded budget and flight-recorder history', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Run budget API');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflowVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      LINEAR,
    );
    const started = await startRun(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.workflowId,
      {
        version: 1,
        input: {},
        budget: {
          tokenLimit: 1_000,
          costLimitMicros: 500,
          modelCallLimit: 2,
          toolCallLimit: 1,
        },
      },
    );
    const run = (await started.json()) as { run: { id: string } };
    expect(started.status).toBe(201);
    await drainRun(testApplication.app, run.run.id);

    const budgetResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${run.run.id}/budget`,
      { headers: sessionHeaders(session) },
    );
    expect(budgetResponse.status).toBe(200);
    expect(await budgetResponse.json()).toMatchObject({
      runId: run.run.id,
      tokenLimit: 1_000,
      costLimitMicros: '500',
      modelCallLimit: 2,
      toolCallLimit: 1,
      reservedTokens: 0,
      modelCalls: 0,
      toolCalls: 0,
    });

    const reservationsResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${run.run.id}/budget/reservations`,
      { headers: sessionHeaders(session) },
    );
    expect(reservationsResponse.status).toBe(200);
    expect(await reservationsResponse.json()).toEqual([]);

    const historyResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${run.run.id}/history?limit=10`,
      { headers: sessionHeaders(session) },
    );
    expect(historyResponse.status).toBe(200);
    const history = (await historyResponse.json()) as {
      run: { status: string };
      timeline: unknown[];
      bounded: { limit: number };
    };
    expect(history.run.status).toBe('succeeded');
    expect(history.timeline.length).toBeGreaterThan(0);
    expect(history.bounded.limit).toBe(10);

    const invalidHistory = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${run.run.id}/history?limit=0`,
      { headers: sessionHeaders(session) },
    );
    expect(invalidHistory.status).toBe(400);

    const otherSession = (await register(testApplication.baseUrl)).session!;
    const otherWorkspace = await createWorkspace(
      testApplication.baseUrl,
      otherSession,
      'Other budget API',
    );
    const otherWorkspaceId = otherWorkspace.body['id'] as string;
    const isolated = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${otherWorkspaceId}/runs/${run.run.id}/history`,
      { headers: sessionHeaders(otherSession) },
    );
    expect(isolated.status).toBe(404);
  });

  it('creates a recorded-output replay without re-running the workflow', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Run replay API');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflowVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      LINEAR,
    );
    const started = await startRun(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.workflowId,
      { version: 1, input: {} },
    );
    const run = (await started.json()) as { run: { id: string } };
    await drainRun(testApplication.app, run.run.id);
    const tasksBefore = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${run.run.id}/tasks`,
      { headers: sessionHeaders(session) },
    ).then((response) => response.json());

    const replayResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${run.run.id}/replays`,
      { method: 'POST', headers: sessionHeaders(session) },
    );
    expect(replayResponse.status).toBe(201);
    const replay = (await replayResponse.json()) as {
      id: string;
      status: string;
      mode: string;
    };
    expect(replay).toMatchObject({ status: 'succeeded', mode: 'recorded_output' });

    const listResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${run.run.id}/replays`,
      { headers: sessionHeaders(session) },
    );
    expect(listResponse.status).toBe(200);
    expect((await listResponse.json()) as unknown[]).toHaveLength(1);

    const detailResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/replays/${replay.id}`,
      { headers: sessionHeaders(session) },
    );
    expect(detailResponse.status).toBe(200);
    const detail = (await detailResponse.json()) as {
      transcript: { mode: string; sourceRunId: string };
      digest: string;
    };
    expect(detail.transcript).toMatchObject({
      mode: 'recorded_output',
      sourceRunId: run.run.id,
    });
    expect(detail.digest).toMatch(/^[a-f0-9]{64}$/);

    const tasksAfter = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${run.run.id}/tasks`,
      { headers: sessionHeaders(session) },
    ).then((response) => response.json());
    expect(tasksAfter).toEqual(tasksBefore);

    const otherSession = (await register(testApplication.baseUrl)).session!;
    const otherWorkspace = await createWorkspace(
      testApplication.baseUrl,
      otherSession,
      'Other replay API',
    );
    const otherWorkspaceId = otherWorkspace.body['id'] as string;
    const isolated = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${otherWorkspaceId}/replays/${replay.id}`,
      { headers: sessionHeaders(otherSession) },
    );
    expect(isolated.status).toBe(404);
  });

  it('validates the example definition for run creation', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Example run');
    const workspaceId = workspace.body['id'] as string;
    const workflow = await createWorkflowVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      EXAMPLE,
    );
    const started = await startRun(
      testApplication.baseUrl,
      session,
      workspaceId,
      workflow.workflowId,
      { version: 1, input: { topic: 'Durability', audience: 'engineers', maxWords: 100 } },
    );
    expect(started.status).toBe(201);
  });
});
