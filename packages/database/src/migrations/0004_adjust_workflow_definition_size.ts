import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

/**
 * The engine enforces a 65,536-byte compact JSON limit. PostgreSQL JSONB text
 * formatting can be larger than the compact input, so the database backstop
 * allows headroom without changing the engine/API limit.
 */
export async function up(db: Kysely<Database>): Promise<void> {
  await sql`ALTER TABLE workflow_versions DROP CONSTRAINT workflow_versions_definition_size`.execute(
    db,
  );
  await sql`
    ALTER TABLE workflow_versions
    ADD CONSTRAINT workflow_versions_definition_size
    CHECK (octet_length(definition::text) <= 131072)
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`ALTER TABLE workflow_versions DROP CONSTRAINT workflow_versions_definition_size`.execute(
    db,
  );
  await sql`
    ALTER TABLE workflow_versions
    ADD CONSTRAINT workflow_versions_definition_size
    CHECK (octet_length(definition::text) <= 65536)
  `.execute(db);
}
