import { afterEach, describe, expect, it } from 'vitest';
import { GeminiProvider } from '../src/adapters/gemini.js';
import { LlmProviderError } from '../src/errors.js';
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

describe('Gemini provider', () => {
  it('maps contents, system instructions, tools, structured output, and usage', async () => {
    const http = await server();
    http.enqueue({
      status: 200,
      body: {
        candidates: [
          {
            content: { parts: [{ text: '{"tempC":18}' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 7,
          toolUsePromptTokenCount: 2,
          candidatesTokenCount: 4,
          thoughtsTokenCount: 5,
          totalTokenCount: 18,
        },
        modelVersion: 'gemini-mock-001',
        responseId: 'gemini-response-1',
      },
    });
    const provider = new GeminiProvider({
      apiKey: 'gemini-secret',
      baseUrl: `${http.url}/v1beta`,
    });
    const result = await provider.complete(
      {
        model: 'models/gemini-mock',
        messages: [
          { role: 'system', content: 'be concise' },
          { role: 'user', content: 'weather?' },
        ],
        tools: [
          {
            name: 'get_weather',
            description: 'Get weather',
            parameters: { type: 'object', properties: { location: { type: 'string' } } },
          },
        ],
        toolChoice: 'auto',
        responseFormat: {
          type: 'json_schema',
          name: 'weather',
          schema: { type: 'object', properties: { tempC: { type: 'number' } } },
        },
      },
      {},
    );
    expect(http.requests[0]?.url).toBe('/v1beta/models/gemini-mock:generateContent');
    expect(http.requests[0]?.headers['x-goog-api-key']).toBe('gemini-secret');
    const body = JSON.parse(http.requests[0]!.body) as Record<string, unknown>;
    expect(body).toMatchObject({
      contents: [{ role: 'user', parts: [{ text: 'weather?' }] }],
      systemInstruction: { parts: [{ text: 'be concise' }] },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'get_weather',
              description: 'Get weather',
              parameters: { type: 'object', properties: { location: { type: 'string' } } },
            },
          ],
        },
      ],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
      generationConfig: {
        responseMimeType: 'application/json',
        responseJsonSchema: { type: 'object', properties: { tempC: { type: 'number' } } },
      },
    });
    expect(result).toMatchObject({
      provider: 'gemini',
      model: 'gemini-mock-001',
      providerRequestId: 'gemini-response-1',
      text: '{"tempC":18}',
      toolCalls: [],
      finishReason: 'stop',
      usage: { inputTokens: 9, outputTokens: 9, totalTokens: 18, reported: true },
    });
    expect(JSON.stringify(result)).not.toContain('gemini-secret');
  });

  it('normalizes function calls and returns exact function-call ids', async () => {
    const http = await server();
    http.enqueue({
      status: 200,
      body: {
        candidates: [
          {
            content: {
              role: 'model',
              parts: [
                {
                  functionCall: {
                    name: 'calculator',
                    args: { expression: '2+2' },
                    id: 'gemini-call-1',
                  },
                },
              ],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
      },
    });
    const provider = new GeminiProvider({
      apiKey: 'gemini-secret',
      baseUrl: `${http.url}/v1beta`,
    });
    const result = await provider.complete(
      {
        model: 'gemini-mock',
        messages: [
          { role: 'user', content: 'calculate' },
          {
            role: 'assistant',
            content: null,
            toolCalls: [
              { id: 'gemini-call-1', name: 'calculator', arguments: { expression: '2+2' } },
            ],
          },
          {
            role: 'tool',
            content: '{"value":4}',
            toolCallId: 'gemini-call-1',
            toolName: 'calculator',
          },
        ],
        tools: [
          {
            name: 'calculator',
            description: 'Calculate',
            parameters: { type: 'object', properties: { expression: { type: 'string' } } },
          },
        ],
      },
      {},
    );
    const body = JSON.parse(http.requests[0]!.body) as {
      contents: Array<Record<string, unknown>>;
    };
    expect(body.contents[1]).toMatchObject({
      role: 'model',
      parts: [
        {
          functionCall: {
            name: 'calculator',
            args: { expression: '2+2' },
            id: 'gemini-call-1',
          },
        },
      ],
    });
    expect(body.contents[2]).toMatchObject({
      role: 'user',
      parts: [
        {
          functionResponse: {
            name: 'calculator',
            response: { value: 4 },
            id: 'gemini-call-1',
          },
        },
      ],
    });
    expect(result.toolCalls).toEqual([
      { id: 'gemini-call-1', name: 'calculator', arguments: { expression: '2+2' } },
    ]);
  });

  it('groups parallel function responses into one user turn', async () => {
    const http = await server();
    http.enqueue({
      status: 200,
      body: {
        candidates: [
          {
            content: { role: 'model', parts: [{ text: 'done' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 },
      },
    });
    const provider = new GeminiProvider({
      apiKey: 'gemini-secret',
      baseUrl: `${http.url}/v1beta`,
    });
    await provider.complete(
      {
        model: 'gemini-mock',
        messages: [
          { role: 'user', content: 'run both' },
          {
            role: 'assistant',
            content: null,
            toolCalls: [
              { id: 'call-a', name: 'calculator', arguments: { expression: '1+1' } },
              { id: 'call-b', name: 'mock_lookup', arguments: { key: 'alpha' } },
            ],
          },
          { role: 'tool', content: '{"value":2}', toolCallId: 'call-a', toolName: 'calculator' },
          {
            role: 'tool',
            content: '{"value":"mock:alpha"}',
            toolCallId: 'call-b',
            toolName: 'mock_lookup',
          },
        ],
        tools: [
          {
            name: 'calculator',
            description: 'calc',
            parameters: { type: 'object', properties: { expression: { type: 'string' } } },
          },
          {
            name: 'mock_lookup',
            description: 'lookup',
            parameters: { type: 'object', properties: { key: { type: 'string' } } },
          },
        ],
      },
      {},
    );
    const body = JSON.parse(http.requests[0]!.body) as {
      contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    };
    expect(body.contents).toHaveLength(3);
    expect(body.contents[1]?.role).toBe('model');
    expect(body.contents[1]?.parts).toHaveLength(2);
    expect(body.contents[2]?.role).toBe('user');
    expect(body.contents[2]?.parts).toHaveLength(2);
    expect(body.contents[2]?.parts[0]).toMatchObject({
      functionResponse: { name: 'calculator', id: 'call-a' },
    });
    expect(body.contents[2]?.parts[1]).toMatchObject({
      functionResponse: { name: 'mock_lookup', id: 'call-b' },
    });
  });

  it('maps provider errors and quota limits', async () => {
    const http = await server();
    const provider = new GeminiProvider({
      apiKey: 'gemini-secret',
      baseUrl: `${http.url}/v1beta`,
    });
    http.enqueue({
      status: 403,
      body: { error: { code: 403, status: 'PERMISSION_DENIED', message: 'bad key' } },
    });
    await expect(
      provider.complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {}),
    ).rejects.toMatchObject({ kind: 'authentication', retryable: false, ambiguous: false });

    http.enqueue({
      status: 429,
      body: {
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          details: [{ reason: 'QUOTA_EXCEEDED' }],
        },
      },
    });
    const quota = await provider
      .complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {})
      .catch((error: unknown) => error as LlmProviderError);
    expect(quota).toMatchObject({
      kind: 'rate_limit',
      retryable: false,
      ambiguous: false,
      providerCode: 'QUOTA_EXCEEDED',
    });
    expect(JSON.stringify(quota)).not.toContain('gemini-secret');

    http.enqueue({ status: 504, body: { error: { code: 504, status: 'DEADLINE_EXCEEDED' } } });
    await expect(
      provider.complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {}),
    ).rejects.toMatchObject({ kind: 'server', retryable: false, ambiguous: true });
  });
});
