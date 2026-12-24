import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await sql`
    LOCK TABLE workspaces, workspace_memberships, api_keys IN SHARE ROW EXCLUSIVE MODE;

    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM workspaces AS workspace
        WHERE NOT EXISTS (
          SELECT 1 FROM workspace_memberships AS membership
          WHERE membership.workspace_id = workspace.id AND membership.role = 'owner'
        )
      ) THEN
        RAISE EXCEPTION 'repair workspaces without owners before applying this migration';
      END IF;
    END;
    $$;

    UPDATE api_keys AS api_key
    SET revoked_at = now()
    WHERE api_key.revoked_at IS NULL AND NOT EXISTS (
      SELECT 1 FROM workspace_memberships AS membership
      WHERE membership.workspace_id = api_key.workspace_id
        AND membership.user_id = api_key.created_by
    );

    DROP TRIGGER workspace_memberships_last_owner ON workspace_memberships;

    CREATE FUNCTION check_workspace_owner_at_commit()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    DECLARE
      target_workspace_id uuid;
    BEGIN
      IF TG_TABLE_NAME = 'workspaces' THEN
        target_workspace_id := NEW.id;
      ELSE
        target_workspace_id := OLD.workspace_id;
      END IF;

      -- Serialize checks for the same workspace. A row write also makes
      -- concurrent checks using a fixed snapshot fail serialization.
      UPDATE workspaces
      SET updated_at = updated_at
      WHERE id = target_workspace_id;

      -- A deleted parent is the only cascade that skips the owner check.
      IF NOT FOUND THEN
        RETURN NULL;
      END IF;

      IF TG_TABLE_NAME = 'workspace_memberships' THEN
        IF TG_OP = 'DELETE'
          OR NEW.workspace_id <> OLD.workspace_id
          OR NEW.user_id <> OLD.user_id THEN
          UPDATE api_keys
          SET revoked_at = now()
          WHERE workspace_id = OLD.workspace_id
            AND created_by = OLD.user_id
            AND revoked_at IS NULL;
        END IF;
      END IF;

      IF NOT EXISTS (
        SELECT 1 FROM workspace_memberships
        WHERE workspace_id = target_workspace_id AND role = 'owner'
      ) THEN
        RAISE EXCEPTION 'workspace must retain at least one owner';
      END IF;

      RETURN NULL;
    END;
    $$;

    CREATE CONSTRAINT TRIGGER workspace_initial_owner
    AFTER INSERT ON workspaces
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_workspace_owner_at_commit();

    CREATE CONSTRAINT TRIGGER workspace_membership_removed
    AFTER DELETE ON workspace_memberships
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION check_workspace_owner_at_commit();

    CREATE CONSTRAINT TRIGGER workspace_membership_changed
    AFTER UPDATE ON workspace_memberships
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW WHEN (
      NEW.workspace_id <> OLD.workspace_id OR NEW.user_id <> OLD.user_id
      OR (OLD.role = 'owner' AND NEW.role <> 'owner')
    ) EXECUTE FUNCTION check_workspace_owner_at_commit();

    CREATE FUNCTION reject_workspace_membership_truncate()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      RAISE EXCEPTION 'use DELETE to remove workspace memberships';
    END;
    $$;

    CREATE TRIGGER workspace_memberships_no_truncate
    BEFORE TRUNCATE ON workspace_memberships
    FOR EACH STATEMENT EXECUTE FUNCTION reject_workspace_membership_truncate();
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    DROP TRIGGER workspace_memberships_no_truncate ON workspace_memberships;
    DROP FUNCTION reject_workspace_membership_truncate();
    DROP TRIGGER workspace_membership_changed ON workspace_memberships;
    DROP TRIGGER workspace_membership_removed ON workspace_memberships;
    DROP TRIGGER workspace_initial_owner ON workspaces;
    DROP FUNCTION check_workspace_owner_at_commit();

    CREATE TRIGGER workspace_memberships_last_owner
    BEFORE UPDATE OR DELETE ON workspace_memberships
    FOR EACH ROW EXECUTE FUNCTION prevent_last_owner_removal();
  `.execute(db);
}
