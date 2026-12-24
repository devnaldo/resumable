// Run with Node 24 against a freshly migrated, disposable database.
import { AgentNodeExecutor, AgentToolRegistry } from '@resumable/agent';
import { createDatabase, parseDatabaseEnvironment, toDatabaseConfig } from '@resumable/database';
import { builtinExecutors, ExecutorRegistry } from '@resumable/engine';
import { ExecutionStore, WorkerRuntime } from '@resumable/execution';
import { LlmNodeExecutor, LlmProviderRegistry } from '@resumable/llm';
import { GithubPrToolExecutor } from '../../dist/github.js';
import { FixtureRiskProvider } from '../../dist/risk-fixture.js';
import { operation02cProvider } from '../../../../packages/execution/test/helpers/operation-02c-provider.ts';

const database = createDatabase(
  toDatabaseConfig(parseDatabaseEnvironment(process.env), 'operation-02c-fixture'),
  { onPoolError: () => undefined },
);
const providers = new LlmProviderRegistry([operation02cProvider(), new FixtureRiskProvider()]);
const runtime = new WorkerRuntime(new ExecutionStore(database), {
  workerId: 'operation-02c-fixture',
  concurrency: 2,
  leaseMs: 30000,
  pollIntervalMs: 50,
  pollMaxIntervalMs: 200,
  recoveryIntervalMs: 1000,
  recoveryBatchSize: 10,
  registry: new ExecutorRegistry([
    new LlmNodeExecutor({ registry: providers }),
    new AgentNodeExecutor({ providers, tools: new AgentToolRegistry() }),
    new GithubPrToolExecutor({
      tokenRepositories: {},
      baseUrl: 'https://api.github.com',
      timeoutMs: 15_000,
      maxFiles: 300,
      maxDiffBytes: 200_000,
      demoFixture: true,
    }),
    ...builtinExecutors.filter(({ type }) => !['agent', 'llm', 'tool'].includes(type)),
  ]),
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => void runtime.stop(3000));
}
try {
  await runtime.run();
} finally {
  await database.close();
}
