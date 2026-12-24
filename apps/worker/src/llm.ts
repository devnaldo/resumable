import type { DatabaseClient } from '@resumable/database';
import { createManagedProviderResolver } from './managed-providers.js';
import { builtinExecutors, ExecutorRegistry, type NodeExecutor } from '@resumable/engine';
import { AgentNodeExecutor, AgentToolRegistry } from '@resumable/agent';
import {
  DEFAULT_LLM_LIMITS,
  GeminiProvider,
  LlmNodeExecutor,
  LlmProviderRegistry,
  MockLlmProvider,
  OpenAiCompatibleProvider,
  type LlmProvider,
  type LlmProviderLimits,
} from '@resumable/llm';
import { GithubPrToolExecutor } from './github.js';
import { FixtureRiskProvider } from './risk-fixture.js';
import type { WorkerEnvironment } from './config.js';

export interface WorkerLlmConfiguration {
  registry: ExecutorRegistry;
  providers: string[];
  limits: LlmProviderLimits;
}

export function createWorkerLlmConfiguration(
  environment: WorkerEnvironment,
  database?: DatabaseClient,
): WorkerLlmConfiguration {
  const limits: LlmProviderLimits = {
    ...DEFAULT_LLM_LIMITS,
    maxRequestBytes: environment.LLM_MAX_REQUEST_BYTES,
    maxResponseBytes: environment.LLM_MAX_RESPONSE_BYTES,
    maxOutputTokens: environment.LLM_MAX_OUTPUT_TOKENS,
    maxToolArgumentBytes: environment.LLM_MAX_TOOL_ARGUMENT_BYTES,
  };
  const providers: LlmProvider[] = [new MockLlmProvider(), new FixtureRiskProvider()];
  if (environment.OPENAI_API_KEY !== undefined) {
    providers.push(
      new OpenAiCompatibleProvider({
        apiKey: environment.OPENAI_API_KEY,
        baseUrl: environment.OPENAI_BASE_URL,
        timeoutMs: environment.LLM_REQUEST_TIMEOUT_MS,
        limits,
        maxTokensField: environment.OPENAI_MAX_TOKENS_FIELD,
      }),
    );
  }
  if (environment.GEMINI_API_KEY !== undefined) {
    providers.push(
      new GeminiProvider({
        apiKey: environment.GEMINI_API_KEY,
        baseUrl: environment.GEMINI_BASE_URL,
        timeoutMs: environment.LLM_REQUEST_TIMEOUT_MS,
        limits,
      }),
    );
  }
  const credentialWorkspaces = new Set(environment.LLM_CREDENTIAL_WORKSPACE_IDS);
  const providerRegistry = new LlmProviderRegistry(
    providers,
    new Map([
      ['openai', credentialWorkspaces],
      ['gemini', credentialWorkspaces],
    ]),
    database
      ? createManagedProviderResolver(database, limits, environment.LLM_REQUEST_TIMEOUT_MS)
      : undefined,
  );
  const llmExecutor = new LlmNodeExecutor({ registry: providerRegistry, limits });
  const toolRegistry = new AgentToolRegistry();
  const agentExecutor = new AgentNodeExecutor({
    providers: providerRegistry,
    tools: toolRegistry,
    maxOutputTokens: limits.maxOutputTokens,
    maxToolArgumentBytes: limits.maxToolArgumentBytes,
    maxToolResultBytes: 65_536,
  });
  const githubToolExecutor = new GithubPrToolExecutor({
    ...(environment.GITHUB_TOKEN !== undefined ? { token: environment.GITHUB_TOKEN } : {}),
    tokenRepositories: environment.GITHUB_TOKEN_REPOSITORIES,
    baseUrl: environment.GITHUB_API_BASE_URL,
    timeoutMs: environment.GITHUB_REQUEST_TIMEOUT_MS,
    maxFiles: environment.GITHUB_MAX_FILES,
    maxDiffBytes: environment.GITHUB_MAX_DIFF_BYTES,
    demoFixture: environment.GITHUB_DEMO_FIXTURE,
  });
  const executors: NodeExecutor[] = [
    llmExecutor,
    agentExecutor,
    githubToolExecutor,
    ...builtinExecutors.filter((executor) => !['llm', 'agent', 'tool'].includes(executor.type)),
  ];
  return {
    registry: new ExecutorRegistry(executors),
    providers: providerRegistry.names(),
    limits,
  };
}
