import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    ALTER TABLE tasks
      ADD COLUMN effect_safety text NOT NULL DEFAULT 'pure',
      ADD CONSTRAINT tasks_effect_safety
        CHECK (effect_safety IN ('pure', 'idempotent', 'non_idempotent', 'unknown'))
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    ALTER TABLE tasks DROP CONSTRAINT IF EXISTS tasks_effect_safety;
    ALTER TABLE tasks DROP COLUMN IF EXISTS effect_safety;
  `.execute(db);
}
