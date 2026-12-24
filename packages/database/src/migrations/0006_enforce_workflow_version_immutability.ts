import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    CREATE OR REPLACE FUNCTION prevent_workflow_version_mutation()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF TG_OP = 'DELETE' THEN
        IF NOT EXISTS (SELECT FROM workflows WHERE id = OLD.workflow_id) THEN
          RETURN OLD;
        END IF;
      END IF;
      RAISE EXCEPTION 'workflow versions are immutable';
    END;
    $$
  `.execute(db);
  await sql`
    CREATE TRIGGER workflow_versions_no_truncate
    BEFORE TRUNCATE ON workflow_versions
    FOR EACH STATEMENT EXECUTE FUNCTION prevent_workflow_version_mutation()
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`DROP TRIGGER workflow_versions_no_truncate ON workflow_versions`.execute(db);
  await sql`
    CREATE OR REPLACE FUNCTION prevent_workflow_version_mutation()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'workflow versions are immutable';
    END;
    $$
  `.execute(db);
}
