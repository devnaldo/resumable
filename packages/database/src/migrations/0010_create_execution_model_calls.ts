import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable('execution_model_calls')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('task_id', 'uuid', (column) => column.notNull())
    .addColumn('attempt_id', 'uuid', (column) => column.notNull())
    .addColumn('call_key', 'text', (column) => column.notNull())
    .addColumn('provider', 'text', (column) => column.notNull())
    .addColumn('model', 'text', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull())
    .addColumn('request', 'jsonb', (column) => column.notNull())
    .addColumn('response', 'jsonb')
    .addColumn('provider_request_id', 'text')
    .addColumn('input_tokens', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('output_tokens', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('total_tokens', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('latency_ms', 'integer')
    .addColumn('error', 'jsonb')
    .addColumn('agent_execution_id', 'uuid')
    .addColumn('iteration', 'integer')
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('finished_at', 'timestamptz')
    .addCheckConstraint(
      'execution_model_calls_status',
      sql`status in ('dispatched', 'succeeded', 'failed', 'unknown')`,
    )
    .addCheckConstraint(
      'execution_model_calls_call_key_length',
      sql`length(call_key) between 1 and 300`,
    )
    .addCheckConstraint(
      'execution_model_calls_provider_length',
      sql`length(provider) between 1 and 100`,
    )
    .addCheckConstraint('execution_model_calls_model_length', sql`length(model) between 1 and 200`)
    .addCheckConstraint(
      'execution_model_calls_provider_request_id_length',
      sql`provider_request_id is null or length(provider_request_id) <= 200`,
    )
    .addCheckConstraint(
      'execution_model_calls_tokens_nonnegative',
      sql`input_tokens >= 0 and output_tokens >= 0 and total_tokens >= 0`,
    )
    .addCheckConstraint(
      'execution_model_calls_latency_nonnegative',
      sql`latency_ms is null or latency_ms >= 0`,
    )
    .addCheckConstraint(
      'execution_model_calls_iteration_nonnegative',
      sql`iteration is null or iteration >= 0`,
    )
    .addCheckConstraint(
      'execution_model_calls_request_size',
      sql`octet_length(request::text) <= 131072`,
    )
    .addCheckConstraint(
      'execution_model_calls_response_size',
      sql`response is null or octet_length(response::text) <= 131072`,
    )
    .addCheckConstraint(
      'execution_model_calls_error_size',
      sql`error is null or octet_length(error::text) <= 131072`,
    )
    .addUniqueConstraint('execution_model_calls_call_key_unique', ['call_key'])
    .execute();

  await sql`
    ALTER TABLE execution_model_calls
      ADD CONSTRAINT execution_model_calls_run_fk
        FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT execution_model_calls_task_fk
        FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id),
      ADD CONSTRAINT execution_model_calls_attempt_fk
        FOREIGN KEY (attempt_id, task_id, run_id, workspace_id)
        REFERENCES task_attempts (id, task_id, run_id, workspace_id);

    CREATE INDEX execution_model_calls_run_idx
      ON execution_model_calls (run_id, created_at, id);
    CREATE INDEX execution_model_calls_workspace_run_idx
      ON execution_model_calls (workspace_id, run_id, created_at, id);
    CREATE INDEX execution_model_calls_dispatched_idx
      ON execution_model_calls (attempt_id)
      WHERE status = 'dispatched';

    CREATE FUNCTION enforce_model_call_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status <> 'dispatched' AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'terminal model call is immutable';
      END IF;
      IF ROW(NEW.id, NEW.workspace_id, NEW.run_id, NEW.task_id, NEW.attempt_id,
             NEW.call_key, NEW.provider, NEW.model, NEW.request,
             NEW.agent_execution_id, NEW.iteration, NEW.created_at)
        IS DISTINCT FROM
         ROW(OLD.id, OLD.workspace_id, OLD.run_id, OLD.task_id, OLD.attempt_id,
             OLD.call_key, OLD.provider, OLD.model, OLD.request,
             OLD.agent_execution_id, OLD.iteration, OLD.created_at) THEN
        RAISE EXCEPTION 'model call identity and request are immutable';
      END IF;
      IF NEW.status <> OLD.status AND NOT (
        OLD.status = 'dispatched' AND NEW.status IN ('succeeded', 'failed', 'unknown')
      ) THEN
        RAISE EXCEPTION 'invalid model call transition';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER execution_model_calls_validate_update
      BEFORE UPDATE ON execution_model_calls
      FOR EACH ROW EXECUTE FUNCTION enforce_model_call_update();

    CREATE FUNCTION reject_model_call_delete()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'model calls are immutable history';
    END;
    $$;

    CREATE TRIGGER execution_model_calls_no_delete
      BEFORE DELETE OR TRUNCATE ON execution_model_calls
      FOR EACH STATEMENT EXECUTE FUNCTION reject_model_call_delete();
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    DROP TRIGGER IF EXISTS execution_model_calls_no_delete ON execution_model_calls;
    DROP FUNCTION IF EXISTS reject_model_call_delete();
    DROP TRIGGER IF EXISTS execution_model_calls_validate_update ON execution_model_calls;
    DROP FUNCTION IF EXISTS enforce_model_call_update();
    DROP TABLE IF EXISTS execution_model_calls;
  `.execute(db);
}
