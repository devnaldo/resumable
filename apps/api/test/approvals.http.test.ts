import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseClient } from '@resumable/database';
import { ExecutionStore, TaskRunner } from '@resumable/execution';
import { ExecutorRegistry, builtinExecutors } from '@resumable/engine';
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

const APPROVAL_DEFINITION = {
  schemaVersion: '1',
  nodes: [
    {
      id: 'approval',
      type: 'human_approval',
      outputs: ['approvalId', 'decision', 'decidedBy', 'decidedAt', 'reason'],
      config: { instructions: 'Review this change', reason: 'Human approval required' },
    },
  ],
};

const UNKNOWN_DEFINITION = {
  schemaVersion: '1',
  nodes: [
    {
      id: 'tool',
      type: 'tool',
      outputs: ['value'],
      config: { tool: '__simulate__', parameters: { mode: 'unknown_outcome' } },
    },
  ],
};

async function createWorkflowVersion(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
  definition: unknown,
): Promise<string> {
  const workflowResponse = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/workflows`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify({ name: `Approval workflow ${Date.now()}-${Math.random()}` }),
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
  expect(versionResponse.status).toBe(201);
  return workflow.id;
}

async function startRun(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
  workflowId: string,
): Promise<string> {
  const response = await fetch(
    `${baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflowId}/runs`,
    {
      method: 'POST',
      headers: jsonHeaders(session),
      body: JSON.stringify({ input: {} }),
    },
  );
  expect(response.status).toBe(201);
  const body = (await response.json()) as { run: { id: string } };
  return body.run.id;
}

async function executeUntilIdle(app: TestApplication['app'], runId: string): Promise<void> {
  const database = app.get<DatabaseClient>(DATABASE_CLIENT);
  const store = new ExecutionStore(database);
  const runner = new TaskRunner(store, { registry: new ExecutorRegistry(builtinExecutors) });
  for (let index = 0; index < 10; index += 1) {
    const record = await runner.claimAndExecute('approval-http-worker', 30_000, runId);
    if (!record) return;
  }
  throw new Error('Run did not become idle');
}

describe('human approvals and operator resolution API', () => {
  let testApplication: TestApplication;

  beforeAll(async () => {
    testApplication = await startTestApplication();
  });

  afterAll(async () => {
    if (testApplication) await testApplication.app.close();
  });

  async function createApproval(workspaceId: string, session: TestSession): Promise<string> {
    const workflowId = await createWorkflowVersion(
      testApplication.baseUrl,
      session,
      workspaceId,
      APPROVAL_DEFINITION,
    );
    const runId = await startRun(testApplication.baseUrl, session, workspaceId, workflowId);
    await executeUntilIdle(testApplication.app, runId);
    const list = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/approvals?status=pending`,
      { headers: sessionHeaders(session) },
    );
    expect(list.status).toBe(200);
    const approvals = (await list.json()) as Array<{ id: string; runId: string }>;
    const approval = approvals.find((entry) => entry.runId === runId);
    if (!approval) throw new Error('Approval not found');
    return approval.id;
  }

  it('decides approvals idempotently with member access and workspace isolation', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Approval API');
    const workspaceId = workspace.body['id'] as string;
    const memberResult = await register(testApplication.baseUrl);
    const member = memberResult.session!;
    const addMember = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ email: member.user.email, role: 'member' }),
      },
    );
    expect(addMember.status).toBe(201);

    const approvalId = await createApproval(workspaceId, owner);
    const body = {
      decision: 'approve',
      reason: 'Reviewed by a workspace member.',
      idempotencyKey: 'approval-decision-1',
    };
    const decided = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/approvals/${approvalId}/decision`,
      { method: 'POST', headers: jsonHeaders(member), body: JSON.stringify(body) },
    );
    expect(decided.status).toBe(200);
    const decidedBody = (await decided.json()) as { status: string; decidedBy: string };
    expect(decidedBody).toMatchObject({ status: 'approved', decidedBy: member.user.id });
    const duplicate = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/approvals/${approvalId}/decision`,
      { method: 'POST', headers: jsonHeaders(member), body: JSON.stringify(body) },
    );
    expect(duplicate.status).toBe(200);
    const conflicting = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/approvals/${approvalId}/decision`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ ...body, decision: 'reject', idempotencyKey: 'other-key' }),
      },
    );
    expect(conflicting.status).toBe(409);
    const conflictingKey = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/approvals/${approvalId}/decision`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ ...body, decision: 'reject' }),
      },
    );
    expect(conflictingKey.status).toBe(409);

    const other = (await register(testApplication.baseUrl)).session!;
    const otherWorkspace = await createWorkspace(testApplication.baseUrl, other, 'Other approval');
    const otherWorkspaceId = otherWorkspace.body['id'] as string;
    const crossWorkspace = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${otherWorkspaceId}/approvals/${approvalId}`,
      { headers: sessionHeaders(other) },
    );
    expect(crossWorkspace.status).toBe(404);
  });

  it('enforces approval API-key scopes', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Approval scopes');
    const workspaceId = workspace.body['id'] as string;
    const approvalId = await createApproval(workspaceId, owner);

    const readKeyResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ name: 'approval reader', scopes: ['approvals:read'] }),
      },
    );
    expect(readKeyResponse.status).toBe(201);
    const readKey = (await readKeyResponse.json()) as { secret: string };
    const readList = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/approvals`,
      { headers: apiKeyHeaders(readKey.secret) },
    );
    expect(readList.status).toBe(200);
    const deniedDecision = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/approvals/${approvalId}/decision`,
      {
        method: 'POST',
        headers: apiKeyHeaders(readKey.secret),
        body: JSON.stringify({
          decision: 'approve',
          reason: 'attempt',
          idempotencyKey: 'scope-denied',
        }),
      },
    );
    expect(deniedDecision.status).toBe(403);

    const writeKeyResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/api-keys`,
      {
        method: 'POST',
        headers: jsonHeaders(owner),
        body: JSON.stringify({ name: 'approval writer', scopes: ['approvals:write'] }),
      },
    );
    expect(writeKeyResponse.status).toBe(201);
    const writeKey = (await writeKeyResponse.json()) as { secret: string };
    const accepted = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/approvals/${approvalId}/decision`,
      {
        method: 'POST',
        headers: apiKeyHeaders(writeKey.secret),
        body: JSON.stringify({
          decision: 'approve',
          reason: 'api key approval',
          idempotencyKey: 'scope-allowed',
        }),
      },
    );
    expect(accepted.status).toBe(200);
  });

  it('restricts operator resolution to owners and preserves evidence', async () => {
    const owner = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, owner, 'Resolution API');
    const workspaceId = workspace.body['id'] as string;
    const member = (await register(testApplication.baseUrl)).session!;
    await fetch(`${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members`, {
      method: 'POST',
      headers: jsonHeaders(owner),
      body: JSON.stringify({ email: member.user.email, role: 'member' }),
    });

    const workflowId = await createWorkflowVersion(
      testApplication.baseUrl,
      owner,
      workspaceId,
      UNKNOWN_DEFINITION,
    );
    const runId = await startRun(testApplication.baseUrl, owner, workspaceId, workflowId);
    await executeUntilIdle(testApplication.app, runId);
    const runResponse = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}`,
      { headers: sessionHeaders(owner) },
    );
    const run = (await runResponse.json()) as { status: string };
    expect(run.status).toBe('needs_attention');

    const denied = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/resolutions`,
      {
        method: 'POST',
        headers: jsonHeaders(member),
        body: JSON.stringify({
          action: 'terminate',
          reason: 'member attempt',
          idempotencyKey: 'member-resolution',
        }),
      },
    );
    expect(denied.status).toBe(403);

    const payload = {
      action: 'terminate',
      reason: 'External verification confirmed no charge.',
      evidence: { ticket: 'OPS-42' },
      idempotencyKey: 'owner-resolution',
    };
    const accepted = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/resolutions`,
      { method: 'POST', headers: jsonHeaders(owner), body: JSON.stringify(payload) },
    );
    expect(accepted.status).toBe(201);
    const resolution = (await accepted.json()) as { id: string; resolutionType: string };
    expect(resolution.resolutionType).toBe('terminate');
    const duplicate = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/resolutions`,
      { method: 'POST', headers: jsonHeaders(owner), body: JSON.stringify(payload) },
    );
    expect(duplicate.status).toBe(201);
    expect(((await duplicate.json()) as { id: string }).id).toBe(resolution.id);
    const listed = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/resolutions`,
      { headers: sessionHeaders(owner) },
    );
    expect(listed.status).toBe(200);
    expect((await listed.json()) as unknown[]).toHaveLength(1);
  });
});
