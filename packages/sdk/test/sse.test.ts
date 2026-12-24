import { describe, expect, it } from 'vitest';
import {
  ResumableApiError,
  ResumableProtocolError,
  ResumableStreamAuthorizationError,
  createClient,
} from '../src/index.js';
import { beginSse, startTestServer } from './helpers/http.js';

function snapshot(status: string, lastEventId: string) {
  return {
    run: {
      id: '00000000-0000-4000-8000-000000000001',
      workspaceId: '00000000-0000-4000-8000-000000000002',
      workflowId: '00000000-0000-4000-8000-000000000003',
      workflowVersionId: '00000000-0000-4000-8000-000000000004',
      workflowVersion: 1,
      status,
      input: {},
      output: null,
      error: null,
      createdAt: '2026-12-09T00:00:00.000Z',
      startedAt: '2026-12-09T00:00:01.000Z',
      finishedAt: null,
      cancelRequestedAt: null,
    },
    tasks: [],
    budget: {
      runId: '00000000-0000-4000-8000-000000000001',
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
      createdAt: '2026-12-09T00:00:00.000Z',
      updatedAt: '2026-12-09T00:00:00.000Z',
    },
    approvals: [],
    lastEventId,
    generatedAt: '2026-12-09T00:00:02.000Z',
  };
}

function execution(id: string) {
  return {
    id,
    workspaceId: '00000000-0000-4000-8000-000000000002',
    runId: '00000000-0000-4000-8000-000000000001',
    taskId: null,
    attemptId: null,
    type: 'task_ready',
    payload: {},
    createdAt: '2026-12-09T00:00:02.000Z',
  };
}

function writeEvent(
  response: Parameters<typeof beginSse>[0],
  event: string,
  data: unknown,
  id?: string,
): void {
  response.write(
    `${id === undefined ? '' : `id: ${id}\n`}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
  );
}

describe('Resumable SDK SSE stream', () => {
  it('reconnects with the durable cursor and stops on terminal state', async () => {
    const server = await startTestServer((request, response) => {
      beginSse(response);
      if (request.url?.includes('after=0')) {
        writeEvent(response, 'snapshot', snapshot('running', '6'));
        writeEvent(response, 'execution', execution('5'), '5');
        response.end();
        return;
      }
      expect(request.url).toContain('after=5');
      expect(request.headers['last-event-id']).toBe('5');
      writeEvent(response, 'snapshot', snapshot('running', '6'));
      writeEvent(response, 'execution', execution('5'), '5');
      writeEvent(response, 'execution', execution('6'), '6');
      writeEvent(response, 'snapshot', snapshot('succeeded', '6'));
      response.end();
    });
    try {
      const client = createClient({
        baseUrl: server.baseUrl,
        apiKey: 'df_stream',
        workspaceId: '00000000-0000-4000-8000-000000000002',
      });
      const snapshots: string[] = [];
      const events: string[] = [];
      const reconnects: number[] = [];
      const result = await client.streamRun('00000000-0000-4000-8000-000000000001', {
        reconnect: { maxAttempts: 2, baseDelayMs: 5, maxDelayMs: 5 },
        onSnapshot: (value) => snapshots.push(value.run.status),
        onEvent: (value) => events.push(value.id),
        onReconnect: (attempt) => reconnects.push(attempt),
      });
      expect(result.reason).toBe('terminal');
      expect(result.lastEventId).toBe('6');
      expect(snapshots).toEqual(['running', 'running', 'succeeded']);
      expect(events).toEqual(['5', '6']);
      expect(reconnects).toEqual([1]);
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('bounds incomplete and multiline SSE frames', async () => {
    const server = await startTestServer((request, response) => {
      beginSse(response);
      if (request.url.includes('after=0')) response.write(`data: ${'a'.repeat(512)}`);
      else response.write(`data: ${'a'.repeat(80)}\ndata: ${'b'.repeat(80)}\n\n`);
    });
    try {
      const client = createClient({ baseUrl: server.baseUrl, workspaceId: 'workspace' });
      for (const after of ['0', '1']) {
        await expect(client.streamRun('run', { after, maxFrameBytes: 128 })).rejects.toBeInstanceOf(
          ResumableProtocolError,
        );
      }
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('bounds SSE HTTP error bodies and times out an HTTP error that stops sending', async () => {
    const server = await startTestServer((request, response) => {
      response.writeHead(request.url.includes('after=0') ? 401 : 403);
      response.write('a'.repeat(request.url.includes('after=0') ? 512 : 16));
    });
    try {
      const client = createClient({
        baseUrl: server.baseUrl,
        workspaceId: 'workspace',
        maxResponseBytes: 128,
      });
      await expect(client.streamRun('run')).rejects.toBeInstanceOf(ResumableProtocolError);
      await expect(
        client.streamRun('run', { after: '1', connectTimeoutMs: 150 }),
      ).rejects.toMatchObject({
        name: ResumableApiError.name,
        status: 403,
      });
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('reconnects an idle stream with the last delivered event cursor', async () => {
    const server = await startTestServer((request, response) => {
      beginSse(response);
      if (request.url.includes('after=0')) {
        writeEvent(response, 'execution', execution('5'), '5');
      } else {
        expect(request.headers['last-event-id']).toBe('5');
        writeEvent(response, 'snapshot', snapshot('succeeded', '5'));
        response.end();
      }
    });
    try {
      const client = createClient({ baseUrl: server.baseUrl, workspaceId: 'workspace' });
      await expect(
        client.streamRun('run', {
          idleTimeoutMs: 100,
          reconnect: { maxAttempts: 1, baseDelayMs: 0 },
        }),
      ).resolves.toMatchObject({ reason: 'terminal', lastEventId: '5' });
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('does not reconnect on authentication revocation', async () => {
    const server = await startTestServer((_request, response) => {
      beginSse(response);
      writeEvent(response, 'snapshot', snapshot('running', '0'));
      writeEvent(response, 'error', { code: 'authentication_revoked' });
      response.end();
    });
    try {
      const client = createClient({
        baseUrl: server.baseUrl,
        apiKey: 'df_stream',
        workspaceId: '00000000-0000-4000-8000-000000000002',
      });
      await expect(
        client.streamRun('00000000-0000-4000-8000-000000000001', {
          reconnect: { maxAttempts: 3, baseDelayMs: 5 },
        }),
      ).rejects.toBeInstanceOf(ResumableStreamAuthorizationError);
      expect(server.requests).toHaveLength(1);
    } finally {
      await server.close();
    }
  });

  it('reports exhausted reconnect attempts', async () => {
    const server = await startTestServer((_request, response) => {
      beginSse(response);
      response.end();
    });
    try {
      const client = createClient({
        baseUrl: server.baseUrl,
        apiKey: 'df_stream',
        workspaceId: '00000000-0000-4000-8000-000000000002',
      });
      await expect(
        client.streamRun('00000000-0000-4000-8000-000000000001', {
          reconnect: { maxAttempts: 1, baseDelayMs: 2, maxDelayMs: 2 },
        }),
      ).rejects.toMatchObject({ code: 'stream_reconnect_exhausted' });
      expect(server.requests).toHaveLength(2);
    } finally {
      await server.close();
    }
  });
});
