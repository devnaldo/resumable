import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { validateWorkflowDefinition } from '@resumable/engine';
import { workerEnvironmentSchema } from '../src/config.js';
import { createWorkerLlmConfiguration } from '../src/llm.js';

const BASE = {
  DATABASE_URL: 'postgres://resumable:resumable@localhost:5432/resumable',
};
const WORKSPACE = '11111111-1111-4111-8111-111111111111';

describe('worker configuration', () => {
  it('rejects worker identifiers PostgreSQL cannot store and cross-field mistakes', () => {
    expect(() => workerEnvironmentSchema.parse({ ...BASE, WORKER_ID: 'bad\0worker' })).toThrow();
    expect(() =>
      workerEnvironmentSchema.parse({ ...BASE, WORKER_ID: 'bad\ud800worker' }),
    ).toThrow();
    expect(() =>
      workerEnvironmentSchema.parse({
        ...BASE,
        WORKER_POLL_INTERVAL_MS: '5000',
        WORKER_POLL_MAX_INTERVAL_MS: '500',
      }),
    ).toThrow();
    expect(() =>
      workerEnvironmentSchema.parse({
        ...BASE,
        WORKER_CONCURRENCY: '8',
        DATABASE_POOL_MAX: '4',
      }),
    ).toThrow();
  });

  it('configures only requested providers and never returns credentials', () => {
    const environment = workerEnvironmentSchema.parse({
      ...BASE,
      WORKER_ID: 'llm-worker',
      OPENAI_API_KEY: 'sk-test-secret',
      GEMINI_API_KEY: 'gemini-test-secret',
      LLM_CREDENTIAL_WORKSPACE_IDS: WORKSPACE,
    });
    const llm = createWorkerLlmConfiguration(environment);
    expect(llm.providers).toEqual(['fixture-risk', 'gemini', 'openai', 'simulated']);
    expect(JSON.stringify(llm.providers)).not.toContain('secret');
    expect(llm.registry.get('llm')?.type).toBe('llm');
    expect(llm.registry.get('agent')?.type).toBe('agent');
    expect(llm.registry.get('agent')?.effectSafety).toBe('idempotent');
  });

  it('requires explicit workspace grants to enable private worker credentials', () => {
    expect(() => workerEnvironmentSchema.parse({ ...BASE, OPENAI_API_KEY: 'test-key' })).toThrow(
      /workspace ID/i,
    );
    expect(() => workerEnvironmentSchema.parse({ ...BASE, GITHUB_TOKEN: 'test-token' })).toThrow(
      /workspace and repository/i,
    );
    const environment = workerEnvironmentSchema.parse({
      ...BASE,
      GITHUB_TOKEN: 'test-token',
      GITHUB_TOKEN_REPOSITORIES: JSON.stringify({ [WORKSPACE]: ['acme/repo'] }),
    });
    expect(environment.GITHUB_TOKEN_REPOSITORIES).toEqual({ [WORKSPACE]: ['acme/repo'] });
  });

  it('admits a credentialed model request only in a granted workspace and sends the reserved output limit', async () => {
    const seen: Array<{ authorization: string | undefined; body: string }> = [];
    const server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += String(chunk);
      seen.push({ authorization: request.headers.authorization, body });
      response.setHeader('content-type', 'application/json');
      response.end(
        JSON.stringify({ choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }] }),
      );
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Mock server has no TCP port');
      const environment = workerEnvironmentSchema.parse({
        ...BASE,
        OPENAI_API_KEY: 'fixture-key',
        OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
        LLM_CREDENTIAL_WORKSPACE_IDS: WORKSPACE,
        LLM_MAX_OUTPUT_TOKENS: 512,
      });
      const executor = createWorkerLlmConfiguration(environment).registry.get('llm')!;
      const result = validateWorkflowDefinition({
        schemaVersion: '1',
        nodes: [
          {
            id: 'model',
            type: 'llm',
            outputs: ['text'],
            config: { provider: 'openai', model: 'fixture-model', prompt: 'Say hello' },
          },
        ],
      });
      if (!result.valid) throw new Error('Invalid fixture workflow');
      const node = result.definition.nodes[0]!;
      const denied = await executor.execute(node, {}, { attemptNumber: 1 });
      expect(denied).toMatchObject({ kind: 'failure', code: 'LLM_PROVIDER_NOT_CONFIGURED' });
      expect(seen).toEqual([]);
      const allowed = await executor.execute(
        node,
        {},
        { attemptNumber: 1, workspaceId: WORKSPACE },
      );
      expect(allowed).toEqual({ kind: 'success', outputs: { text: 'hello' } });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.authorization).toBe('Bearer fixture-key');
      expect(JSON.parse(seen[0]?.body ?? '{}')).toMatchObject({ max_completion_tokens: 512 });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('rejects unsafe provider base URLs before constructing adapters', () => {
    expect(() =>
      workerEnvironmentSchema.parse({
        ...BASE,
        WORKER_ID: 'unsafe-url-worker',
        OPENAI_BASE_URL: 'http://provider.example.com/v1',
      }),
    ).toThrow(/https except loopback/i);
    expect(() =>
      workerEnvironmentSchema.parse({
        ...BASE,
        WORKER_ID: 'credential-url-worker',
        GEMINI_BASE_URL: 'https://user:pass@generativelanguage.googleapis.com/v1beta',
      }),
    ).toThrow(/credentials/i);
    const local = workerEnvironmentSchema.parse({
      ...BASE,
      WORKER_ID: 'loopback-url-worker',
      OPENAI_BASE_URL: 'http://127.0.0.1:1234/v1',
    });
    expect(local.OPENAI_BASE_URL).toBe('http://127.0.0.1:1234/v1');
  });

  it('accepts valid bounded worker settings', () => {
    const parsed = workerEnvironmentSchema.parse({
      ...BASE,
      WORKER_ID: 'worker-safe',
      WORKER_CONCURRENCY: '2',
      DATABASE_POOL_MAX: '4',
    });
    expect(parsed.WORKER_ID).toBe('worker-safe');
    expect(parsed.WORKER_CONCURRENCY).toBe(2);
  });
});
