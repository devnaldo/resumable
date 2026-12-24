import { describe, expect, it } from 'vitest';
import { LlmProviderError } from '../src/errors.js';
import { MockLlmProvider } from '../src/mock.js';
import { LlmProviderRegistry } from '../src/registry.js';

describe('mock provider and registry', () => {
  it('returns deterministic text, usage, and request ids without network access', async () => {
    const provider = new MockLlmProvider();
    const first = await provider.complete(
      { model: 'mock-model', messages: [{ role: 'user', content: 'hello' }] },
      {},
    );
    const second = await provider.complete(
      { model: 'mock-model', messages: [{ role: 'user', content: 'hello' }] },
      {},
    );
    expect(first.text).toBe('Mock response from mock-model.');
    expect(first.usage).toEqual({
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      reported: true,
    });
    expect(first.providerRequestId).not.toBe(second.providerRequestId);
  });

  it('supports deterministic JSON, tool calls, and errors', async () => {
    const json = await new MockLlmProvider().complete(
      {
        model: 'mock-model',
        messages: [{ role: 'user', content: 'json' }],
        responseFormat: { type: 'json_object' },
      },
      {},
    );
    expect(JSON.parse(json.text ?? '{}')).toEqual({ result: 'mock:mock-model' });

    const tools = new MockLlmProvider({
      handler: () => ({
        text: null,
        toolCalls: [{ id: 'call-1', name: 'calculator', arguments: { expression: '2+2' } }],
        finishReason: 'tool_calls',
      }),
    });
    const toolResponse = await tools.complete(
      { model: 'm', messages: [{ role: 'user', content: 'x' }] },
      {},
    );
    expect(toolResponse.toolCalls).toEqual([
      { id: 'call-1', name: 'calculator', arguments: { expression: '2+2' } },
    ]);

    const failing = new MockLlmProvider({
      handler: () => {
        throw new LlmProviderError({
          kind: 'rate_limit',
          message: 'rate limited',
          retryable: true,
          ambiguous: false,
        });
      },
    });
    await expect(
      failing.complete({ model: 'm', messages: [{ role: 'user', content: 'x' }] }, {}),
    ).rejects.toMatchObject({ kind: 'rate_limit', retryable: true, ambiguous: false });
  });

  it('reports unconfigured providers and rejects duplicate names', () => {
    const registry = new LlmProviderRegistry([new MockLlmProvider()]);
    expect(registry.names()).toEqual(['simulated']);
    expect(() => new LlmProviderRegistry([new MockLlmProvider(), new MockLlmProvider()])).toThrow(
      /duplicate/i,
    );
    expect(() => registry.require('openai')).toThrow(LlmProviderError);
  });
});
