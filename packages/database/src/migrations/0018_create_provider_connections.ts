import { sql, type Kysely } from 'kysely';

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`
    CREATE TABLE provider_connections (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
      name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100 AND name = btrim(name)),
      provider text NOT NULL CHECK (provider IN ('openai', 'gemini')),
      state text NOT NULL DEFAULT 'enabled' CHECK (state IN ('enabled', 'disabled', 'revoked', 'deleted')),
      revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
      credential_generation integer NOT NULL DEFAULT 1 CHECK (credential_generation > 0),
      created_by uuid NOT NULL REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (workspace_id, id)
    );

    CREATE UNIQUE INDEX provider_connections_active_name_idx
      ON provider_connections (workspace_id, lower(name)) WHERE state <> 'deleted';

    CREATE TABLE provider_keyring_verifiers (
      key_id text PRIMARY KEY CHECK (key_id ~ '^[A-Za-z0-9_-]{1,64}$'),
      verifier bytea NOT NULL CHECK (octet_length(verifier) = 32)
    );

    CREATE TABLE provider_connection_credentials (
      workspace_id uuid NOT NULL,
      connection_id uuid NOT NULL,
      generation integer NOT NULL CHECK (generation > 0),
      format_version integer NOT NULL CHECK (format_version = 1),
      key_id text NOT NULL REFERENCES provider_keyring_verifiers(key_id),
      nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
      auth_tag bytea NOT NULL CHECK (octet_length(auth_tag) = 16),
      ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 1 AND 16384),
      PRIMARY KEY (workspace_id, connection_id),
      UNIQUE (key_id, nonce),
      FOREIGN KEY (workspace_id, connection_id) REFERENCES provider_connections(workspace_id, id) ON DELETE CASCADE
    );

    CREATE TABLE provider_connection_checks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL,
      connection_id uuid NOT NULL,
      generation integer NOT NULL CHECK (generation > 0),
      connection_revision integer NOT NULL CHECK (connection_revision > 0),
      state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running', 'succeeded', 'failed')),
      lease_token uuid,
      lease_expires_at timestamptz,
      result_code text CHECK (length(result_code) <= 64),
      models jsonb NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(models) = 'array' AND jsonb_array_length(models) <= 200
          AND octet_length(models::text) <= 65536),
      created_by uuid NOT NULL REFERENCES users(id),
      created_at timestamptz NOT NULL DEFAULT now(),
      finished_at timestamptz,
      FOREIGN KEY (workspace_id, connection_id) REFERENCES provider_connections(workspace_id, id) ON DELETE CASCADE,
      CHECK (
        (state = 'queued' AND lease_token IS NULL AND lease_expires_at IS NULL AND finished_at IS NULL)
        OR (state = 'running' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL AND finished_at IS NULL)
        OR (state IN ('succeeded', 'failed') AND finished_at IS NOT NULL)
      )
    );
    CREATE UNIQUE INDEX provider_connection_checks_pending_idx
      ON provider_connection_checks (workspace_id, connection_id)
      WHERE state IN ('queued', 'running');
    CREATE INDEX provider_connection_checks_claim_idx
      ON provider_connection_checks (state, created_at, id)
      WHERE state IN ('queued', 'running');
    CREATE INDEX provider_connection_checks_history_idx
      ON provider_connection_checks (workspace_id, connection_id, created_at DESC, id DESC);

    CREATE TABLE provider_connection_audit_events (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid NOT NULL,
      connection_id uuid NOT NULL,
      generation integer NOT NULL CHECK (generation > 0),
      actor_id uuid NOT NULL REFERENCES users(id),
      action text NOT NULL CHECK (length(action) BETWEEN 1 AND 64),
      created_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY (workspace_id, connection_id) REFERENCES provider_connections(workspace_id, id) ON DELETE CASCADE
    );
    CREATE INDEX provider_connection_audit_history_idx
      ON provider_connection_audit_events (workspace_id, connection_id, created_at DESC, id DESC);

    ALTER TABLE execution_model_calls
      ADD COLUMN provider_connection_id uuid,
      ADD COLUMN provider_credential_generation integer,
      ADD CONSTRAINT execution_model_call_connection_identity_check CHECK (
        (provider_connection_id IS NULL AND provider_credential_generation IS NULL)
        OR (provider_connection_id IS NOT NULL AND provider_credential_generation IS NOT NULL AND provider_credential_generation > 0)
      ),
      ADD CONSTRAINT execution_model_call_connection_workspace_fkey
        FOREIGN KEY (workspace_id, provider_connection_id) REFERENCES provider_connections(workspace_id, id);

    CREATE FUNCTION protect_model_call_connection_identity() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.provider_connection_id IS DISTINCT FROM OLD.provider_connection_id
        OR NEW.provider_credential_generation IS DISTINCT FROM OLD.provider_credential_generation THEN
        RAISE EXCEPTION 'Model call connection identity is immutable';
      END IF;
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER execution_model_calls_connection_identity_immutable
      BEFORE UPDATE ON execution_model_calls
      FOR EACH ROW EXECUTE FUNCTION protect_model_call_connection_identity()
  `.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`
    DO $$
    BEGIN
      IF EXISTS (SELECT 1 FROM provider_connections) THEN
        RAISE EXCEPTION 'Provider connection history exists. Retain the managed provider schema.';
      END IF;
    END;
    $$;
    DROP TRIGGER execution_model_calls_connection_identity_immutable ON execution_model_calls;
    DROP FUNCTION protect_model_call_connection_identity();
    ALTER TABLE execution_model_calls
      DROP COLUMN provider_connection_id,
      DROP COLUMN provider_credential_generation;
    DROP TABLE provider_connection_audit_events;
    DROP TABLE provider_connection_checks;
    DROP TABLE provider_connection_credentials;
    DROP TABLE provider_keyring_verifiers;
    DROP TABLE provider_connections
  `.execute(db);
}
