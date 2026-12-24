import { readFileSync } from 'node:fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  migrateToLatest,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseClient,
} from '@resumable/database';
import { builtinExecutors, ExecutorRegistry, validateWorkflowDefinition } from '@resumable/engine';
import { ExecutionStore, TaskRunner } from '@resumable/execution';
import { LlmNodeExecutor, LlmProviderRegistry, MockLlmProvider } from '@resumable/llm';
import { GithubPrToolExecutor } from '../src/github.js';
import { FixtureRiskProvider } from '../src/risk-fixture.js';

const POSTGRES_IMAGE =
  'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';
const noopAuthorize = async () => undefined;

describe('fixture-based GitHub PR risk workflow', () => {
  let container: StartedPostgreSqlContainer;
  let client: DatabaseClient;
  let store: ExecutionStore;

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE)
      .withDatabase('resumable_pr_risk')
      .withUsername('resumable')
      .withPassword('resumable')
      .start();
    client = createDatabase(
      toDatabaseConfig(
        parseDatabaseEnvironment({ DATABASE_URL: container.getConnectionUri() }),
        'resumable-pr-risk-tests',
      ),
      { onPoolError: () => undefined },
    );
    await migrateToLatest(client.db);
    store = new ExecutionStore(client);
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  it('runs fetch -> deterministic analysis -> approval -> final assessment without credentials', async () => {
    const definition = JSON.parse(
      readFileSync(
        new URL('../../../examples/workflows/github-pr-risk.json', import.meta.url),
        'utf8',
      ),
    ) as Record<string, unknown>;
    expect(validateWorkflowDefinition(definition).valid).toBe(true);

    const tenant = await client.db.transaction().execute(async (trx) => {
      const user = await trx
        .insertInto('users')
        .values({
          email: `pr-risk-${Date.now()}@example.com`,
          password_hash: 'not-a-real-hash',
          display_name: 'PR Risk',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const workspace = await trx
        .insertInto('workspaces')
        .values({ name: `PR Risk ${Date.now()}`, created_by: user.id })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('workspace_memberships')
        .values({ workspace_id: workspace.id, user_id: user.id, role: 'owner' })
        .execute();
      const workflow = await trx
        .insertInto('workflows')
        .values({
          workspace_id: workspace.id,
          name: `PR Risk Workflow ${Date.now()}`,
          created_by: user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('workflow_versions')
        .values({
          workflow_id: workflow.id,
          version: 1,
          definition,
          definition_hash: 'b'.repeat(64),
          created_by: user.id,
        })
        .execute();
      return { userId: user.id, workspaceId: workspace.id, workflowId: workflow.id };
    });

    const run = await store.createRun({
      workspaceId: tenant.workspaceId,
      workflowId: tenant.workflowId,
      createdBy: tenant.userId,
      input: { repository: 'resumable/demo', pullNumber: 42, useFixture: true },
      authorize: noopAuthorize,
    });
    const runner = new TaskRunner(store, {
      registry: new ExecutorRegistry([
        new LlmNodeExecutor({
          registry: new LlmProviderRegistry([new FixtureRiskProvider(), new MockLlmProvider()]),
        }),
        new GithubPrToolExecutor({ demoFixture: true }),
        ...builtinExecutors.filter((executor) => !['llm', 'agent', 'tool'].includes(executor.type)),
      ]),
    });

    for (let index = 0; index < 5; index += 1) {
      const record = await runner.claimAndExecute('pr-risk-worker', 30_000, run.run.id);
      if (!record) break;
    }
    const pending = (await store.listApprovals(tenant.workspaceId, 'pending', 10, 0))[0];
    expect(pending).toBeDefined();
    await store.decideApproval(
      tenant.workspaceId,
      pending!.id,
      tenant.userId,
      { decision: 'approve', reason: 'Risk report reviewed.', idempotencyKey: 'pr-risk-approve' },
      noopAuthorize,
    );
    const after = await runner.claimAndExecute('pr-risk-worker', 30_000, run.run.id);
    expect(after?.completion.accepted).toBe(true);

    const finished = await store.getRun(tenant.workspaceId, run.run.id);
    expect(finished.status).toBe('succeeded');
    const output = finished.output as {
      nodes: {
        final: {
          risk: {
            severity: string;
            securityConcerns: string[];
            promptInjectionDetected: boolean;
            affectedFiles: string[];
          };
          approval: string;
        };
      };
    };
    expect(output.nodes.final.risk).toMatchObject({
      severity: 'critical',
      promptInjectionDetected: true,
    });
    expect(output.nodes.final.approval).toBe('approved');
    expect(output.nodes.final.risk.affectedFiles.length).toBeGreaterThan(0);
    expect(JSON.stringify(finished)).not.toContain('github-token');
  });
});
