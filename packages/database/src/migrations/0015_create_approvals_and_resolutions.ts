import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_allowed;
    ALTER TABLE api_keys
      ADD CONSTRAINT api_keys_scopes_allowed
      CHECK (scopes <@ ARRAY[
        'workflows:read', 'workflows:write',
        'runs:read', 'runs:write', 'runs:resolve',
        'approvals:read', 'approvals:write'
      ]::text[]);

    ALTER TABLE tasks DROP CONSTRAINT tasks_status;
    ALTER TABLE tasks
      ADD CONSTRAINT tasks_status
      CHECK (status IN (
        'pending', 'ready', 'running', 'retry_wait', 'waiting_approval',
        'succeeded', 'failed', 'cancelled', 'unknown_outcome'
      ));

    DROP TRIGGER IF EXISTS workflow_runs_no_reopen ON workflow_runs;
    DROP FUNCTION IF EXISTS prevent_run_terminal_reopen();
    DROP TRIGGER IF EXISTS tasks_no_reopen ON tasks;
    DROP FUNCTION IF EXISTS prevent_task_terminal_reopen();

    CREATE OR REPLACE FUNCTION enforce_run_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status IN ('succeeded', 'failed', 'cancelled', 'needs_attention')
        AND NEW IS DISTINCT FROM OLD THEN
        IF NOT (
          OLD.status = 'needs_attention' AND NEW.status IN ('running', 'failed', 'cancelled')
        ) THEN
          RAISE EXCEPTION 'terminal workflow run is immutable';
        END IF;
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
        (OLD.status = 'cancel_requested' AND NEW.status IN ('cancelled', 'failed', 'needs_attention')) OR
        (OLD.status = 'needs_attention' AND NEW.status IN ('running', 'failed', 'cancelled'))
      ) THEN
        RAISE EXCEPTION 'invalid workflow run transition';
      END IF;
      RETURN NEW;
    END;
    $$;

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
  `.execute(db);

  await db.schema
    .createTable('human_approvals')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('task_id', 'uuid', (column) => column.notNull())
    .addColumn('approval_key', 'text', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull().defaultTo('pending'))
    .addColumn('instructions', 'text')
    .addColumn('reason', 'text')
    .addColumn('context', 'jsonb', (column) => column.notNull())
    .addColumn('requested_by', 'uuid')
    .addColumn('expires_at', 'timestamptz')
    .addColumn('decided_by', 'uuid')
    .addColumn('decision_reason', 'text')
    .addColumn('decided_at', 'timestamptz')
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('updated_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addCheckConstraint(
      'human_approvals_status',
      sql`status in ('pending', 'approved', 'rejected', 'expired', 'cancelled')`,
    )
    .addCheckConstraint('human_approvals_key_length', sql`length(approval_key) between 1 and 300`)
    .addCheckConstraint(
      'human_approvals_instructions_length',
      sql`instructions is null or length(instructions) <= 2000`,
    )
    .addCheckConstraint(
      'human_approvals_reason_length',
      sql`reason is null or length(reason) <= 2000`,
    )
    .addCheckConstraint(
      'human_approvals_decision_reason_length',
      sql`decision_reason is null or length(decision_reason) <= 2000`,
    )
    .addCheckConstraint('human_approvals_context_size', sql`octet_length(context::text) <= 131072`)
    .addUniqueConstraint('human_approvals_key_unique', ['approval_key'])
    .addUniqueConstraint('human_approvals_id_run_workspace_unique', [
      'id',
      'run_id',
      'workspace_id',
    ])
    .execute();

  await sql`
    ALTER TABLE human_approvals
      ADD CONSTRAINT human_approvals_run_fk
        FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT human_approvals_task_fk
        FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id),
      ADD CONSTRAINT human_approvals_requester_fk
        FOREIGN KEY (requested_by) REFERENCES users (id),
      ADD CONSTRAINT human_approvals_decider_fk
        FOREIGN KEY (decided_by) REFERENCES users (id);

    CREATE INDEX human_approvals_workspace_status_idx
      ON human_approvals (workspace_id, status, created_at, id);
    CREATE INDEX human_approvals_run_idx ON human_approvals (run_id, created_at, id);
    CREATE UNIQUE INDEX human_approvals_one_per_task
      ON human_approvals (task_id);

    CREATE FUNCTION enforce_human_approval_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status <> 'pending' AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'terminal human approval is immutable';
      END IF;
      IF ROW(NEW.id, NEW.workspace_id, NEW.run_id, NEW.task_id, NEW.approval_key,
             NEW.instructions, NEW.reason, NEW.context, NEW.requested_by,
             NEW.created_at)
        IS DISTINCT FROM
         ROW(OLD.id, OLD.workspace_id, OLD.run_id, OLD.task_id, OLD.approval_key,
             OLD.instructions, OLD.reason, OLD.context, OLD.requested_by,
             OLD.created_at) THEN
        RAISE EXCEPTION 'human approval identity and request are immutable';
      END IF;
      IF NEW.status <> OLD.status AND NOT (
        OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'expired', 'cancelled')
      ) THEN
        RAISE EXCEPTION 'invalid human approval transition';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER human_approvals_validate_update
      BEFORE UPDATE ON human_approvals
      FOR EACH ROW EXECUTE FUNCTION enforce_human_approval_update();
  `.execute(db);

  await db.schema
    .createTable('human_approval_events')
    .addColumn('id', 'bigint', (column) => column.primaryKey().generatedAlwaysAsIdentity())
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('task_id', 'uuid', (column) => column.notNull())
    .addColumn('approval_id', 'uuid', (column) => column.notNull())
    .addColumn('type', 'text', (column) => column.notNull())
    .addColumn('actor_user_id', 'uuid')
    .addColumn('idempotency_key', 'text')
    .addColumn('reason', 'text')
    .addColumn('payload', 'jsonb', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addCheckConstraint(
      'human_approval_events_type',
      sql`type in ('requested', 'approved', 'rejected', 'expired', 'cancelled')`,
    )
    .addCheckConstraint(
      'human_approval_events_reason_length',
      sql`reason is null or length(reason) <= 2000`,
    )
    .addCheckConstraint(
      'human_approval_events_idempotency_length',
      sql`idempotency_key is null or length(idempotency_key) between 1 and 200`,
    )
    .addCheckConstraint(
      'human_approval_events_payload_size',
      sql`octet_length(payload::text) <= 131072`,
    )
    .execute();

  await sql`
    ALTER TABLE human_approval_events
      ADD CONSTRAINT human_approval_events_run_fk
        FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT human_approval_events_task_fk
        FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id),
      ADD CONSTRAINT human_approval_events_approval_fk
        FOREIGN KEY (approval_id, run_id, workspace_id)
        REFERENCES human_approvals (id, run_id, workspace_id),
      ADD CONSTRAINT human_approval_events_actor_fk
        FOREIGN KEY (actor_user_id) REFERENCES users (id);

    CREATE UNIQUE INDEX human_approval_events_idempotency_unique
      ON human_approval_events (approval_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
    CREATE INDEX human_approval_events_approval_idx
      ON human_approval_events (approval_id, id, created_at);

    CREATE FUNCTION reject_human_approval_event_mutation()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'human approval events are append-only';
    END;
    $$;

    CREATE TRIGGER human_approval_events_no_mutation
      BEFORE UPDATE OR DELETE OR TRUNCATE ON human_approval_events
      FOR EACH STATEMENT EXECUTE FUNCTION reject_human_approval_event_mutation();
  `.execute(db);

  await db.schema
    .createTable('operator_resolutions')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('task_id', 'uuid')
    .addColumn('resolution_type', 'text', (column) => column.notNull())
    .addColumn('outcome', 'text')
    .addColumn('reason', 'text', (column) => column.notNull())
    .addColumn('evidence', 'jsonb')
    .addColumn('operator_user_id', 'uuid', (column) => column.notNull())
    .addColumn('idempotency_key', 'text', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addCheckConstraint(
      'operator_resolutions_type',
      sql`resolution_type in ('terminate', 'confirm_failure', 'attest_task_outcome', 'resume_safe')`,
    )
    .addCheckConstraint(
      'operator_resolutions_outcome',
      sql`outcome is null or outcome in ('succeeded', 'failed')`,
    )
    .addCheckConstraint(
      'operator_resolutions_reason_length',
      sql`length(reason) between 1 and 2000`,
    )
    .addCheckConstraint(
      'operator_resolutions_key_length',
      sql`length(idempotency_key) between 1 and 200`,
    )
    .addCheckConstraint(
      'operator_resolutions_evidence_size',
      sql`evidence is null or octet_length(evidence::text) <= 131072`,
    )
    .addUniqueConstraint('operator_resolutions_run_idempotency_unique', [
      'run_id',
      'idempotency_key',
    ])
    .execute();

  await sql`
    ALTER TABLE operator_resolutions
      ADD CONSTRAINT operator_resolutions_run_fk
        FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT operator_resolutions_task_fk
        FOREIGN KEY (task_id, run_id, workspace_id) REFERENCES tasks (id, run_id, workspace_id),
      ADD CONSTRAINT operator_resolutions_operator_fk
        FOREIGN KEY (operator_user_id) REFERENCES users (id);

    CREATE INDEX operator_resolutions_run_idx
      ON operator_resolutions (run_id, created_at, id);

    CREATE FUNCTION reject_operator_resolution_mutation()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'operator resolutions are append-only';
    END;
    $$;

    CREATE TRIGGER operator_resolutions_no_mutation
      BEFORE UPDATE OR DELETE OR TRUNCATE ON operator_resolutions
      FOR EACH STATEMENT EXECUTE FUNCTION reject_operator_resolution_mutation();
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    DROP TRIGGER IF EXISTS operator_resolutions_no_mutation ON operator_resolutions;
    DROP FUNCTION IF EXISTS reject_operator_resolution_mutation();
    DROP TABLE IF EXISTS operator_resolutions;

    DROP TRIGGER IF EXISTS human_approval_events_no_mutation ON human_approval_events;
    DROP FUNCTION IF EXISTS reject_human_approval_event_mutation();
    DROP TABLE IF EXISTS human_approval_events;

    DROP TRIGGER IF EXISTS human_approvals_validate_update ON human_approvals;
    DROP FUNCTION IF EXISTS enforce_human_approval_update();
    DROP TABLE IF EXISTS human_approvals;

    ALTER TABLE tasks DROP CONSTRAINT tasks_status;
    ALTER TABLE tasks
      ADD CONSTRAINT tasks_status
      CHECK (status IN ('pending', 'ready', 'running', 'retry_wait', 'succeeded', 'failed', 'cancelled', 'unknown_outcome'));

    ALTER TABLE api_keys DROP CONSTRAINT api_keys_scopes_allowed;
    ALTER TABLE api_keys
      ADD CONSTRAINT api_keys_scopes_allowed
      CHECK (scopes <@ ARRAY['workflows:read', 'workflows:write', 'runs:read', 'runs:write']::text[]);

    CREATE OR REPLACE FUNCTION prevent_run_terminal_reopen()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status IN ('succeeded', 'failed', 'cancelled', 'needs_attention')
        AND NEW.status <> OLD.status THEN
        RAISE EXCEPTION 'terminal workflow run cannot be reopened';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER workflow_runs_no_reopen
      BEFORE UPDATE ON workflow_runs
      FOR EACH ROW EXECUTE FUNCTION prevent_run_terminal_reopen();

    CREATE OR REPLACE FUNCTION prevent_task_terminal_reopen()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status IN ('succeeded', 'failed', 'cancelled', 'unknown_outcome')
        AND NEW.status <> OLD.status THEN
        RAISE EXCEPTION 'terminal task cannot be reopened';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER tasks_no_reopen
      BEFORE UPDATE ON tasks
      FOR EACH ROW EXECUTE FUNCTION prevent_task_terminal_reopen();
  `.execute(db);
}
