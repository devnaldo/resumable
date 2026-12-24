import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    ALTER TABLE workflows
      ADD CONSTRAINT workflows_id_workspace_unique UNIQUE (id, workspace_id);

    ALTER TABLE workflow_versions
      ADD CONSTRAINT workflow_versions_id_workflow_unique UNIQUE (id, workflow_id);

    ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_allowed;
    ALTER TABLE api_keys
      ADD CONSTRAINT api_keys_scopes_allowed
      CHECK (scopes <@ ARRAY['workflows:read', 'workflows:write', 'runs:read', 'runs:write']::text[]);
  `.execute(db);

  await db.schema
    .createTable('workflow_runs')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('workflow_id', 'uuid', (column) => column.notNull())
    .addColumn('workflow_version_id', 'uuid', (column) => column.notNull())
    .addColumn('created_by', 'uuid', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull())
    .addColumn('input', 'jsonb', (column) => column.notNull())
    .addColumn('output', 'jsonb')
    .addColumn('error', 'jsonb')
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('started_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('finished_at', 'timestamptz')
    .addColumn('cancel_requested_at', 'timestamptz')
    .addColumn('updated_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addCheckConstraint(
      'workflow_runs_status',
      sql`status in ('pending', 'running', 'succeeded', 'failed', 'cancel_requested', 'cancelled', 'needs_attention')`,
    )
    .execute();

  await sql`
    ALTER TABLE workflow_runs
      ADD CONSTRAINT workflow_runs_workspace_fk
      FOREIGN KEY (workflow_id, workspace_id) REFERENCES workflows (id, workspace_id),
      ADD CONSTRAINT workflow_runs_version_fk
      FOREIGN KEY (workflow_version_id, workflow_id) REFERENCES workflow_versions (id, workflow_id),
      ADD CONSTRAINT workflow_runs_created_by_fk
      FOREIGN KEY (created_by) REFERENCES users (id),
      ADD CONSTRAINT workflow_runs_id_workspace_unique UNIQUE (id, workspace_id);

    CREATE INDEX workflow_runs_workspace_created_idx
      ON workflow_runs (workspace_id, created_at DESC, id DESC);
    CREATE INDEX workflow_runs_workspace_status_idx
      ON workflow_runs (workspace_id, status);
    CREATE INDEX workflow_runs_workflow_idx
      ON workflow_runs (workspace_id, workflow_id, created_at DESC);
  `.execute(db);

  await db.schema
    .createTable('run_idempotency_keys')
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('idempotency_key', 'text', (column) => column.notNull())
    .addColumn('request_hash', 'text', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('run_idempotency_keys_pkey', ['workspace_id', 'idempotency_key'])
    .addCheckConstraint(
      'run_idempotency_key_length',
      sql`length(idempotency_key) between 1 and 200`,
    )
    .execute();

  await sql`
    ALTER TABLE run_idempotency_keys
      ADD CONSTRAINT run_idempotency_run_fk
      FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id);
  `.execute(db);

  await db.schema
    .createTable('tasks')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('node_id', 'text', (column) => column.notNull())
    .addColumn('node_type', 'text', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull())
    .addColumn('attempt_count', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('max_attempts', 'integer', (column) => column.notNull())
    .addColumn('backoff_seconds', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('next_attempt_at', 'timestamptz')
    .addColumn('current_attempt_id', 'uuid')
    .addColumn('outputs', 'jsonb')
    .addColumn('error', 'jsonb')
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('started_at', 'timestamptz')
    .addColumn('finished_at', 'timestamptz')
    .addColumn('updated_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addCheckConstraint(
      'tasks_status',
      sql`status in ('pending', 'ready', 'running', 'retry_wait', 'succeeded', 'failed', 'cancelled', 'unknown_outcome')`,
    )
    .addCheckConstraint('tasks_attempt_count_nonnegative', sql`attempt_count >= 0`)
    .addCheckConstraint('tasks_max_attempts_positive', sql`max_attempts >= 1`)
    .addCheckConstraint('tasks_backoff_nonnegative', sql`backoff_seconds >= 0`)
    .execute();

  await sql`
    ALTER TABLE tasks
      ADD CONSTRAINT tasks_run_fk
      FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT tasks_run_node_unique UNIQUE (run_id, node_id),
      ADD CONSTRAINT tasks_id_run_workspace_unique UNIQUE (id, run_id, workspace_id);

    CREATE INDEX tasks_ready_queue_idx
      ON tasks (status, next_attempt_at, created_at, id)
      WHERE status IN ('ready', 'retry_wait');
    CREATE INDEX tasks_run_idx ON tasks (workspace_id, run_id, node_id);
    CREATE INDEX tasks_current_attempt_idx ON tasks (current_attempt_id);
  `.execute(db);

  await db.schema
    .createTable('task_dependencies')
    .addColumn('task_id', 'uuid', (column) => column.notNull())
    .addColumn('depends_on_task_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('task_dependencies_pkey', ['task_id', 'depends_on_task_id'])
    .addCheckConstraint('task_dependencies_not_self', sql`task_id <> depends_on_task_id`)
    .execute();

  await sql`
    ALTER TABLE task_dependencies
      ADD CONSTRAINT task_dependencies_task_fk
      FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id),
      ADD CONSTRAINT task_dependencies_parent_fk
      FOREIGN KEY (depends_on_task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id);

    CREATE INDEX task_dependencies_parent_idx
      ON task_dependencies (depends_on_task_id, run_id, workspace_id);
  `.execute(db);

  await db.schema
    .createTable('task_attempts')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('task_id', 'uuid', (column) => column.notNull())
    .addColumn('attempt_number', 'integer', (column) => column.notNull())
    .addColumn('fence_token', 'bigint', (column) =>
      column.notNull().generatedAlwaysAsIdentity().unique(),
    )
    .addColumn('worker_id', 'text', (column) => column.notNull())
    .addColumn('state', 'text', (column) => column.notNull())
    .addColumn('lease_expires_at', 'timestamptz', (column) => column.notNull())
    .addColumn('heartbeat_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('started_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('finished_at', 'timestamptz')
    .addColumn('result', 'jsonb')
    .addColumn('error', 'jsonb')
    .addCheckConstraint(
      'task_attempts_state',
      sql`state in ('running', 'succeeded', 'failed', 'expired', 'cancelled', 'unknown_outcome')`,
    )
    .addCheckConstraint('task_attempts_number_positive', sql`attempt_number >= 1`)
    .execute();

  await sql`
    ALTER TABLE task_attempts
      ADD CONSTRAINT task_attempts_task_fk
      FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id),
      ADD CONSTRAINT task_attempts_task_number_unique UNIQUE (task_id, attempt_number),
      ADD CONSTRAINT task_attempts_id_run_workspace_unique UNIQUE (id, run_id, workspace_id),
      ADD CONSTRAINT task_attempts_id_task_run_workspace_unique
        UNIQUE (id, task_id, run_id, workspace_id);

    ALTER TABLE tasks
      ADD CONSTRAINT tasks_current_attempt_fk
      FOREIGN KEY (current_attempt_id, id, run_id, workspace_id)
      REFERENCES task_attempts (id, task_id, run_id, workspace_id)
      ON DELETE SET NULL (current_attempt_id);

    CREATE INDEX task_attempts_lease_idx
      ON task_attempts (lease_expires_at, id)
      WHERE state = 'running';
    CREATE UNIQUE INDEX task_attempts_one_running_uq
      ON task_attempts (task_id)
      WHERE state = 'running';
    CREATE INDEX task_attempts_task_idx
      ON task_attempts (task_id, attempt_number DESC);
  `.execute(db);

  await db.schema
    .createTable('execution_events')
    .addColumn('id', 'bigint', (column) => column.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('task_id', 'uuid')
    .addColumn('attempt_id', 'uuid')
    .addColumn('type', 'text', (column) => column.notNull())
    .addColumn('payload', 'jsonb', (column) => column.notNull().defaultTo(sql`'{}'::jsonb`))
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addCheckConstraint('execution_events_type_length', sql`length(type) between 1 and 100`)
    .addCheckConstraint('execution_events_payload_size', sql`octet_length(payload::text) <= 131072`)
    .execute();

  await sql`
    ALTER TABLE execution_events
      ADD CONSTRAINT execution_events_run_fk
      FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT execution_events_task_fk
      FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id),
      ADD CONSTRAINT execution_events_attempt_fk
      FOREIGN KEY (attempt_id, run_id, workspace_id)
      REFERENCES task_attempts (id, run_id, workspace_id);

    CREATE INDEX execution_events_run_idx
      ON execution_events (run_id, id);
    CREATE INDEX execution_events_workspace_run_idx
      ON execution_events (workspace_id, run_id, id);
  `.execute(db);

  await sql`
    CREATE FUNCTION prevent_run_terminal_reopen()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF OLD.status IN ('succeeded', 'failed', 'cancelled', 'needs_attention')
        AND NEW.status <> OLD.status THEN
        RAISE EXCEPTION 'terminal workflow run cannot be reopened';
      END IF;
      RETURN NEW;
    END;
    $$
  `.execute(db);

  await sql`
    CREATE TRIGGER workflow_runs_no_reopen
    BEFORE UPDATE ON workflow_runs
    FOR EACH ROW EXECUTE FUNCTION prevent_run_terminal_reopen()
  `.execute(db);

  await sql`
    CREATE FUNCTION prevent_task_terminal_reopen()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF OLD.status IN ('succeeded', 'failed', 'cancelled', 'unknown_outcome')
        AND NEW.status <> OLD.status THEN
        RAISE EXCEPTION 'terminal task cannot be reopened';
      END IF;
      RETURN NEW;
    END;
    $$
  `.execute(db);

  await sql`
    CREATE TRIGGER tasks_no_reopen
    BEFORE UPDATE ON tasks
    FOR EACH ROW EXECUTE FUNCTION prevent_task_terminal_reopen()
  `.execute(db);

  await sql`
    CREATE FUNCTION prevent_terminal_attempt_update()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF OLD.state <> 'running' AND NEW.state <> OLD.state THEN
        RAISE EXCEPTION 'terminal task attempt cannot change state';
      END IF;
      RETURN NEW;
    END;
    $$
  `.execute(db);

  await sql`
    CREATE TRIGGER task_attempts_no_reopen
    BEFORE UPDATE ON task_attempts
    FOR EACH ROW EXECUTE FUNCTION prevent_terminal_attempt_update()
  `.execute(db);

  await sql`
    CREATE FUNCTION reject_execution_event_mutation()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'execution events are append-only';
    END;
    $$
  `.execute(db);

  await sql`
    CREATE TRIGGER execution_events_no_update_delete
    BEFORE UPDATE OR DELETE ON execution_events
    FOR EACH ROW EXECUTE FUNCTION reject_execution_event_mutation();
    CREATE TRIGGER execution_events_no_truncate
    BEFORE TRUNCATE ON execution_events
    FOR EACH STATEMENT EXECUTE FUNCTION reject_execution_event_mutation();
  `.execute(db);

  await sql`
    CREATE FUNCTION reject_attempt_delete()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'task attempts are immutable history';
    END;
    $$
  `.execute(db);

  await sql`
    CREATE TRIGGER task_attempts_no_delete
    BEFORE DELETE ON task_attempts
    FOR EACH ROW EXECUTE FUNCTION reject_attempt_delete();
    CREATE TRIGGER task_attempts_no_truncate
    BEFORE TRUNCATE ON task_attempts
    FOR EACH STATEMENT EXECUTE FUNCTION reject_attempt_delete();
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    DROP TRIGGER IF EXISTS task_attempts_no_truncate ON task_attempts;
    DROP TRIGGER IF EXISTS task_attempts_no_delete ON task_attempts;
    DROP FUNCTION IF EXISTS reject_attempt_delete();
    DROP TRIGGER IF EXISTS execution_events_no_truncate ON execution_events;
    DROP TRIGGER IF EXISTS execution_events_no_update_delete ON execution_events;
    DROP FUNCTION IF EXISTS reject_execution_event_mutation();
    DROP TRIGGER IF EXISTS task_attempts_no_reopen ON task_attempts;
    DROP FUNCTION IF EXISTS prevent_terminal_attempt_update();
    DROP TRIGGER IF EXISTS tasks_no_reopen ON tasks;
    DROP FUNCTION IF EXISTS prevent_task_terminal_reopen();
    DROP TRIGGER IF EXISTS workflow_runs_no_reopen ON workflow_runs;
    DROP FUNCTION IF EXISTS prevent_run_terminal_reopen();

    ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_current_attempt_fk;

    DROP TABLE IF EXISTS execution_events;
    DROP TABLE IF EXISTS task_attempts;
    DROP TABLE IF EXISTS task_dependencies;
    DROP TABLE IF EXISTS tasks;
    DROP TABLE IF EXISTS run_idempotency_keys;
    DROP TABLE IF EXISTS workflow_runs;

    ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_allowed;
    ALTER TABLE api_keys
      ADD CONSTRAINT api_keys_scopes_allowed
      CHECK (scopes <@ ARRAY['workflows:read', 'workflows:write']::text[]);

    ALTER TABLE workflow_versions DROP CONSTRAINT IF EXISTS workflow_versions_id_workflow_unique;
    ALTER TABLE workflows DROP CONSTRAINT IF EXISTS workflows_id_workspace_unique;
  `.execute(db);
}
