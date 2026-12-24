import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient, type ResumableClient } from '@resumable/sdk';
import { runCli } from '@resumable/cli';
import {
  agentWorkflow,
  approvalWorkflow,
  basicWorkflow,
  budgetWorkflow,
  githubPrRiskWorkflow,
  llmWorkflow,
  replayWorkflow,
} from '@resumable/examples/definitions';
import { builtinExecutors, ExecutorRegistry } from '@resumable/engine';
import { ExecutionStore, TaskRunner } from '@resumable/execution';
import type { DatabaseClient } from '@resumable/database';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';
import { createWorkspace, jsonHeaders, register, type TestSession } from './helpers/auth-client.js';
import { DATABASE_CLIENT } from '../src/database/database.constants.js';

async function createApiKey(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
): Promise<string> {
  const response = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify({
      name: 'SDK integration',
      scopes: [
        'workflows:read',
        'workflows:write',
        'runs:read',
        'runs:write',
        'runs:resolve',
        'approvals:read',
        'approvals:write',
      ],
    }),
  });
  expect(response.status).toBe(201);
  const body = (await response.json()) as { secret: string };
  return body.secret;
}

describe('TypeScript SDK and CLI against the real API', () => {
  let testApplication: TestApplication;
  let client: ResumableClient;
  let store: ExecutionStore;
  let workspaceId: string;
  let apiKey: string;

  beforeAll(async () => {
    testApplication = await startTestApplication();
    const owner = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'SDK integration');
    workspaceId = workspace.body['id'] as string;
    apiKey = await createApiKey(testApplication.baseUrl, owner, workspaceId);
    client = createClient({
      baseUrl: `${testApplication.baseUrl}/api/v1`,
      apiKey,
      workspaceId,
    });
    const database = testApplication.app.get<DatabaseClient>(DATABASE_CLIENT);
    store = new ExecutionStore(database);
  });

  afterAll(async () => {
    if (testApplication) await testApplication.app.close();
  });

  it('validates every shipped example definition', async () => {
    for (const definition of [
      basicWorkflow,
      llmWorkflow,
      agentWorkflow,
      approvalWorkflow,
      budgetWorkflow,
      githubPrRiskWorkflow,
      replayWorkflow,
    ]) {
      const result = await client.validateWorkflow(definition);
      expect(result.valid, JSON.stringify(result)).toBe(true);
    }
  });

  it('publishes, streams, inspects, budgets, and replays a run', async () => {
    const workflow = await client.createWorkflow({
      name: `SDK basic ${Date.now()}`,
      description: 'SDK integration test',
    });
    const published = await client.publishWorkflowVersion(workflow.id, basicWorkflow);
    const runKey = `sdk-run-${Date.now()}`;
    const started = await client.startRun(workflow.id, {
      version: published.version.version,
      input: {},
      idempotencyKey: runKey,
    });
    expect(started.created).toBe(true);
    const duplicate = await client.startRun(workflow.id, {
      version: published.version.version,
      input: {},
      idempotencyKey: runKey,
    });
    expect(duplicate.created).toBe(false);
    expect(duplicate.run.id).toBe(started.run.id);

    const runner = new TaskRunner(store, { registry: new ExecutorRegistry(builtinExecutors) });
    let resolveSnapshot: (() => void) | undefined;
    const firstSnapshot = new Promise<void>((resolve) => {
      resolveSnapshot = resolve;
    });
    const streamPromise = client.streamRun(started.run.id, {
      onSnapshot: () => resolveSnapshot?.(),
    });
    await firstSnapshot;
    await runner.claimAndExecute('sdk-worker', 30_000, started.run.id);
    await runner.claimAndExecute('sdk-worker', 30_000, started.run.id);
    const streamResult = await streamPromise;
    expect(streamResult.reason).toBe('terminal');
    expect(streamResult.run?.status).toBe('succeeded');
    expect(BigInt(streamResult.lastEventId) > 0n).toBe(true);

    const run = await client.getRun(started.run.id);
    expect(run.status).toBe('succeeded');
    const tasks = await client.listTasks(started.run.id);
    expect(tasks).toHaveLength(2);
    const task = await client.getTask(started.run.id, tasks[0]!.id);
    expect(task.attempts.length).toBeGreaterThan(0);
    const events = await client.listEvents(started.run.id, { after: '0', limit: 200 });
    expect(events.length).toBeGreaterThan(0);
    const history = await client.getHistory(started.run.id, { limit: 100 });
    expect(history.run.status).toBe('succeeded');
    expect(history.bounded.limit).toBe(100);
    const budget = await client.getBudget(started.run.id);
    expect(budget.runId).toBe(started.run.id);
    const reservations = await client.listBudgetReservations(started.run.id);
    expect(Array.isArray(reservations)).toBe(true);
    const runs = await client.listRuns({ limit: 10, offset: 0 });
    expect(runs.some((item) => item.id === started.run.id)).toBe(true);

    const replay = await client.createReplay(started.run.id);
    const detail = await client.getReplay(replay.id);
    expect(detail.sourceRunId).toBe(started.run.id);
    expect(detail.transcript).toBeDefined();
    const replays = await client.listReplays(started.run.id);
    expect(replays.some((item) => item.id === replay.id)).toBe(true);
    expect(client.lastRequestId).toBeTruthy();

    let stdout = '';
    let stderr = '';
    const cliCode = await runCli(['run', 'status', started.run.id, '--json'], {
      env: {
        RESUMABLE_BASE_URL: `${testApplication.baseUrl}/api/v1`,
        RESUMABLE_API_KEY: apiKey,
        RESUMABLE_WORKSPACE_ID: workspaceId,
      },
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      isTTY: false,
    });
    expect(cliCode, stderr).toBe(0);
    expect(JSON.parse(stdout).status).toBe('succeeded');

    stdout = '';
    stderr = '';
    const listCode = await runCli(['workflow', 'list', '--json'], {
      env: {
        RESUMABLE_BASE_URL: `${testApplication.baseUrl}/api/v1`,
        RESUMABLE_API_KEY: apiKey,
        RESUMABLE_WORKSPACE_ID: workspaceId,
      },
      stdout: (text) => {
        stdout += text;
      },
      stderr: (text) => {
        stderr += text;
      },
      isTTY: false,
    });
    expect(listCode).toBe(0);
    expect(Array.isArray(JSON.parse(stdout))).toBe(true);
  });

  it('decides an approval through the SDK and resumes the run', async () => {
    const workflow = await client.createWorkflow({
      name: `SDK approval ${Date.now()}`,
    });
    const published = await client.publishWorkflowVersion(workflow.id, approvalWorkflow);
    const started = await client.startRun(workflow.id, {
      version: published.version.version,
      input: {},
      idempotencyKey: `sdk-approval-${Date.now()}`,
    });
    const runner = new TaskRunner(store, { registry: new ExecutorRegistry(builtinExecutors) });
    await runner.claimAndExecute('sdk-worker', 30_000, started.run.id);
    await runner.claimAndExecute('sdk-worker', 30_000, started.run.id);
    const approvals = await client.listApprovals({ status: 'pending', limit: 20 });
    const approval = approvals.find((item) => item.runId === started.run.id);
    expect(approval).toBeDefined();
    const decided = await client.decideApproval(approval!.id, {
      decision: 'approve',
      reason: 'SDK integration review.',
      idempotencyKey: `sdk-decision-${approval!.id}`,
    });
    expect(decided.status).toBe('approved');
    const detail = await client.getApproval(approval!.id);
    expect(detail.events.some((event) => event.type === 'approved')).toBe(true);
    await runner.claimAndExecute('sdk-worker', 30_000, started.run.id);
    const finished = await client.getRun(started.run.id);
    expect(finished.status).toBe('succeeded');
    expect(await client.listResolutions(started.run.id)).toEqual([]);
  });
});
