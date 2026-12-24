import { sql } from 'kysely';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  migrateDownOne,
  migrateToLatest,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseClient,
} from '../src/index.js';

const POSTGRES_IMAGE =
  'postgres:18.7-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71';

describe('execution schema invariants', () => {
  let container: StartedPostgreSqlContainer;
  let client: DatabaseClient;

  beforeAll(async () => {
    container = await new PostgreSqlContainer(POSTGRES_IMAGE)
      .withDatabase('resumable_execution_schema')
      .withUsername('resumable')
      .withPassword('resumable')
      .start();
    client = createDatabase(
      toDatabaseConfig(
        parseDatabaseEnvironment({ DATABASE_URL: container.getConnectionUri() }),
        'resumable-execution-schema-tests',
      ),
      { onPoolError: () => undefined },
    );
    await migrateToLatest(client.db);
  });

  afterAll(async () => {
    await client?.close();
    await container?.stop();
  });

  async function seed() {
    return client.db.transaction().execute(async (trx) => {
      const user = await trx
        .insertInto('users')
        .values({
          email: `execution-schema-${Date.now()}-${Math.random()}@example.com`,
          password_hash: 'not-a-real-hash',
          display_name: 'Execution schema',
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const workspace = await trx
        .insertInto('workspaces')
        .values({ name: `Execution schema ${Date.now()}`, created_by: user.id })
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
          name: `Execution workflow ${Date.now()}-${Math.random()}`,
          created_by: user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const version = await trx
        .insertInto('workflow_versions')
        .values({
          workflow_id: workflow.id,
          version: 1,
          definition: { schemaVersion: '1', nodes: [] },
          definition_hash: 'a'.repeat(64),
          created_by: user.id,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      const run = await trx
        .insertInto('workflow_runs')
        .values({
          workspace_id: workspace.id,
          workflow_id: workflow.id,
          workflow_version_id: version.id,
          created_by: user.id,
          status: 'running',
          input: {},
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return {
        userId: user.id,
        workspaceId: workspace.id,
        workflowId: workflow.id,
        versionId: version.id,
        runId: run.id,
      };
    });
  }

  async function seedTask(seeded: Awaited<ReturnType<typeof seed>>) {
    return client.db
      .insertInto('tasks')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        node_id: `node-${Date.now()}-${Math.random()}`,
        node_type: 'transform',
        status: 'running',
        max_attempts: 1,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
  }

  it('prevents terminal run and task states from reopening', async () => {
    const seeded = await seed();
    await client.db
      .updateTable('workflow_runs')
      .set({ status: 'succeeded' })
      .where('id', '=', seeded.runId)
      .execute();
    await expect(
      client.db
        .updateTable('workflow_runs')
        .set({ status: 'running' })
        .where('id', '=', seeded.runId)
        .execute(),
    ).rejects.toThrow(/terminal workflow run/i);
    await expect(
      client.db
        .updateTable('workflow_runs')
        .set({ output: { changed: true } })
        .where('id', '=', seeded.runId)
        .execute(),
    ).rejects.toThrow(/terminal workflow run is immutable/i);

    const task = await seedTask(seeded);
    await client.db
      .updateTable('tasks')
      .set({ status: 'succeeded' })
      .where('id', '=', task.id)
      .execute();
    await expect(
      client.db.updateTable('tasks').set({ status: 'running' }).where('id', '=', task.id).execute(),
    ).rejects.toThrow(/terminal task/i);
    await expect(
      client.db
        .updateTable('tasks')
        .set({ outputs: { changed: true } })
        .where('id', '=', task.id)
        .execute(),
    ).rejects.toThrow(/terminal task is immutable/i);
  });

  it('prevents terminal attempts changing state and enforces one running attempt per task', async () => {
    const seeded = await seed();
    const task = await seedTask(seeded);
    const attempt = await client.db
      .insertInto('task_attempts')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        attempt_number: 1,
        worker_id: 'worker-1',
        state: 'running',
        lease_expires_at: sql`clock_timestamp() + interval '30 seconds'`,
      })
      .returning(['id', 'fence_token'])
      .executeTakeFirstOrThrow();

    await expect(
      client.db
        .insertInto('task_attempts')
        .values({
          workspace_id: seeded.workspaceId,
          run_id: seeded.runId,
          task_id: task.id,
          attempt_number: 2,
          worker_id: 'worker-2',
          state: 'running',
          lease_expires_at: sql`clock_timestamp() + interval '30 seconds'`,
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23505' });

    await client.db
      .updateTable('task_attempts')
      .set({ effect_started_at: sql`clock_timestamp()`, effect_safety: 'non_idempotent' })
      .where('id', '=', attempt.id)
      .execute();
    await expect(
      client.db
        .updateTable('task_attempts')
        .set({ effect_started_at: null })
        .where('id', '=', attempt.id)
        .execute(),
    ).rejects.toThrow(/effect admission is immutable/i);
    await expect(
      client.db
        .updateTable('task_attempts')
        .set({ effect_safety: 'pure' })
        .where('id', '=', attempt.id)
        .execute(),
    ).rejects.toThrow(/effect admission is immutable/i);
    await expect(
      client.db
        .updateTable('task_attempts')
        .set({ worker_id: 'different-worker' })
        .where('id', '=', attempt.id)
        .execute(),
    ).rejects.toThrow(/task attempt identity is immutable/i);

    await client.db
      .updateTable('task_attempts')
      .set({ state: 'succeeded' })
      .where('id', '=', attempt.id)
      .execute();
    await expect(
      client.db
        .updateTable('task_attempts')
        .set({ state: 'failed' })
        .where('id', '=', attempt.id)
        .execute(),
    ).rejects.toThrow(/terminal task attempt/i);
    await expect(
      client.db
        .updateTable('task_attempts')
        .set({ result: { changed: true } })
        .where('id', '=', attempt.id)
        .execute(),
    ).rejects.toThrow(/terminal task attempt is immutable/i);
    expect(attempt.fence_token).toMatch(/^[0-9]+$/);
  });

  it('keeps execution events append-only', async () => {
    const seeded = await seed();
    const event = await client.db
      .insertInto('execution_events')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        type: 'run_started',
        payload: {},
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await expect(
      client.db
        .updateTable('execution_events')
        .set({ type: 'changed' })
        .where('id', '=', event.id)
        .execute(),
    ).rejects.toThrow(/append-only/i);
    await expect(
      client.db.deleteFrom('execution_events').where('id', '=', event.id).execute(),
    ).rejects.toThrow(/append-only/i);
    await expect(sql`truncate execution_events`.execute(client.db)).rejects.toThrow(/append-only/i);
  });

  it('rejects cross-workspace run/version relationships at the database level', async () => {
    const first = await seed();
    const second = await seed();

    await expect(
      client.db
        .insertInto('workflow_runs')
        .values({
          workspace_id: second.workspaceId,
          workflow_id: first.workflowId,
          workflow_version_id: first.versionId,
          created_by: second.userId,
          status: 'running',
          input: {},
        })
        .execute(),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('binds a task current_attempt_id to an attempt of that task', async () => {
    const seeded = await seed();
    const firstTask = await seedTask(seeded);
    const secondTask = await seedTask(seeded);
    const secondAttempt = await client.db
      .insertInto('task_attempts')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: secondTask.id,
        attempt_number: 1,
        worker_id: 'worker-fk',
        state: 'running',
        lease_expires_at: sql`clock_timestamp() + interval '30 seconds'`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await expect(
      client.db
        .updateTable('tasks')
        .set({ current_attempt_id: secondAttempt.id })
        .where('id', '=', firstTask.id)
        .execute(),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('rejects JSON values PostgreSQL JSONB cannot store', async () => {
    const seeded = await seed();
    const task = await seedTask(seeded);
    await expect(
      client.db
        .updateTable('tasks')
        .set({ outputs: sql`${JSON.stringify({ value: '\0' })}::jsonb` })
        .where('id', '=', task.id)
        .execute(),
    ).rejects.toMatchObject({ code: '22P05' });
    await expect(
      client.db
        .updateTable('tasks')
        .set({ outputs: sql`${JSON.stringify({ value: '\ud800' })}::jsonb` })
        .where('id', '=', task.id)
        .execute(),
    ).rejects.toMatchObject({ code: '22P02' });
  });

  it('persists immutable model-call evidence', async () => {
    const seeded = await seed();
    const task = await seedTask(seeded);
    const attempt = await client.db
      .insertInto('task_attempts')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        attempt_number: 1,
        worker_id: 'model-call-worker',
        state: 'running',
        lease_expires_at: sql`clock_timestamp() + interval '30 seconds'`,
        effect_started_at: sql`clock_timestamp()`,
        effect_safety: 'non_idempotent',
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    await client.db
      .insertInto('execution_model_calls')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        attempt_id: attempt.id,
        call_key: `model-call-${Date.now()}`,
        provider: 'simulated',
        model: 'mock-model',
        status: 'dispatched',
        request: { model: 'mock-model', messages: [{ role: 'user', content: 'hello' }] },
      })
      .execute();

    await client.db
      .updateTable('execution_model_calls')
      .set({
        status: 'succeeded',
        response: { text: 'hello' },
        input_tokens: 2,
        output_tokens: 1,
        total_tokens: 3,
        latency_ms: 1,
        finished_at: sql`clock_timestamp()`,
      })
      .where('attempt_id', '=', attempt.id)
      .execute();

    await expect(
      client.db
        .updateTable('execution_model_calls')
        .set({ response: { text: 'changed' } })
        .where('attempt_id', '=', attempt.id)
        .execute(),
    ).rejects.toThrow(/terminal model call is immutable/i);
    await expect(
      client.db.deleteFrom('execution_model_calls').where('attempt_id', '=', attempt.id).execute(),
    ).rejects.toThrow(/model calls are immutable history/i);
  });

  it('persists immutable agent checkpoints and tool-call evidence', async () => {
    const seeded = await seed();
    const task = await seedTask(seeded);
    const attempt = await client.db
      .insertInto('task_attempts')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        attempt_number: 1,
        worker_id: 'agent-worker',
        state: 'running',
        lease_expires_at: sql`clock_timestamp() + interval '30 seconds'`,
        effect_started_at: sql`clock_timestamp()`,
        effect_safety: 'idempotent',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const execution = await client.db
      .insertInto('agent_executions')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        agent_name: 'test-agent',
        provider: 'simulated',
        model: 'mock-model',
        config: { maxIterations: 2, tools: [] },
        status: 'running',
      })
      .returning('id')
      .executeTakeFirstOrThrow();

    const checkpoint = await client.db
      .insertInto('agent_checkpoints')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        agent_execution_id: execution.id,
        sequence: 1,
        kind: 'model_response',
        state: { messages: [], iteration: 1 },
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await expect(
      client.db
        .updateTable('agent_checkpoints')
        .set({ kind: 'changed' })
        .where('id', '=', checkpoint.id)
        .execute(),
    ).rejects.toThrow(/agent checkpoints are append-only/i);
    await expect(
      client.db.deleteFrom('agent_checkpoints').where('id', '=', checkpoint.id).execute(),
    ).rejects.toThrow(/agent checkpoints are append-only/i);

    const toolCall = await client.db
      .insertInto('agent_tool_calls')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        attempt_id: attempt.id,
        agent_execution_id: execution.id,
        iteration: 1,
        call_index: 0,
        call_key: `agent-tool-${Date.now()}`,
        tool_name: 'calculator',
        effect_safety: 'pure',
        status: 'dispatched',
        arguments: { expression: '2+2' },
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await client.db
      .updateTable('agent_tool_calls')
      .set({
        status: 'succeeded',
        result: { value: 4 },
        completed_by_attempt_id: attempt.id,
        finished_at: sql`clock_timestamp()`,
      })
      .where('id', '=', toolCall.id)
      .execute();
    await expect(
      client.db
        .updateTable('agent_tool_calls')
        .set({ result: { value: 5 } })
        .where('id', '=', toolCall.id)
        .execute(),
    ).rejects.toThrow(/terminal agent tool call is immutable/i);

    await client.db
      .updateTable('agent_executions')
      .set({
        status: 'succeeded',
        termination_reason: 'final_answer',
        finished_at: sql`clock_timestamp()`,
      })
      .where('id', '=', execution.id)
      .execute();
    await expect(
      client.db
        .updateTable('agent_executions')
        .set({ status: 'failed' })
        .where('id', '=', execution.id)
        .execute(),
    ).rejects.toThrow(/terminal agent execution is immutable/i);
  });

  it('keeps budget reservations and recorded replays immutable', async () => {
    const seeded = await seed();
    await client.db
      .insertInto('run_budgets')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        token_limit: 1_000,
        cost_limit_micros: '5000',
        model_call_limit: 2,
        tool_call_limit: 1,
      })
      .execute();
    const reservation = await client.db
      .insertInto('run_budget_reservations')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        reservation_key: `budget-${Date.now()}`,
        kind: 'model',
        source: 'model',
        status: 'reserved',
        estimated_tokens: 10,
        estimated_cost_micros: '25',
        reserved_tokens: 10,
        reserved_cost_micros: '25',
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await client.db
      .updateTable('run_budget_reservations')
      .set({
        status: 'reconciled',
        actual_tokens: 8,
        actual_cost_micros: '20',
        usage_source: 'provider',
        cost_source: 'pricing_estimate',
        finished_at: sql`clock_timestamp()`,
      })
      .where('id', '=', reservation.id)
      .execute();
    await expect(
      client.db
        .updateTable('run_budget_reservations')
        .set({ actual_tokens: 9 })
        .where('id', '=', reservation.id)
        .execute(),
    ).rejects.toThrow(/terminal budget reservation is immutable/i);
    await expect(
      client.db.deleteFrom('run_budget_reservations').where('id', '=', reservation.id).execute(),
    ).rejects.toThrow(/budget reservations are immutable history/i);

    const replay = await client.db
      .insertInto('execution_replays')
      .values({
        workspace_id: seeded.workspaceId,
        source_run_id: seeded.runId,
        workflow_version_id: seeded.versionId,
        mode: 'recorded_output',
        status: 'succeeded',
        transcript: { schemaVersion: '1', mode: 'recorded_output' },
        divergence: null,
        digest: 'a'.repeat(64),
        created_by: seeded.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await expect(
      client.db
        .updateTable('execution_replays')
        .set({ status: 'diverged' })
        .where('id', '=', replay.id)
        .execute(),
    ).rejects.toThrow(/execution replays are immutable history/i);
    await expect(
      client.db.deleteFrom('execution_replays').where('id', '=', replay.id).execute(),
    ).rejects.toThrow(/execution replays are immutable history/i);
  });

  it('keeps approvals, approval events, and operator resolutions immutable', async () => {
    const seeded = await seed();
    const task = await seedTask(seeded);
    const approval = await client.db
      .insertInto('human_approvals')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        approval_key: `approval-${Date.now()}`,
        status: 'pending',
        instructions: 'Review',
        reason: 'Needed',
        context: { risk: 'high' },
        requested_by: seeded.userId,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const event = await client.db
      .insertInto('human_approval_events')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        approval_id: approval.id,
        type: 'requested',
        actor_user_id: null,
        idempotency_key: null,
        reason: 'Needed',
        payload: { status: 'pending' },
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await client.db
      .updateTable('human_approvals')
      .set({
        status: 'approved',
        decided_by: seeded.userId,
        decision_reason: 'ok',
        decided_at: sql`clock_timestamp()`,
      })
      .where('id', '=', approval.id)
      .execute();
    await expect(
      client.db
        .updateTable('human_approvals')
        .set({ decision_reason: 'changed' })
        .where('id', '=', approval.id)
        .execute(),
    ).rejects.toThrow(/terminal human approval is immutable/i);
    await expect(
      client.db
        .updateTable('human_approval_events')
        .set({ reason: 'changed' })
        .where('id', '=', event.id)
        .execute(),
    ).rejects.toThrow(/human approval events are append-only/i);

    const resolution = await client.db
      .insertInto('operator_resolutions')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: task.id,
        resolution_type: 'terminate',
        outcome: null,
        reason: 'verified externally',
        evidence: { ticket: 'OPS-1' },
        operator_user_id: seeded.userId,
        idempotency_key: `resolution-${Date.now()}`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await expect(
      client.db
        .updateTable('operator_resolutions')
        .set({ reason: 'changed' })
        .where('id', '=', resolution.id)
        .execute(),
    ).rejects.toThrow(/operator resolutions are append-only/i);
    await expect(
      client.db.deleteFrom('operator_resolutions').where('id', '=', resolution.id).execute(),
    ).rejects.toThrow(/operator resolutions are append-only/i);
  });

  it('accepts runs scopes on API keys', async () => {
    const seeded = await seed();
    await expect(
      client.db
        .insertInto('api_keys')
        .values({
          workspace_id: seeded.workspaceId,
          created_by: seeded.userId,
          name: 'runs key',
          key_prefix: `df_runs_${Date.now()}`,
          key_hash: 'b'.repeat(64),
          scopes: ['runs:read', 'runs:write'],
        })
        .execute(),
    ).resolves.toHaveLength(1);
  });

  it('rejects illegal queue transitions and excess attempts', async () => {
    const seeded = await seed();
    const task = await client.db
      .insertInto('tasks')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        node_id: 'bounded-queue',
        node_type: 'transform',
        status: 'ready',
        max_attempts: 1,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await expect(
      client.db
        .updateTable('tasks')
        .set({ status: 'succeeded' })
        .where('id', '=', task.id)
        .execute(),
    ).rejects.toThrow(/invalid task transition/i);
    await expect(
      client.db
        .updateTable('tasks')
        .set({ status: 'running', attempt_count: 2 })
        .where('id', '=', task.id)
        .execute(),
    ).rejects.toMatchObject({ code: '23514', constraint: 'tasks_attempt_count_within_limit' });
    await client.db
      .updateTable('tasks')
      .set({ operator_attempt_allowance: 1 })
      .where('id', '=', task.id)
      .execute();
    await expect(
      client.db.updateTable('tasks').set({ attempt_count: 2 }).where('id', '=', task.id).execute(),
    ).resolves.toHaveLength(1);
    await client.db.deleteFrom('tasks').where('id', '=', task.id).execute();
  });

  it('binds events to an attempt of their stated task', async () => {
    const seeded = await seed();
    const first = await seedTask(seeded);
    const second = await seedTask(seeded);
    const attempt = await client.db
      .insertInto('task_attempts')
      .values({
        workspace_id: seeded.workspaceId,
        run_id: seeded.runId,
        task_id: first.id,
        attempt_number: 1,
        worker_id: 'event-worker',
        state: 'running',
        lease_expires_at: sql`clock_timestamp() + interval '30 seconds'`,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    const event = {
      workspace_id: seeded.workspaceId,
      run_id: seeded.runId,
      attempt_id: attempt.id,
      type: 'task_claimed',
    };

    await expect(
      client.db
        .insertInto('execution_events')
        .values({ ...event, task_id: second.id })
        .execute(),
    ).rejects.toMatchObject({ code: '23503', constraint: 'execution_events_attempt_task_fk' });
    await expect(
      client.db.insertInto('execution_events').values(event).execute(),
    ).rejects.toMatchObject({ code: '23514', constraint: 'execution_events_attempt_has_task' });
    await expect(
      client.db
        .insertInto('execution_events')
        .values({ ...event, task_id: first.id })
        .execute(),
    ).resolves.toHaveLength(1);
  });

  it('migrates legacy running attempts conservatively as admitted unknown effects', async () => {
    for (const migrationName of [
      '0018_create_provider_connections',
      '0017_create_workflow_editor_tables',
      '0016_allow_operator_task_rearm',
      '0015_create_approvals_and_resolutions',
      '0014_budget_reservation_source',
      '0013_create_execution_replays',
      '0012_create_budget_tables',
      '0011_create_agent_tables',
      '0010_create_execution_model_calls',
      '0009_harden_execution_invariants',
    ]) {
      await expect(migrateDownOne(client.db)).resolves.toEqual([
        expect.objectContaining({ migrationName, status: 'Success' }),
      ]);
    }
    try {
      const seeded = await seed();
      const task = await seedTask(seeded);
      const attempt = await client.db
        .insertInto('task_attempts')
        .values({
          workspace_id: seeded.workspaceId,
          run_id: seeded.runId,
          task_id: task.id,
          attempt_number: 1,
          worker_id: 'legacy-worker',
          state: 'running',
          lease_expires_at: sql`clock_timestamp() + interval '30 seconds'`,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await client.db
        .updateTable('tasks')
        .set({ current_attempt_id: attempt.id, attempt_count: 1, effect_safety: 'pure' })
        .where('id', '=', task.id)
        .execute();

      await migrateToLatest(client.db);
      const state = await client.db
        .selectFrom('tasks')
        .innerJoin('task_attempts', 'task_attempts.id', 'tasks.current_attempt_id')
        .select([
          'tasks.effect_safety as task_effect_safety',
          'task_attempts.effect_safety as attempt_effect_safety',
          'task_attempts.effect_started_at',
        ])
        .where('tasks.id', '=', task.id)
        .executeTakeFirstOrThrow();
      expect(state).toEqual({
        task_effect_safety: 'unknown',
        attempt_effect_safety: 'unknown',
        effect_started_at: expect.any(Date),
      });
    } finally {
      await migrateToLatest(client.db);
    }
  });
});
