import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

const ENFORCE_TASK_UPDATE = `
CREATE OR REPLACE FUNCTION enforce_task_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('succeeded', 'failed', 'cancelled', 'unknown_outcome')
    AND NEW IS DISTINCT FROM OLD THEN
    IF NOT (
      (OLD.status = 'unknown_outcome' AND NEW.status IN ('ready', 'succeeded', 'failed')) OR
      (OLD.status = 'cancelled' AND NEW.status IN ('ready', 'pending'))
    ) THEN
      RAISE EXCEPTION 'terminal task is immutable';
    END IF;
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
    (OLD.status = 'running' AND NEW.status IN ('succeeded', 'retry_wait', 'failed', 'cancelled', 'unknown_outcome', 'waiting_approval')) OR
    (OLD.status = 'waiting_approval' AND NEW.status IN ('succeeded', 'failed', 'cancelled')) OR
    (OLD.status = 'retry_wait' AND NEW.status IN ('running', 'cancelled')) OR
    (OLD.status = 'unknown_outcome' AND NEW.status IN ('ready', 'succeeded', 'failed')) OR
    (OLD.status = 'cancelled' AND NEW.status IN ('ready', 'pending'))
  ) THEN
    RAISE EXCEPTION 'invalid task transition';
  END IF;
  RETURN NEW;
END;
$$;
`;

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    ALTER TABLE tasks
      ADD COLUMN operator_attempt_allowance integer NOT NULL DEFAULT 0,
      ADD CONSTRAINT tasks_operator_attempt_allowance_nonnegative
        CHECK (operator_attempt_allowance >= 0);

    ALTER TABLE tasks DROP CONSTRAINT tasks_attempt_count_within_limit;
    ALTER TABLE tasks
      ADD CONSTRAINT tasks_attempt_count_within_limit
        CHECK (attempt_count <= max_attempts + operator_attempt_allowance);
  `.execute(db);
  await sql.raw(ENFORCE_TASK_UPDATE).execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    CREATE OR REPLACE FUNCTION enforce_task_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status IN ('succeeded', 'failed', 'cancelled', 'unknown_outcome')
        AND NEW IS DISTINCT FROM OLD THEN
        IF NOT (
          (OLD.status = 'unknown_outcome' AND NEW.status IN ('ready', 'succeeded', 'failed')) OR
          (OLD.status = 'cancelled' AND NEW.status = 'ready')
        ) THEN
          RAISE EXCEPTION 'terminal task is immutable';
        END IF;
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
        (OLD.status = 'running' AND NEW.status IN ('succeeded', 'retry_wait', 'failed', 'cancelled', 'unknown_outcome', 'waiting_approval')) OR
        (OLD.status = 'waiting_approval' AND NEW.status IN ('succeeded', 'failed', 'cancelled')) OR
        (OLD.status = 'retry_wait' AND NEW.status IN ('running', 'cancelled')) OR
        (OLD.status = 'unknown_outcome' AND NEW.status IN ('ready', 'succeeded', 'failed')) OR
        (OLD.status = 'cancelled' AND NEW.status = 'ready')
      ) THEN
        RAISE EXCEPTION 'invalid task transition';
      END IF;
      RETURN NEW;
    END;
    $$;

    ALTER TABLE tasks DROP CONSTRAINT tasks_attempt_count_within_limit;
    ALTER TABLE tasks
      ADD CONSTRAINT tasks_attempt_count_within_limit
        CHECK (attempt_count <= max_attempts) NOT VALID;
    ALTER TABLE tasks DROP CONSTRAINT tasks_operator_attempt_allowance_nonnegative;
    ALTER TABLE tasks DROP COLUMN operator_attempt_allowance;
  `.execute(db);
}
