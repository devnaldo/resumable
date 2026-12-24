import { afterEach, describe, expect, it } from 'vitest';
import { LlmProviderError } from '../src/errors.js';
import { OpenAiCompatibleProvider } from '../src/adapters/openai.js';
import { MockHttpServer } from './helpers/http-server.js';

const servers: MockHttpServer[] = [];

async function server(): Promise<MockHttpServer> {
  const instance = new MockHttpServer();
  await instance.start();
  servers.push(instance);
  return instance;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((instance) => instance.close()));
});

describe('OpenAI-compatible provider', () => {
  it('normalizes text, usage, request id, and the outgoing request', async () => {
    const http = await server();
    http.enqueue({
      status: 200,
      body: {
        id: 'resp_123',
        model: 'gpt-mock',
        choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      },
    });
    const provider = new OpenAiCompatibleProvider({
      apiKey: 'sk-test-secret',
      baseUrl: `${http.url}/v1`,
    });
    const result = await provider.complete(
      {
        model: 'gpt-mock',
        messages: [
          { role: 'system', content: 'be concise' },
          { role: 'user', content: 'hi' },
        ],
        temperature: 0.2,
        maxOutputTokens: 20,
      },
      { requestId: 'client-request-1' },
    );
    expect(http.requests[0]?.url).toBe('/v1/chat/completions');
    expect(http.requests[0]?.headers.authorization).toBe('Bearer sk-test-secret');
    expect(http.requests[0]?.headers['x-client-request-id']).toBe('client-request-1');
    const body = JSON.parse(http.requests[0]!.body) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: 'gpt-mock',
      stream: false,
      temperature: 0.2,
      max_completion_tokens: 20,
      messages: [
        { role: 'system', content: 'be concise' },
        { role: 'user', content: 'hi' },
      ],
    });
    expect(result).toMatchObject({
      provider: 'openai',
      model: 'gpt-mock',
      providerRequestId: 'resp_123',
      text: 'hello',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 3, outputTokens: 2, totalTokens: 5, reported: true },
    });
    expect(JSON.stringify(result)).not.toContain('sk-test-secret');
  });

  it('normalizes tool calls and structured-output request fields', async () => {
    const http = await server();
    http.enqueue({
      status: 200,
      body: {
        id: 'resp_tool',
        model: 'gpt-mock',
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: 'call_1',
                  type: 'function',
                  function: { name: 'calculator', arguments: '{"expression":"2+2"}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 },
      },
    });
    const provider = new OpenAiCompatibleProvider({
      apiKey: 'sk-test-secret',
      baseUrl: `${http.url}/v1`,
    });
    const result = await provider.complete(
      {
        model: 'gpt-mock',
        messages: [{ role: 'user', content: 'calculate' }],
        tools: [
          {
            name: 'calculator',
            description: 'Calculate',
            parameters: { type: 'object', properties: { expression: { type: 'string' } } },
          },
        ],
        toolChoice: { name: 'calculator' },
        responseFormat: {
          type: 'json_schema',
          name: 'answer',
          schema: { type: 'object', properties: { result: { type: 'number' } } },
        },
      },
      {},
    );
    const body = JSON.parse(http.requests[0]!.body) as Record<string, unknown>;
    expect(body['tools']).toEqual([
      {
        type: 'function',
        function: {
          name: 'calculator',
          description: 'Calculate',
          parameters: { type: 'object', properties: { expression: { type: 'string' } } },
        },
      },
    ]);
    expect(body['tool_choice']).toEqual({ type: 'function', function: { name: 'calculator' } });
    expect(body['response_format']).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'answer',
        schema: { type: 'object', properties: { result: { type: 'number' } } },
      },
    });
    expect(result.toolCalls).toEqual([
      { id: 'call_1', name: 'calculator', arguments: { expression: '2+2' } },
    ]);
    expect(result.finishReason).toBe('tool_calls');
  });

  it('maps authentication, rate-limit, and server failures without leaking the key', async () => {
    const http = await server();
    const provider = new OpenAiCompatibleProvider({
      apiKey: 'sk-test-secret',
      baseUrl: `${http.url}/v1`,
    });
    http.enqueue({ status: 401, body: { error: { code: 'invalid_api_key', message: 'bad key' } } });
    await expect(
      provider.complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {}),
    ).rejects.toMatchObject({
      kind: 'authentication',
      retryable: false,
      ambiguous: false,
      statusCode: 401,
    });

    http.enqueue({
      status: 429,
      headers: { 'retry-after': '2', 'x-request-id': 'req-429' },
      body: { error: { code: 'rate_limit_exceeded' } },
    });
    const rateLimit = await provider
      .complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {})
      .catch((error: unknown) => error as LlmProviderError);
    expect(rateLimit).toMatchObject({
      kind: 'rate_limit',
      retryable: true,
      ambiguous: false,
      retryAfterMs: 2_000,
      requestId: 'req-429',
    });
    expect(JSON.stringify(rateLimit)).not.toContain('sk-test-secret');

    http.enqueue({ status: 503, body: { error: { code: 'overloaded' } } });
    await expect(
      provider.complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {}),
    ).rejects.toMatchObject({ kind: 'server', retryable: false, ambiguous: true });
  });

  it('classifies malformed, oversized, timeout, and aborted responses as ambiguous', async () => {
    const http = await server();
    const provider = new OpenAiCompatibleProvider({
      apiKey: 'sk-test-secret',
      baseUrl: `${http.url}/v1`,
      timeoutMs: 50,
      limits: {
        maxRequestBytes: 10_000,
        maxResponseBytes: 30,
        maxMessages: 10,
        maxTools: 5,
        maxToolArgumentBytes: 1_000,
        maxOutputTokens: 100,
      },
    });
    http.enqueue({ status: 200, body: '{"broken"' });
    await expect(
      provider.complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {}),
    ).rejects.toMatchObject({ kind: 'malformed_response', ambiguous: true });

    http.enqueue({ status: 200, body: { choices: [], padding: 'x'.repeat(100) } });
    await expect(
      provider.complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {}),
    ).rejects.toMatchObject({ kind: 'response_too_large', ambiguous: true });

    const slow = new OpenAiCompatibleProvider({
      apiKey: 'sk-test-secret',
      baseUrl: `${http.url}/v1`,
      timeoutMs: 20,
    });
    http.enqueue({
      status: 200,
      delayMs: 100,
      body: { choices: [{ message: { content: 'late' }, finish_reason: 'stop' }] },
    });
    await expect(
      slow.complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {}),
    ).rejects.toMatchObject({ kind: 'timeout', ambiguous: true });
  });

  it('classifies caller cancellation after dispatch as an ambiguous outcome', async () => {
    const http = await server();
    http.enqueue({
      status: 200,
      delayMs: 200,
      body: { choices: [{ message: { content: 'late' }, finish_reason: 'stop' }] },
    });
    const provider = new OpenAiCompatibleProvider({
      apiKey: 'sk-test-secret',
      baseUrl: `${http.url}/v1`,
    });
    const controller = new AbortController();
    const pending = provider.complete(
      { model: 'm', messages: [{ role: 'user', content: 'x' }] },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toMatchObject({
      kind: 'aborted',
      retryable: false,
      ambiguous: true,
    });
  });

  it('normalizes malformed provider usage into safe integers and totals', async () => {
    const http = await server();
    const provider = new OpenAiCompatibleProvider({
      apiKey: 'sk-test-secret',
      baseUrl: `${http.url}/v1`,
    });
    http.enqueue({
      status: 200,
      body: {
        choices: [{ message: { content: 'first' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 1 },
      },
    });
    const first = await provider.complete(
      { model: 'm', messages: [{ role: 'user', content: 'x' }] },
      {},
    );
    expect(first.usage).toEqual({
      inputTokens: 5,
      outputTokens: 7,
      totalTokens: 12,
      reported: true,
    });

    http.enqueue({
      status: 200,
      body: {
        choices: [{ message: { content: 'second' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: -5, completion_tokens: 'bad', total_tokens: 1e12 },
      },
    });
    const second = await provider.complete(
      { model: 'm', messages: [{ role: 'user', content: 'x' }] },
      {},
    );
    expect(second.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 2_000_000_000,
      reported: true,
      breakdownReported: false,
    });
  });

  it('rejects unsafe base URLs and never follows provider redirects with credentials', async () => {
    expect(
      () =>
        new OpenAiCompatibleProvider({
          apiKey: 'sk-test-secret',
          baseUrl: 'http://provider.example.com/v1',
        }),
    ).toThrow(/https except for loopback/i);
    expect(
      () =>
        new OpenAiCompatibleProvider({
          apiKey: 'sk-test-secret',
          baseUrl: 'https://user:pass@provider.example.com/v1',
        }),
    ).toThrow(/must not embed credentials/i);
    expect(
      () =>
        new OpenAiCompatibleProvider({
          apiKey: 'sk-test-secret',
          baseUrl: 'https://provider.example.com/v1?mode=unsafe',
        }),
    ).toThrow(/query or fragment/i);

    const http = await server();
    const provider = new OpenAiCompatibleProvider({
      apiKey: 'sk-test-secret',
      baseUrl: `${http.url}/v1`,
    });
    http.enqueue({
      status: 302,
      headers: { location: `${http.url}/stolen` },
      body: { error: { message: 'redirect' } },
    });
    await expect(
      provider.complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {}),
    ).rejects.toMatchObject({ kind: 'network', ambiguous: true });
    expect(http.requests).toHaveLength(1);
  });

  it('rejects oversized requests before sending them', async () => {
    const http = await server();
    const provider = new OpenAiCompatibleProvider({
      apiKey: 'sk-test-secret',
      baseUrl: `${http.url}/v1`,
      limits: {
        maxRequestBytes: 20,
        maxResponseBytes: 1_000,
        maxMessages: 10,
        maxTools: 5,
        maxToolArgumentBytes: 1_000,
        maxOutputTokens: 100,
      },
    });
    await expect(
      provider.complete({ model: 'm', messages: [{ role: 'user', content: 'a long prompt' }] }, {}),
    ).rejects.toMatchObject({ kind: 'request_too_large', ambiguous: false });
    expect(http.requests).toHaveLength(0);
  });
});
