import { describe, expect, it } from 'vitest';
import {
  ResumableAbortError,
  ResumableApiError,
  ResumableConfigurationError,
  ResumableNetworkError,
  ResumableProtocolError,
  ResumableTimeoutError,
  createClient,
} from '../src/index.js';
import { sendJson, startTestServer } from './helpers/http.js';

describe('Resumable SDK transport', () => {
  it('validates transport and loopback policy', () => {
    expect(() => createClient({ baseUrl: 'http://example.com/api/v1', apiKey: 'df_test' })).toThrow(
      ResumableConfigurationError,
    );
    expect(() =>
      createClient({ baseUrl: 'https://user:pass@example.com/api/v1', apiKey: 'df_test' }),
    ).toThrow(ResumableConfigurationError);
    expect(() =>
      createClient({ baseUrl: 'https://example.com/api/v1?debug=1', apiKey: 'df_test' }),
    ).toThrow(ResumableConfigurationError);
    expect(() => createClient({ baseUrl: 'ftp://127.0.0.1/api/v1' })).toThrow(
      ResumableConfigurationError,
    );
    expect(() => createClient({ apiKey: '   ' })).toThrow(ResumableConfigurationError);
    expect(createClient({ apiKey: 'df_test' }).baseUrl).toBe('http://127.0.0.1:4000/api/v1');
  });

  it('sends bearer auth, accepts workspace selection, and captures request IDs', async () => {
    const server = await startTestServer((_request, response) => {
      sendJson(response, 200, { status: 'ok' }, { 'x-request-id': 'req-123' });
    });
    try {
      const client = createClient({
        baseUrl: server.baseUrl,
        apiKey: 'df_secret',
        workspaceId: 'ws',
      });
      await expect(client.healthLive()).resolves.toEqual({ status: 'ok' });
      expect(client.lastRequestId).toBe('req-123');
      expect(client.requireWorkspace()).toBe('ws');
      expect(client.withWorkspace('ws-2').workspaceId).toBe('ws-2');
      const request = server.requests[0]!;
      expect(request.url).toBe('/api/v1/health/live');
      expect(request.headers['authorization']).toBe('Bearer df_secret');
      expect(request.headers['user-agent']).toMatch(/^resumable-sdk\//);
    } finally {
      await server.close();
    }
  });

  it('maps structured API errors and preserves request IDs without credentials', async () => {
    const server = await startTestServer((_request, response) => {
      sendJson(
        response,
        409,
        {
          statusCode: 409,
          code: 'HTTP_409',
          message: 'Idempotency key was used with a different request.',
          requestId: 'req-409',
        },
        { 'x-request-id': 'req-409' },
      );
    });
    try {
      const client = createClient({
        baseUrl: server.baseUrl,
        apiKey: 'df_do_not_print',
        workspaceId: 'ws',
      });
      const error = await client
        .startRun('00000000-0000-4000-8000-000000000000', {
          input: {},
          idempotencyKey: 'key',
        })
        .catch((value: unknown) => value);
      expect(error).toBeInstanceOf(ResumableApiError);
      const apiError = error as ResumableApiError;
      expect(apiError.status).toBe(409);
      expect(apiError.code).toBe('HTTP_409');
      expect(apiError.requestId).toBe('req-409');
      expect(apiError.message).toContain('Idempotency key');
      expect(JSON.stringify(apiError.details)).not.toContain('df_do_not_print');
    } finally {
      await server.close();
    }
  });

  it('times out, aborts, and refuses oversized responses', async () => {
    const slow = await startTestServer((_request, response) => {
      setTimeout(() => {
        if (!response.destroyed) sendJson(response, 200, { status: 'ok' });
      }, 150);
    });
    try {
      const client = createClient({ baseUrl: slow.baseUrl, timeoutMs: 20 });
      await expect(client.healthLive()).rejects.toBeInstanceOf(ResumableTimeoutError);
    } finally {
      await slow.close();
    }

    const stalledBody = await startTestServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"status":');
    });
    try {
      const client = createClient({ baseUrl: stalledBody.baseUrl, timeoutMs: 30 });
      await expect(client.healthLive()).rejects.toBeInstanceOf(ResumableTimeoutError);
    } finally {
      await stalledBody.close();
    }

    const hanging = await startTestServer(() => {
      // Hold the response open.
    });
    try {
      const client = createClient({ baseUrl: hanging.baseUrl, timeoutMs: 5_000 });
      const controller = new AbortController();
      const pending = client.healthLive();
      controller.abort();
      await expect(
        client.request('/health/live', { signal: controller.signal }),
      ).rejects.toBeInstanceOf(ResumableAbortError);
      pending.catch(() => undefined);
    } finally {
      await hanging.close();
    }

    const oversized = await startTestServer((_request, response) => {
      response.writeHead(200, {
        'content-type': 'application/json',
        'content-length': '9000000',
      });
      response.end('{}');
    });
    try {
      const client = createClient({ baseUrl: oversized.baseUrl, maxResponseBytes: 1024 });
      await expect(client.healthLive()).rejects.toBeInstanceOf(ResumableProtocolError);
    } finally {
      await oversized.close();
    }
  });

  it('rejects redirects without forwarding credentials and does not retry mutations', async () => {
    const target = await startTestServer((_request, response) => {
      sendJson(response, 200, { redirected: true });
    });
    const redirect = await startTestServer((_request, response) => {
      response.writeHead(302, { location: `${target.baseUrl}/health/live` });
      response.end();
    });
    try {
      const client = createClient({ baseUrl: redirect.baseUrl, apiKey: 'df_secret' });
      await expect(client.healthLive()).rejects.toBeInstanceOf(ResumableNetworkError);
      expect(target.requests).toHaveLength(0);
    } finally {
      await redirect.close();
      await target.close();
    }

    const failing = await startTestServer((_request, response) => {
      sendJson(response, 500, { statusCode: 500, message: 'unavailable' });
    });
    try {
      const client = createClient({
        baseUrl: failing.baseUrl,
        apiKey: 'df_secret',
        workspaceId: '00000000-0000-4000-8000-000000000001',
      });
      await expect(client.createWorkflow({ name: 'No retry' })).rejects.toBeInstanceOf(
        ResumableApiError,
      );
      expect(failing.requests).toHaveLength(1);
    } finally {
      await failing.close();
    }
  });
});
