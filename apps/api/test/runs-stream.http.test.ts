import { get, type IncomingMessage } from 'node:http';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import type { DatabaseClient } from '@resumable/database';
import { ExecutionStore, TaskRunner } from '@resumable/execution';
import { ExecutorRegistry, builtinExecutors } from '@resumable/engine';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';
import {
  createWorkspace,
  jsonHeaders,
  register,
  sessionHeaders,
  type TestSession,
} from './helpers/auth-client.js';
import { DATABASE_CLIENT } from '../src/database/database.constants.js';

const SIMPLE = {
  schemaVersion: '1',
  nodes: [{ id: 'step', type: 'transform', outputs: ['value'], config: {} }],
};

async function createWorkflowVersion(
  baseUrl: string,
  session: TestSession,
  workspaceId: string,
): Promise<string> {
  const workflowResponse = await fetch(`${baseUrl}/api/v1/workspaces/${workspaceId}/workflows`, {
    method: 'POST',
    headers: jsonHeaders(session),
    body: JSON.stringify({ name: `Stream workflow ${Date.now()}` }),
  });
  const workflow = (await workflowResponse.json()) as { id: string };
  expect(workflowResponse.status).toBe(201);
  const versionResponse = await fetch(
    `${baseUrl}/api/v1/workspaces/${workspaceId}/workflows/${workflow.id}/versions`,
    {
      method: 'POST',
      headers: jsonHeaders(session),
      body: JSON.stringify({ definition: SIMPLE }),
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
  return ((await response.json()) as { run: { id: string } }).run.id;
}

interface SseMessage {
  event: string;
  id?: string;
  data: unknown;
}

async function readUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (messages: SseMessage[]) => boolean,
  timeoutMs = 12_000,
): Promise<SseMessage[]> {
  const decoder = new TextDecoder();
  const messages: SseMessage[] = [];
  let buffer = '';
  const deadline = Date.now() + timeoutMs;
  let pending: ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']> | undefined;
  while (Date.now() < deadline) {
    pending ??= reader.read();
    const outcome = await Promise.race([
      pending.then((result) => ({ kind: 'read' as const, result })),
      new Promise<{ kind: 'timeout' }>((resolve) =>
        setTimeout(() => resolve({ kind: 'timeout' }), Math.min(deadline - Date.now(), 1_000)),
      ),
    ]);
    if (outcome.kind === 'timeout') {
      if (predicate(messages)) return messages;
      continue;
    }
    pending = undefined;
    const result = outcome.result;
    if (result.done) {
      if (predicate(messages)) return messages;
      break;
    }
    buffer += decoder.decode(result.value, { stream: true });
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const chunk = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (!chunk.startsWith(':')) {
        let event = 'message';
        let id: string | undefined;
        let data = '';
        for (const line of chunk.split('\n')) {
          if (line.startsWith('event: ')) event = line.slice(7);
          else if (line.startsWith('id: ')) id = line.slice(4);
          else if (line.startsWith('data: ')) data += line.slice(6);
        }
        if (data) messages.push({ event, ...(id ? { id } : {}), data: JSON.parse(data) });
      }
      boundary = buffer.indexOf('\n\n');
    }
    if (predicate(messages)) return messages;
  }
  throw new Error(`SSE predicate not met: ${JSON.stringify(messages)}`);
}

