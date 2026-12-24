import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    ALTER TABLE task_attempts
      ADD COLUMN effect_started_at timestamptz,
      ADD COLUMN effect_safety text NOT NULL DEFAULT 'pure',
      ADD CONSTRAINT task_attempts_effect_safety
        CHECK (effect_safety IN ('pure', 'idempotent', 'non_idempotent', 'unknown'));

    -- Old workers could execute effects without recording a durable admission.
    -- Treat their running attempts as admitted with an unknown effect class.
    UPDATE tasks AS task
    SET effect_safety = 'unknown'
    FROM task_attempts AS attempt
    WHERE attempt.id = task.current_attempt_id AND attempt.state = 'running';

    UPDATE task_attempts
    SET effect_started_at = clock_timestamp(), effect_safety = 'unknown'
    WHERE state = 'running';

    ALTER TABLE tasks
      ADD CONSTRAINT tasks_attempt_count_within_limit CHECK (attempt_count <= max_attempts);

    ALTER TABLE execution_events
      DROP CONSTRAINT execution_events_attempt_fk,
      ADD CONSTRAINT execution_events_attempt_has_task CHECK (attempt_id IS NULL OR task_id IS NOT NULL),
      ADD CONSTRAINT execution_events_attempt_task_fk
        FOREIGN KEY (attempt_id, task_id, run_id, workspace_id)
        REFERENCES task_attempts (id, task_id, run_id, workspace_id);

    DROP INDEX tasks_ready_queue_idx;
    CREATE INDEX tasks_ready_queue_idx
      ON tasks (next_attempt_at, created_at, id)
      WHERE status IN ('ready', 'retry_wait');

    CREATE FUNCTION enforce_run_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status IN ('succeeded', 'failed', 'cancelled', 'needs_attention')
        AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'terminal workflow run is immutable';
      END IF;
      IF ROW(NEW.id, NEW.workspace_id, NEW.workflow_id, NEW.workflow_version_id,
             NEW.created_by, NEW.created_at, NEW.input)
        IS DISTINCT FROM
         ROW(OLD.id, OLD.workspace_id, OLD.workflow_id, OLD.workflow_version_id,
             OLD.created_by, OLD.created_at, OLD.input) THEN
        RAISE EXCEPTION 'workflow run identity and input are immutable';
      END IF;
      IF NEW.status <> OLD.status AND NOT (
        (OLD.status = 'pending' AND NEW.status IN ('running', 'failed', 'cancelled', 'cancel_requested')) OR
        (OLD.status = 'running' AND NEW.status IN ('succeeded', 'failed', 'cancel_requested', 'needs_attention')) OR
        (OLD.status = 'cancel_requested' AND NEW.status IN ('cancelled', 'failed', 'needs_attention'))
      ) THEN
        RAISE EXCEPTION 'invalid workflow run transition';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE FUNCTION enforce_task_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status IN ('succeeded', 'failed', 'cancelled', 'unknown_outcome')
        AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'terminal task is immutable';
      END IF;
      IF ROW(NEW.id, NEW.workspace_id, NEW.run_id, NEW.node_id, NEW.node_type,
             NEW.max_attempts, NEW.backoff_seconds, NEW.created_at)
        IS DISTINCT FROM
         ROW(OLD.id, OLD.workspace_id, OLD.run_id, OLD.node_id, OLD.node_type,
             OLD.max_attempts, OLD.backoff_seconds, OLD.created_at) THEN
        RAISE EXCEPTION 'task identity and retry policy are immutable';
      END IF;
      IF NEW.attempt_count < OLD.attempt_count THEN
        RAISE EXCEPTION 'task attempt count cannot decrease';
      END IF;
      IF NEW.status <> OLD.status AND NOT (
        (OLD.status = 'pending' AND NEW.status IN ('ready', 'cancelled')) OR
        (OLD.status = 'ready' AND NEW.status IN ('running', 'cancelled')) OR
        (OLD.status = 'running' AND NEW.status IN ('succeeded', 'retry_wait', 'failed', 'cancelled', 'unknown_outcome')) OR
        (OLD.status = 'retry_wait' AND NEW.status IN ('running', 'cancelled'))
      ) THEN
        RAISE EXCEPTION 'invalid task transition';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE FUNCTION enforce_attempt_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.state <> 'running' AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'terminal task attempt is immutable';
      END IF;
      IF ROW(NEW.id, NEW.workspace_id, NEW.run_id, NEW.task_id, NEW.attempt_number,
             NEW.fence_token, NEW.worker_id, NEW.started_at)
        IS DISTINCT FROM
         ROW(OLD.id, OLD.workspace_id, OLD.run_id, OLD.task_id, OLD.attempt_number,
             OLD.fence_token, OLD.worker_id, OLD.started_at) THEN
        RAISE EXCEPTION 'task attempt identity is immutable';
      END IF;
      IF OLD.effect_started_at IS NOT NULL
        AND (NEW.effect_started_at IS DISTINCT FROM OLD.effect_started_at
          OR NEW.effect_safety IS DISTINCT FROM OLD.effect_safety) THEN
        RAISE EXCEPTION 'task attempt effect admission is immutable';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER workflow_runs_validate_update BEFORE UPDATE ON workflow_runs
      FOR EACH ROW EXECUTE FUNCTION enforce_run_update();
    CREATE TRIGGER tasks_validate_update BEFORE UPDATE ON tasks
      FOR EACH ROW EXECUTE FUNCTION enforce_task_update();
    CREATE TRIGGER task_attempts_validate_update BEFORE UPDATE ON task_attempts
      FOR EACH ROW EXECUTE FUNCTION enforce_attempt_update();

    CREATE OR REPLACE FUNCTION reject_execution_event_mutation()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'execution events are append-only';
    END;
    $$;

    CREATE OR REPLACE FUNCTION reject_attempt_delete()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'task attempts are immutable history';
    END;
    $$;
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    DROP TRIGGER task_attempts_validate_update ON task_attempts;
    DROP TRIGGER tasks_validate_update ON tasks;
    DROP TRIGGER workflow_runs_validate_update ON workflow_runs;
    DROP FUNCTION enforce_attempt_update();
    DROP FUNCTION enforce_task_update();
    DROP FUNCTION enforce_run_update();

    CREATE OR REPLACE FUNCTION reject_execution_event_mutation()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'execution events are append-only';
    END;
    $$;

    CREATE OR REPLACE FUNCTION reject_attempt_delete()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'task attempts are immutable history';
    END;
    $$;

    ALTER TABLE task_attempts DROP CONSTRAINT task_attempts_effect_safety;
    ALTER TABLE task_attempts DROP COLUMN effect_safety;
    ALTER TABLE task_attempts DROP COLUMN effect_started_at;
    ALTER TABLE tasks DROP CONSTRAINT tasks_attempt_count_within_limit;
    ALTER TABLE execution_events
      DROP CONSTRAINT execution_events_attempt_task_fk,
      DROP CONSTRAINT execution_events_attempt_has_task,
      ADD CONSTRAINT execution_events_attempt_fk
        FOREIGN KEY (attempt_id, run_id, workspace_id)
        REFERENCES task_attempts (id, run_id, workspace_id);

    DROP INDEX tasks_ready_queue_idx;
    CREATE INDEX tasks_ready_queue_idx ON tasks (status, next_attempt_at, created_at, id)
      WHERE status IN ('ready', 'retry_wait');
  `.execute(db);
}
