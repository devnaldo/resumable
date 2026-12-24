import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable('execution_replays')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('source_run_id', 'uuid', (column) => column.notNull())
    .addColumn('workflow_version_id', 'uuid', (column) => column.notNull())
    .addColumn('mode', 'text', (column) => column.notNull())
    .addColumn('status', 'text', (column) => column.notNull())
    .addColumn('transcript', 'jsonb', (column) => column.notNull())
    .addColumn('divergence', 'jsonb')
    .addColumn('digest', 'text', (column) => column.notNull())
    .addColumn('created_by', 'uuid', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('finished_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addCheckConstraint('execution_replays_mode', sql`mode in ('recorded_output')`)
    .addCheckConstraint(
      'execution_replays_status',
      sql`status in ('succeeded', 'missing_recordings', 'diverged', 'failed')`,
    )
    .addCheckConstraint(
      'execution_replays_transcript_size',
      sql`octet_length(transcript::text) <= 1048576`,
    )
    .addCheckConstraint(
      'execution_replays_divergence_size',
      sql`divergence is null or octet_length(divergence::text) <= 131072`,
    )
    .addCheckConstraint('execution_replays_digest_length', sql`length(digest) = 64`)
    .execute();

  await sql`
    ALTER TABLE execution_replays
      ADD CONSTRAINT execution_replays_run_fk
        FOREIGN KEY (source_run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT execution_replays_version_fk
        FOREIGN KEY (workflow_version_id) REFERENCES workflow_versions (id),
      ADD CONSTRAINT execution_replays_creator_fk
        FOREIGN KEY (created_by) REFERENCES users (id);

    CREATE INDEX execution_replays_run_idx
      ON execution_replays (workspace_id, source_run_id, created_at, id);

    CREATE FUNCTION reject_replay_mutation()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'execution replays are immutable history';
    END;
    $$;

    CREATE TRIGGER execution_replays_no_mutation
      BEFORE UPDATE OR DELETE OR TRUNCATE ON execution_replays
      FOR EACH STATEMENT EXECUTE FUNCTION reject_replay_mutation();
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    DROP TRIGGER IF EXISTS execution_replays_no_mutation ON execution_replays;
    DROP FUNCTION IF EXISTS reject_replay_mutation();
    DROP TABLE IF EXISTS execution_replays;
  `.execute(db);
}
