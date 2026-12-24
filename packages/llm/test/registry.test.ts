import { describe, expect, it } from 'vitest';
import { LlmProviderRegistry } from '../src/registry.js';
import { MockLlmProvider } from '../src/mock.js';

const entry = { callKey: 'admission', model: 'fixture', request: {} };

describe('managed provider admission', () => {
  it('re-resolves credentials on a generation race and returns the admitted adapter', async () => {
    const original = new MockLlmProvider();
    const rotated = new MockLlmProvider();
    const generations: number[] = [];
    let generation = 0;
    const providers = new LlmProviderRegistry([], new Map(), async () => {
      generation++;
      return {
        provider: generation === 1 ? original : rotated,
        connection: { id: 'connection', generation },
      };
    });
    const { provider, started } = await providers.admit(
      'gemini',
      'workspace',
      'connection',
      entry,
      async ({ connection }) => {
        generations.push(connection!.generation);
        return connection!.generation === 1
          ? { started: false, reason: 'connection_changed' }
          : { started: true };
      },
    );
    expect(generations).toEqual([1, 2]);
    expect(provider).toBe(rotated);
    expect(started).toEqual({ started: true });
  });

  it('does not fall back to a legacy adapter for a managed reference', async () => {
    const providers = new LlmProviderRegistry([new MockLlmProvider()]);
    await expect(providers.resolve('simulated', 'workspace', 'connection')).rejects.toMatchObject({
      kind: 'provider_not_configured',
      ambiguous: false,
    });
  });
});
