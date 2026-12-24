import { afterEach, describe, expect, it, vi } from 'vitest';
import { discoverProviderModels } from '../src/provider-checks.js';

afterEach(() => vi.unstubAllGlobals());

describe('managed provider metadata checks', () => {
  it('uses the official Gemini origin, filters capability, and drops echoed credentials', async () => {
    const apiKey = 'fixture-synthetic-secret';
    const visited: string[] = [];
    vi.stubGlobal('fetch', async (url: URL, options: RequestInit) => {
      visited.push(url.href);
      expect(options.redirect).toBe('error');
      expect(new Headers(options.headers).get('x-goog-api-key')).toBe(apiKey);
      const supportedGenerationMethods = ['generateContent'];
      return !url.searchParams.has('pageToken')
        ? Response.json({
            models: [
              { name: 'models/supported', supportedGenerationMethods },
              { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] },
              { name: `models/${apiKey}`, supportedGenerationMethods },
            ],
            nextPageToken: 'more',
          })
        : Response.json({ models: [{ name: 'models/second', supportedGenerationMethods }] });
    });
    expect(await discoverProviderModels('gemini', apiKey)).toEqual({
      code: 'verified',
      models: ['second', 'supported'],
    });
    expect(visited).toEqual([
      'https://generativelanguage.googleapis.com/v1beta/models',
      'https://generativelanguage.googleapis.com/v1beta/models?pageToken=more',
    ]);
  });

  it('classifies failures without returning provider response bodies', async () => {
    const apiKey = 'fixture-synthetic-secret';
    vi.stubGlobal(
      'fetch',
      async () => new Response(JSON.stringify({ error: apiKey }), { status: 403 }),
    );
    expect(await discoverProviderModels('openai', apiKey)).toEqual({
      code: 'insufficient_permission',
      models: [],
    });
  });
});
