import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE workflow_drafts (
      workflow_id uuid PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
      source_version integer,
      revision integer NOT NULL CHECK (revision > 0),
      definition jsonb NOT NULL CHECK (octet_length(definition::text) <= 131072),
      layout jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object' AND octet_length(layout::text) <= 16384),
      updated_by uuid NOT NULL REFERENCES users(id),
      updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (workflow_id, source_version) REFERENCES workflow_versions(workflow_id, version)
    )
  `.execute(db);
  await sql`
    CREATE TABLE workflow_version_layouts (
      workflow_id uuid NOT NULL,
      version integer NOT NULL,
      draft_revision integer NOT NULL CHECK (draft_revision > 0),
      expected_head integer,
      layout jsonb NOT NULL CHECK (jsonb_typeof(layout) = 'object' AND octet_length(layout::text) <= 16384),
      PRIMARY KEY (workflow_id, version),
      UNIQUE (workflow_id, draft_revision),
      FOREIGN KEY (workflow_id, version) REFERENCES workflow_versions(workflow_id, version) ON DELETE CASCADE
    )
  `.execute(db);
  await sql`
    CREATE TRIGGER workflow_version_layouts_immutable
    BEFORE UPDATE OR DELETE ON workflow_version_layouts
    FOR EACH ROW EXECUTE FUNCTION prevent_workflow_version_mutation()
  `.execute(db);
  await sql`
    CREATE TRIGGER workflow_version_layouts_no_truncate
    BEFORE TRUNCATE ON workflow_version_layouts
    FOR EACH STATEMENT EXECUTE FUNCTION prevent_workflow_version_mutation()
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema.dropTable('workflow_version_layouts').execute();
  await db.schema.dropTable('workflow_drafts').execute();
}
