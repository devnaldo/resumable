import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable('agent_executions')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('task_id', 'uuid', (column) => column.notNull())
    .addColumn('agent_name', 'text', (column) => column.notNull())
    .addColumn('provider', 'text', (column) => column.notNull())
    .addColumn('model', 'text', (column) => column.notNull())
    .addColumn('config', 'jsonb', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull().defaultTo('running'))
    .addColumn('iteration', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('model_calls', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('tool_calls', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('termination_reason', 'text')
    .addColumn('error', 'jsonb')
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('updated_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('finished_at', 'timestamptz')
    .addCheckConstraint(
      'agent_executions_status',
      sql`status in ('running', 'succeeded', 'failed', 'cancelled', 'unknown_outcome')`,
    )
    .addCheckConstraint('agent_executions_name_length', sql`length(agent_name) between 1 and 100`)
    .addCheckConstraint('agent_executions_provider_length', sql`length(provider) between 1 and 100`)
    .addCheckConstraint('agent_executions_model_length', sql`length(model) between 1 and 200`)
    .addCheckConstraint('agent_executions_config_size', sql`octet_length(config::text) <= 131072`)
    .addCheckConstraint(
      'agent_executions_counters_nonnegative',
      sql`iteration >= 0 and model_calls >= 0 and tool_calls >= 0`,
    )
    .addUniqueConstraint('agent_executions_run_task_unique', ['run_id', 'task_id'])
    .addUniqueConstraint('agent_executions_id_run_workspace_unique', [
      'id',
      'run_id',
      'workspace_id',
    ])
    .execute();

  await sql`
    ALTER TABLE agent_executions
      ADD CONSTRAINT agent_executions_run_fk
        FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT agent_executions_task_fk
        FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id);

    CREATE INDEX agent_executions_task_idx ON agent_executions (task_id, status);
  `.execute(db);

  await db.schema
    .createTable('agent_checkpoints')
    .addColumn('id', 'bigint', (column) => column.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('task_id', 'uuid', (column) => column.notNull())
    .addColumn('agent_execution_id', 'uuid', (column) => column.notNull())
    .addColumn('sequence', 'integer', (column) => column.notNull())
    .addColumn('kind', 'text', (column) => column.notNull())
    .addColumn('state', 'jsonb', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addCheckConstraint('agent_checkpoints_sequence_positive', sql`sequence >= 1`)
    .addCheckConstraint('agent_checkpoints_kind_length', sql`length(kind) between 1 and 100`)
    .addCheckConstraint('agent_checkpoints_state_size', sql`octet_length(state::text) <= 131072`)
    .addUniqueConstraint('agent_checkpoints_execution_sequence_unique', [
      'agent_execution_id',
      'sequence',
    ])
    .execute();

  await sql`
    ALTER TABLE agent_checkpoints
      ADD CONSTRAINT agent_checkpoints_execution_fk
        FOREIGN KEY (agent_execution_id, run_id, workspace_id)
        REFERENCES agent_executions (id, run_id, workspace_id),
      ADD CONSTRAINT agent_checkpoints_task_fk
        FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id);

    CREATE INDEX agent_checkpoints_execution_idx
      ON agent_checkpoints (agent_execution_id, sequence);

    CREATE FUNCTION reject_agent_checkpoint_mutation()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'agent checkpoints are append-only';
    END;
    $$;

    CREATE TRIGGER agent_checkpoints_no_mutation
      BEFORE UPDATE OR DELETE OR TRUNCATE ON agent_checkpoints
      FOR EACH STATEMENT EXECUTE FUNCTION reject_agent_checkpoint_mutation();
  `.execute(db);

  await db.schema
    .createTable('agent_tool_calls')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('task_id', 'uuid', (column) => column.notNull())
    .addColumn('attempt_id', 'uuid', (column) => column.notNull())
    .addColumn('completed_by_attempt_id', 'uuid')
    .addColumn('agent_execution_id', 'uuid', (column) => column.notNull())
    .addColumn('iteration', 'integer', (column) => column.notNull())
    .addColumn('call_index', 'integer', (column) => column.notNull())
    .addColumn('call_key', 'text', (column) => column.notNull())
    .addColumn('tool_name', 'text', (column) => column.notNull())
    .addColumn('effect_safety', 'text', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull())
    .addColumn('arguments', 'jsonb', (column) => column.notNull())
    .addColumn('result', 'jsonb')
    .addColumn('error', 'jsonb')
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('finished_at', 'timestamptz')
    .addCheckConstraint(
      'agent_tool_calls_status',
      sql`status in ('dispatched', 'succeeded', 'failed', 'unknown')`,
    )
    .addCheckConstraint(
      'agent_tool_calls_effect_safety',
      sql`effect_safety in ('pure', 'idempotent', 'non_idempotent', 'unknown')`,
    )
    .addCheckConstraint(
      'agent_tool_calls_tool_name_length',
      sql`length(tool_name) between 1 and 100`,
    )
    .addCheckConstraint('agent_tool_calls_call_key_length', sql`length(call_key) between 1 and 300`)
    .addCheckConstraint(
      'agent_tool_calls_iteration_nonnegative',
      sql`iteration >= 0 and call_index >= 0`,
    )
    .addCheckConstraint(
      'agent_tool_calls_arguments_size',
      sql`octet_length(arguments::text) <= 131072`,
    )
    .addCheckConstraint(
      'agent_tool_calls_result_size',
      sql`result is null or octet_length(result::text) <= 131072`,
    )
    .addCheckConstraint(
      'agent_tool_calls_error_size',
      sql`error is null or octet_length(error::text) <= 131072`,
    )
    .addUniqueConstraint('agent_tool_calls_call_key_unique', ['call_key'])
    .execute();

  await sql`
    ALTER TABLE agent_tool_calls
      ADD CONSTRAINT agent_tool_calls_run_fk
        FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT agent_tool_calls_task_fk
        FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id),
      ADD CONSTRAINT agent_tool_calls_attempt_fk
        FOREIGN KEY (attempt_id, task_id, run_id, workspace_id)
        REFERENCES task_attempts (id, task_id, run_id, workspace_id),
      ADD CONSTRAINT agent_tool_calls_completed_by_fk
        FOREIGN KEY (completed_by_attempt_id, task_id, run_id, workspace_id)
        REFERENCES task_attempts (id, task_id, run_id, workspace_id),
      ADD CONSTRAINT agent_tool_calls_execution_fk
        FOREIGN KEY (agent_execution_id, run_id, workspace_id)
        REFERENCES agent_executions (id, run_id, workspace_id);

    CREATE INDEX agent_tool_calls_execution_idx
      ON agent_tool_calls (agent_execution_id, created_at, id);
    CREATE INDEX agent_tool_calls_dispatched_idx
      ON agent_tool_calls (attempt_id)
      WHERE status = 'dispatched';

    ALTER TABLE execution_model_calls
      ADD CONSTRAINT execution_model_calls_agent_fk
        FOREIGN KEY (agent_execution_id, run_id, workspace_id)
        REFERENCES agent_executions (id, run_id, workspace_id);

    CREATE FUNCTION enforce_agent_execution_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status <> 'running' AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'terminal agent execution is immutable';
      END IF;
      IF ROW(NEW.id, NEW.workspace_id, NEW.run_id, NEW.task_id, NEW.agent_name,
             NEW.provider, NEW.model, NEW.config, NEW.created_at)
        IS DISTINCT FROM
         ROW(OLD.id, OLD.workspace_id, OLD.run_id, OLD.task_id, OLD.agent_name,
             OLD.provider, OLD.model, OLD.config, OLD.created_at) THEN
        RAISE EXCEPTION 'agent execution identity is immutable';
      END IF;
      IF NEW.iteration < OLD.iteration
        OR NEW.model_calls < OLD.model_calls
        OR NEW.tool_calls < OLD.tool_calls THEN
        RAISE EXCEPTION 'agent execution counters cannot decrease';
      END IF;
      IF NEW.status <> OLD.status AND NOT (
        OLD.status = 'running' AND NEW.status IN ('succeeded', 'failed', 'cancelled', 'unknown_outcome')
      ) THEN
        RAISE EXCEPTION 'invalid agent execution transition';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER agent_executions_validate_update
      BEFORE UPDATE ON agent_executions
      FOR EACH ROW EXECUTE FUNCTION enforce_agent_execution_update();

    CREATE FUNCTION enforce_agent_tool_call_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status <> 'dispatched' AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'terminal agent tool call is immutable';
      END IF;
      IF ROW(NEW.id, NEW.workspace_id, NEW.run_id, NEW.task_id, NEW.attempt_id,
             NEW.agent_execution_id, NEW.iteration, NEW.call_index, NEW.call_key,
             NEW.tool_name, NEW.effect_safety, NEW.arguments, NEW.created_at)
        IS DISTINCT FROM
         ROW(OLD.id, OLD.workspace_id, OLD.run_id, OLD.task_id, OLD.attempt_id,
             OLD.agent_execution_id, OLD.iteration, OLD.call_index, OLD.call_key,
             OLD.tool_name, OLD.effect_safety, OLD.arguments, OLD.created_at) THEN
        RAISE EXCEPTION 'agent tool call identity and arguments are immutable';
      END IF;
      IF OLD.completed_by_attempt_id IS NOT NULL
        AND NEW.completed_by_attempt_id IS DISTINCT FROM OLD.completed_by_attempt_id THEN
        RAISE EXCEPTION 'agent tool call completion attempt is immutable';
      END IF;
      IF NEW.status <> OLD.status AND NOT (
        OLD.status = 'dispatched' AND NEW.status IN ('succeeded', 'failed', 'unknown')
      ) THEN
        RAISE EXCEPTION 'invalid agent tool call transition';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER agent_tool_calls_validate_update
      BEFORE UPDATE ON agent_tool_calls
      FOR EACH ROW EXECUTE FUNCTION enforce_agent_tool_call_update();

    CREATE FUNCTION reject_agent_tool_call_delete()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'agent tool calls are immutable history';
    END;
    $$;

    CREATE TRIGGER agent_tool_calls_no_delete
      BEFORE DELETE OR TRUNCATE ON agent_tool_calls
      FOR EACH STATEMENT EXECUTE FUNCTION reject_agent_tool_call_delete();
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    ALTER TABLE execution_model_calls DROP CONSTRAINT IF EXISTS execution_model_calls_agent_fk;
    DROP TRIGGER IF EXISTS agent_tool_calls_no_delete ON agent_tool_calls;
    DROP FUNCTION IF EXISTS reject_agent_tool_call_delete();
    DROP TRIGGER IF EXISTS agent_tool_calls_validate_update ON agent_tool_calls;
    DROP FUNCTION IF EXISTS enforce_agent_tool_call_update();
    DROP TRIGGER IF EXISTS agent_executions_validate_update ON agent_executions;
    DROP FUNCTION IF EXISTS enforce_agent_execution_update();
    DROP TRIGGER IF EXISTS agent_checkpoints_no_mutation ON agent_checkpoints;
    DROP FUNCTION IF EXISTS reject_agent_checkpoint_mutation();
    DROP TABLE IF EXISTS agent_tool_calls;
    DROP TABLE IF EXISTS agent_checkpoints;
    DROP TABLE IF EXISTS agent_executions;
  `.execute(db);
}
