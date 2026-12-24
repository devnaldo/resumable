import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable('users')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('email', 'text', (column) => column.notNull().unique())
    .addColumn('password_hash', 'text', (column) => column.notNull())
    .addColumn('display_name', 'text', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addCheckConstraint('users_email_normalized', sql`email = lower(btrim(email))`)
    .addCheckConstraint('users_email_nonempty', sql`length(email) between 3 and 320`)
    .addCheckConstraint('users_display_name_length', sql`length(display_name) between 1 and 100`)
    .execute();

  await db.schema
    .createTable('workspaces')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('created_by', 'uuid', (column) =>
      column.notNull().references('users.id').onDelete('restrict'),
    )
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addCheckConstraint('workspaces_name_length', sql`length(btrim(name)) between 1 and 100`)
    .execute();

  await db.schema
    .createTable('workspace_memberships')
    .addColumn('workspace_id', 'uuid', (column) =>
      column.notNull().references('workspaces.id').onDelete('cascade'),
    )
    .addColumn('user_id', 'uuid', (column) =>
      column.notNull().references('users.id').onDelete('cascade'),
    )
    .addColumn('role', 'text', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('updated_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addPrimaryKeyConstraint('workspace_memberships_pkey', ['workspace_id', 'user_id'])
    .addCheckConstraint('workspace_memberships_role', sql`role in ('owner', 'member')`)
    .execute();

  await db.schema
    .createIndex('workspace_memberships_user_id_idx')
    .on('workspace_memberships')
    .column('user_id')
    .execute();

  await db.schema
    .createTable('auth_sessions')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('user_id', 'uuid', (column) =>
      column.notNull().references('users.id').onDelete('cascade'),
    )
    .addColumn('token_hash', 'text', (column) => column.notNull().unique())
    .addColumn('csrf_token_hash', 'text', (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('last_used_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('expires_at', 'timestamptz', (column) => column.notNull())
    .addColumn('revoked_at', 'timestamptz')
    .execute();

  await db.schema
    .createIndex('auth_sessions_user_id_idx')
    .on('auth_sessions')
    .column('user_id')
    .execute();

  await db.schema
    .createIndex('auth_sessions_expires_at_idx')
    .on('auth_sessions')
    .column('expires_at')
    .execute();

  await db.schema
    .createTable('api_keys')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) =>
      column.notNull().references('workspaces.id').onDelete('cascade'),
    )
    .addColumn('created_by', 'uuid', (column) =>
      column.notNull().references('users.id').onDelete('restrict'),
    )
    .addColumn('name', 'text', (column) => column.notNull())
    .addColumn('key_prefix', 'text', (column) => column.notNull().unique())
    .addColumn('key_hash', 'text', (column) => column.notNull().unique())
    .addColumn('scopes', sql`text[]`, (column) => column.notNull())
    .addColumn('created_at', 'timestamptz', (column) => column.notNull().defaultTo(sql`now()`))
    .addColumn('last_used_at', 'timestamptz')
    .addColumn('revoked_at', 'timestamptz')
    .addCheckConstraint('api_keys_name_length', sql`length(btrim(name)) between 1 and 100`)
    .addCheckConstraint('api_keys_scopes_nonempty', sql`cardinality(scopes) > 0`)
    .addCheckConstraint(
      'api_keys_scopes_allowed',
      sql`scopes <@ ARRAY['workflows:read', 'workflows:write']::text[]`,
    )
    .execute();

  await db.schema
    .createIndex('api_keys_workspace_id_idx')
    .on('api_keys')
    .column('workspace_id')
    .execute();

  // Database-level backstop for the last-owner invariant. The workspace row
  // lock serializes concurrent membership changes so two owner demotions cannot
  // both pass the remaining-owner check.
  await sql`
    CREATE FUNCTION prevent_last_owner_removal()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    DECLARE
      remaining_owners integer;
    BEGIN
      -- Cascaded deletes from workspace removal are allowed; direct child
      -- deletes remain protected by the checks below.
      IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
        RETURN OLD;
      END IF;

      IF TG_OP = 'DELETE' THEN
        IF OLD.role = 'owner' THEN
          PERFORM 1 FROM workspaces WHERE id = OLD.workspace_id FOR UPDATE;

          SELECT count(*) INTO remaining_owners
          FROM workspace_memberships
          WHERE workspace_id = OLD.workspace_id
            AND role = 'owner'
            AND user_id <> OLD.user_id;

          IF remaining_owners = 0 THEN
            RAISE EXCEPTION 'workspace must retain at least one owner';
          END IF;
        END IF;
        RETURN OLD;
      END IF;

      IF OLD.role = 'owner' AND NEW.role <> 'owner' THEN
        PERFORM 1 FROM workspaces WHERE id = OLD.workspace_id FOR UPDATE;

        SELECT count(*) INTO remaining_owners
        FROM workspace_memberships
        WHERE workspace_id = OLD.workspace_id
          AND role = 'owner'
          AND user_id <> OLD.user_id;

        IF remaining_owners = 0 THEN
          RAISE EXCEPTION 'workspace must retain at least one owner';
        END IF;
      END IF;

      RETURN NEW;
    END;
    $$
  `.execute(db);

  await sql`
    CREATE TRIGGER workspace_memberships_last_owner
    BEFORE UPDATE OR DELETE ON workspace_memberships
    FOR EACH ROW EXECUTE FUNCTION prevent_last_owner_removal()
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`DROP TRIGGER IF EXISTS workspace_memberships_last_owner ON workspace_memberships`.execute(
    db,
  );
  await sql`DROP FUNCTION IF EXISTS prevent_last_owner_removal()`.execute(db);
  await db.schema.dropTable('api_keys').ifExists().execute();
  await db.schema.dropTable('auth_sessions').ifExists().execute();
  await db.schema.dropTable('workspace_memberships').ifExists().execute();
  await db.schema.dropTable('workspaces').ifExists().execute();
  await db.schema.dropTable('users').ifExists().execute();
}
