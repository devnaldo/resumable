import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    ALTER TABLE run_budget_reservations
      ADD COLUMN source text,
      ADD COLUMN task_id uuid,
      ADD COLUMN attempt_id uuid;

    UPDATE run_budget_reservations
      SET source = CASE WHEN kind = 'model' THEN 'model' ELSE 'agent_tool' END;

    ALTER TABLE run_budget_reservations
      ALTER COLUMN source SET NOT NULL,
      ADD CONSTRAINT run_budget_reservations_source
        CHECK (source IN ('model', 'agent_tool', 'node_tool')),
      ADD CONSTRAINT run_budget_reservations_task_fk
        FOREIGN KEY (task_id, run_id, workspace_id)
        REFERENCES tasks (id, run_id, workspace_id),
      ADD CONSTRAINT run_budget_reservations_attempt_fk
        FOREIGN KEY (attempt_id, task_id, run_id, workspace_id)
        REFERENCES task_attempts (id, task_id, run_id, workspace_id);

    CREATE INDEX run_budget_reservations_node_tool_reserved_idx
      ON run_budget_reservations (attempt_id)
      WHERE status = 'reserved' AND source = 'node_tool';
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    DROP INDEX IF EXISTS run_budget_reservations_node_tool_reserved_idx;
    ALTER TABLE run_budget_reservations
      DROP CONSTRAINT IF EXISTS run_budget_reservations_attempt_fk,
      DROP CONSTRAINT IF EXISTS run_budget_reservations_task_fk,
      DROP CONSTRAINT IF EXISTS run_budget_reservations_source,
      DROP COLUMN IF EXISTS attempt_id,
      DROP COLUMN IF EXISTS task_id,
      DROP COLUMN IF EXISTS source;
  `.execute(db);
}