describe('execution SSE stream', () => {
  let testApplication: TestApplication;

  beforeAll(async () => {
    testApplication = await startTestApplication(undefined, {
      corsOrigins: ['https://resumable.example'],
    });
  });

  afterAll(async () => {
    if (testApplication) await testApplication.app.close();
  });

  it('streams a race-free snapshot, ordered events, and reconnect cursor', async () => {
    const session = (await register(testApplication.baseUrl)).session!;
    const workspace = await createWorkspace(testApplication.baseUrl, session, 'Stream API');
    const workspaceId = workspace.body['id'] as string;
    const workflowId = await createWorkflowVersion(testApplication.baseUrl, session, workspaceId);
    const runId = await startRun(testApplication.baseUrl, session, workspaceId, workflowId);

    const controller = new AbortController();
    const response = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/stream?after=0`,
      {
        headers: { ...sessionHeaders(session, false), origin: 'https://resumable.example' },
        signal: controller.signal,
      },
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('x-request-id')).toBeTruthy();
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBe('https://resumable.example');
    const reader = response.body!.getReader();
    const initial = await readUntil(reader, (messages) =>
      messages.some((m) => m.event === 'snapshot'),
    );
    expect(initial.find((m) => m.event === 'snapshot')?.data).toMatchObject({
      run: { id: runId },
      tasks: expect.any(Array),
    });

    const database = testApplication.app.get<DatabaseClient>(DATABASE_CLIENT);
    const store = new ExecutionStore(database);
    const runner = new TaskRunner(store, { registry: new ExecutorRegistry(builtinExecutors) });
    await runner.claimAndExecute('stream-worker', 30_000, runId);

    const updated = await readUntil(reader, (messages) =>
      messages.some(
        (message) =>
          message.event === 'snapshot' &&
          (message.data as { run?: { status?: string } }).run?.status === 'succeeded',
      ),
    );
    const events = updated.filter((message) => message.event === 'execution');
    expect(events.length).toBeGreaterThan(0);
    const ids = events.map((message) => BigInt(message.id ?? '0'));
    for (let index = 1; index < ids.length; index += 1) {
      expect(ids[index]! > ids[index - 1]!).toBe(true);
    }
    controller.abort();
    await reader.cancel().catch(() => undefined);

    const lastEventId = String(ids.at(-1));
    const reconnectController = new AbortController();
    const reconnect = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/stream?after=${lastEventId}`,
      { headers: sessionHeaders(session, false), signal: reconnectController.signal },
    );
    const reconnectReader = reconnect.body!.getReader();
    const replay = await readUntil(reconnectReader, (messages) =>
      messages.some((m) => m.event === 'snapshot'),
    );
    expect(replay.filter((message) => message.event === 'execution')).toEqual([]);
    reconnectController.abort();
    await reconnectReader.cancel().catch(() => undefined);

    const other = (await register(testApplication.baseUrl)).session!;
    const otherWorkspace = await createWorkspace(testApplication.baseUrl, other, 'Other stream');
    const denied = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${otherWorkspace.body['id']}/runs/${runId}/stream`,
      { headers: sessionHeaders(other, false) },
    );
    expect(denied.status).toBe(404);

    const overflow = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/stream?after=9223372036854775808`,
      { headers: sessionHeaders(session, false) },
    );
    expect(overflow.status).toBe(400);

    const expiringMember = (await register(testApplication.baseUrl)).session!;
    const removedMember = (await register(testApplication.baseUrl)).session!;
    for (const member of [expiringMember, removedMember]) {
      const added = await fetch(
        `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/members`,
        {
          method: 'POST',
          headers: jsonHeaders(session),
          body: JSON.stringify({ email: member.user.email, role: 'member' }),
        },
      );
      expect(added.status).toBe(201);
    }

    const revokeController = new AbortController();
    const revokeStream = await fetch(
      `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/stream?after=${lastEventId}`,
      { headers: sessionHeaders(session, false), signal: revokeController.signal },
    );
    const revokeReader = revokeStream.body!.getReader();
    try {
      await readUntil(revokeReader, (messages) => messages.some((m) => m.event === 'snapshot'));
      const logout = await fetch(`${testApplication.baseUrl}/api/v1/auth/logout`, {
        method: 'POST',
        headers: sessionHeaders(session),
      });
      expect(logout.status).toBe(204);
      const revoked = await readUntil(
        revokeReader,
        (messages) => messages.some((m) => m.event === 'error'),
        20_000,
      );
      expect(revoked.find((message) => message.event === 'error')?.data).toMatchObject({
        code: 'authentication_revoked',
      });
    } finally {
      revokeController.abort();
      await revokeReader.cancel().catch(() => undefined);
    }

    const expectRevocation = async (
      member: TestSession,
      revoke: () => Promise<unknown>,
      code: 'authentication_revoked' | 'authorization_revoked',
    ) => {
      const controller = new AbortController();
      const stream = await fetch(
        `${testApplication.baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/stream?after=${lastEventId}`,
        { headers: sessionHeaders(member, false), signal: controller.signal },
      );
      const reader = stream.body!.getReader();
      try {
        await readUntil(reader, (messages) => messages.some((m) => m.event === 'snapshot'));
        await revoke();
        const messages = await readUntil(
          reader,
          (entries) => entries.some((entry) => entry.event === 'error'),
          20_000,
        );
        expect(messages.find((message) => message.event === 'error')?.data).toMatchObject({ code });
      } finally {
        controller.abort();
        await reader.cancel().catch(() => undefined);
      }
    };

    await expectRevocation(
      expiringMember,
      async () => {
        await database.db
          .updateTable('auth_sessions')
          .set({ expires_at: sql`clock_timestamp() - interval '1 second'` })
          .where('user_id', '=', expiringMember.user.id)
          .execute();
      },
      'authentication_revoked',
    );

    await expectRevocation(
      removedMember,
      async () => {
        await database.db
          .deleteFrom('workspace_memberships')
          .where('workspace_id', '=', workspaceId)
          .where('user_id', '=', removedMember.user.id)
          .execute();
      },
      'authorization_revoked',
    );
  });

  it('bounds concurrent opens and releases the workspace slots on disconnect', async () => {
    const { baseUrl } = testApplication;
    const session = (await register(baseUrl)).session!;
    const workspace = await createWorkspace(baseUrl, session, 'Stream admission');
    const workspaceId = workspace.body['id'] as string;
    const workflowId = await createWorkflowVersion(baseUrl, session, workspaceId);
    const runId = await startRun(baseUrl, session, workspaceId, workflowId);
    const url = `${baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/stream`;
    const headers = sessionHeaders(session, false);
    const signal = new AbortController();
    const responses = await Promise.all(
      Array.from({ length: 24 }, () => fetch(url, { headers, signal: signal.signal })),
    );
    try {
      expect(responses.filter((response) => response.status === 200)).toHaveLength(20);
      expect(responses.filter((response) => response.status === 429)).toHaveLength(4);
    } finally {
      signal.abort();
      await Promise.all(responses.map((response) => response.body?.cancel().catch(() => {})));
    }
    await expect
      .poll(async () => {
        const response = await fetch(url, { headers });
        await response.body?.cancel();
        return response.status;
      })
      .toBe(200);
  });

  it('emits opt-in aggregate metrics while an authenticated stream opens and closes', async () => {
    expect(testApplication.app.getHttpAdapter().getInstance().operationalMetrics).toBeUndefined();
    let logs = '';
    const loggerStream = new PassThrough();
    loggerStream.on('data', (chunk: Buffer) => {
      logs += chunk.toString('utf8');
    });
    const records = (): unknown[] =>
      logs
        .split('\n')
        .filter((line) => line.includes('"event":"operational_metrics"'))
        .map((line) => JSON.parse(line) as unknown);
    const observed = await startTestApplication(undefined, {
      loggerStream,
      loggerLevel: 'info',
      operationalMetricsIntervalMs: 1_000,
    });
    const { baseUrl } = observed;
    const controller = new AbortController();
    try {
      const session = (await register(baseUrl)).session!;
      const workspace = await createWorkspace(baseUrl, session, 'Metrics scope');
      const workspaceId = workspace.body['id'] as string;
      const workflowId = await createWorkflowVersion(baseUrl, session, workspaceId);
      const runId = await startRun(baseUrl, session, workspaceId, workflowId);
      const missing = await fetch(`${baseUrl}/metrics?key=metric-redaction-sentinel`);
      expect(missing.status).toBe(404);
      await missing.text();
      const stream = await new Promise<IncomingMessage>((resolve, reject) => {
        const request = get(
          `${baseUrl}/api/v1/workspaces/${workspaceId}/runs/${runId}/stream`,
          { headers: sessionHeaders(session, false), signal: controller.signal, agent: false },
          resolve,
        );
        request.once('error', reject);
      });
      expect(stream.statusCode).toBe(200);
      expect(stream.headers['content-type']).toBe('text/event-stream; charset=utf-8');
      await expect
        .poll(() => records().at(-1), { timeout: 5_000 })
        .toMatchObject({
          schemaVersion: 1,
          process: 'api',
          counters: { streamOpened: 1, httpClientErrors: 1 },
          gauges: { activeStreams: 1 },
          latency: { httpRequest: { count: 6 } },
          postgresPool: { max: expect.any(Number), waiting: expect.any(Number) },
          queue: {
            claimableTasks: expect.any(Number),
            oldestClaimableTaskAgeMs: expect.any(Number),
          },
        });
      stream.destroy();
      await expect
        .poll(() => records().at(-1), { timeout: 3_000 })
        .toMatchObject({
          counters: { streamClosed: 1 },
          gauges: { activeStreams: 0 },
        });
      const serialized = JSON.stringify(records());
      for (const secret of [
        workspaceId,
        runId,
        session.user.id,
        session.csrfToken,
        'metric-redaction-sentinel',
      ]) {
        expect(serialized).not.toContain(secret);
      }
    } finally {
      controller.abort();
      await observed.app.close();
    }
  });
});
