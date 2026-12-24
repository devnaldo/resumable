import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable('workflows')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) =>
      column.notNull().references('workspaces.id').onDelete('cascade'),
    )
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('description', 'text', (column) => column.notNull().defaultTo(''))
    .addColumn('created_by', 'uuid', (column) =>
      column.notNull().references('users.id').onDelete('restrict'),
    )
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('workflows_workspace_name_unique', ['workspace_id', 'name'])
    .addCheckConstraint('workflows_name_length', sql`length(btrim(name)) between 1 and 100`)
    .addCheckConstraint('workflows_description_length', sql`length(description) <= 2000`)
    .execute();

  await db.schema
    .createTable('workflow_versions')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workflow_id', 'uuid', (column) =>
      column.notNull().references('workflows.id').onDelete('cascade'),
    )
    .addColumn('version', 'integer', (column) => column.notNull())
    .addColumn('definition', 'jsonb', (column) => column.notNull())
    .addColumn('definition_hash', 'text', (column) => column.notNull())
    .addColumn('created_by', 'uuid', (column) =>
      column.notNull().references('users.id').onDelete('restrict'),
    )
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addUniqueConstraint('workflow_versions_workflow_version_unique', ['workflow_id', 'version'])
    .addCheckConstraint('workflow_versions_version_positive', sql`version > 0`)
    .addCheckConstraint('workflow_versions_hash_format', sql`definition_hash ~ '^[0-9a-f]{64}$'`)
    .addCheckConstraint(
      'workflow_versions_definition_object',
      sql`jsonb_typeof(definition) = 'object'`,
    )
    .addCheckConstraint(
      'workflow_versions_definition_size',
      sql`octet_length(definition::text) <= 65536`,
    )
    .execute();

  await db.schema
    .createIndex('workflow_versions_workflow_id_idx')
    .on('workflow_versions')
    .column('workflow_id')
    .execute();

  // Published definitions are immutable. Future runs must reference an exact
  // version ID, so accidental UPDATE/DELETE would invalidate execution history.
  await sql`
    CREATE FUNCTION prevent_workflow_version_mutation()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      -- Allow cascaded workflow deletion; direct version mutation stays blocked.
      IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
      END IF;

      RAISE EXCEPTION 'workflow versions are immutable';
    END;
    $$
  `.execute(db);

  await sql`
    CREATE TRIGGER workflow_versions_immutable
    BEFORE UPDATE OR DELETE ON workflow_versions
    FOR EACH ROW EXECUTE FUNCTION prevent_workflow_version_mutation()
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`DROP TRIGGER IF EXISTS workflow_versions_immutable ON workflow_versions`.execute(db);
  await sql`DROP FUNCTION IF EXISTS prevent_workflow_version_mutation()`.execute(db);
  await db.schema.dropTable('workflow_versions').ifExists().execute();
  await db.schema.dropTable('workflows').ifExists().execute();
}
