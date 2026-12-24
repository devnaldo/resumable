import { sql, type Kysely } from 'kysely';
import type { Database } from '../types.js';

export async function up(db: Kysely<Database>): Promise<void> {
  await db.schema
    .createTable('model_pricing')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('provider', 'text', (column) => column.notNull())
    .addColumn('model', 'text', (column) => column.notNull())
    .addColumn('version', 'integer', (column) => column.notNull())
    .addColumn('input_micros_per_million_tokens', 'bigint', (column) => column.notNull())
    .addColumn('output_micros_per_million_tokens', 'bigint', (column) => column.notNull())
    .addColumn('active', 'boolean', (column) => column.notNull().defaultTo(false))
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addCheckConstraint('model_pricing_version_positive', sql`version >= 1`)
    .addCheckConstraint('model_pricing_provider_length', sql`length(provider) between 1 and 100`)
    .addCheckConstraint('model_pricing_model_length', sql`length(model) between 1 and 200`)
    .addCheckConstraint(
      'model_pricing_nonnegative',
      sql`input_micros_per_million_tokens >= 0 and output_micros_per_million_tokens >= 0`,
    )
    .addUniqueConstraint('model_pricing_provider_model_version_unique', [
      'provider',
      'model',
      'version',
    ])
    .execute();

  await sql`
    CREATE UNIQUE INDEX model_pricing_active_unique
      ON model_pricing (provider, model)
      WHERE active;
  `.execute(db);

  await db.schema
    .createTable('run_budgets')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('token_limit', 'integer')
    .addColumn('cost_limit_micros', 'bigint')
    .addColumn('model_call_limit', 'integer')
    .addColumn('tool_call_limit', 'integer')
    .addColumn('reserved_tokens', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('reserved_cost_micros', 'bigint', (column) => column.notNull().defaultTo(0))
    .addColumn('used_tokens', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('used_cost_micros', 'bigint', (column) => column.notNull().defaultTo(0))
    .addColumn('model_calls', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('tool_calls', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('updated_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addCheckConstraint(
      'run_budgets_limits_nonnegative',
      sql`(token_limit is null or token_limit >= 0)
        and (cost_limit_micros is null or cost_limit_micros >= 0)
        and (model_call_limit is null or model_call_limit >= 0)
        and (tool_call_limit is null or tool_call_limit >= 0)`,
    )
    .addCheckConstraint(
      'run_budgets_counters_nonnegative',
      sql`reserved_tokens >= 0 and reserved_cost_micros >= 0
        and used_tokens >= 0 and used_cost_micros >= 0
        and model_calls >= 0 and tool_calls >= 0`,
    )
    .addUniqueConstraint('run_budgets_run_unique', ['run_id'])
    .execute();

  await sql`
    ALTER TABLE run_budgets
      ADD CONSTRAINT run_budgets_run_fk
        FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id);
  `.execute(db);

  await db.schema
    .createTable('run_budget_reservations')
    .addColumn('id', 'uuid', (column) => column.primaryKey().defaultTo(sql`gen_random_uuid()`))
    .addColumn('workspace_id', 'uuid', (column) => column.notNull())
    .addColumn('run_id', 'uuid', (column) => column.notNull())
    .addColumn('reservation_key', 'text', (column) => column.notNull())
    .addColumn('kind', 'text', (column) => column.notNull())
    .addColumn('pricing_id', 'uuid')
    .addColumn('status', 'text', (column) => column.notNull().defaultTo('reserved'))
    .addColumn('estimated_tokens', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('estimated_cost_micros', 'bigint', (column) => column.notNull().defaultTo(0))
    .addColumn('reserved_tokens', 'integer', (column) => column.notNull().defaultTo(0))
    .addColumn('reserved_cost_micros', 'bigint', (column) => column.notNull().defaultTo(0))
    .addColumn('actual_tokens', 'integer')
    .addColumn('actual_cost_micros', 'bigint')
    .addColumn('usage_source', 'text')
    .addColumn('cost_source', 'text')
    .addColumn('created_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('updated_at', 'timestamptz', (column) =>
      column.notNull().defaultTo(sql`clock_timestamp()`),
    )
    .addColumn('finished_at', 'timestamptz')
    .addCheckConstraint('run_budget_reservations_kind', sql`kind in ('model', 'tool')`)
    .addCheckConstraint(
      'run_budget_reservations_status',
      sql`status in ('reserved', 'reconciled', 'released', 'unknown')`,
    )
    .addCheckConstraint(
      'run_budget_reservations_usage_source',
      sql`usage_source is null or usage_source in ('provider', 'estimate', 'none')`,
    )
    .addCheckConstraint(
      'run_budget_reservations_cost_source',
      sql`cost_source is null or cost_source in ('pricing_estimate', 'unknown', 'none')`,
    )
    .addCheckConstraint(
      'run_budget_reservations_amounts_nonnegative',
      sql`estimated_tokens >= 0 and estimated_cost_micros >= 0
        and reserved_tokens >= 0 and reserved_cost_micros >= 0
        and (actual_tokens is null or actual_tokens >= 0)
        and (actual_cost_micros is null or actual_cost_micros >= 0)`,
    )
    .addCheckConstraint(
      'run_budget_reservations_key_length',
      sql`length(reservation_key) between 1 and 300`,
    )
    .addUniqueConstraint('run_budget_reservations_key_unique', ['reservation_key'])
    .execute();

  await sql`
    ALTER TABLE run_budget_reservations
      ADD CONSTRAINT run_budget_reservations_run_fk
        FOREIGN KEY (run_id, workspace_id) REFERENCES workflow_runs (id, workspace_id),
      ADD CONSTRAINT run_budget_reservations_pricing_fk
        FOREIGN KEY (pricing_id) REFERENCES model_pricing (id);

    INSERT INTO run_budgets (workspace_id, run_id)
      SELECT workspace_id, id FROM workflow_runs
      ON CONFLICT (run_id) DO NOTHING;

    CREATE INDEX run_budget_reservations_run_idx
      ON run_budget_reservations (run_id, created_at, id);
    CREATE INDEX run_budget_reservations_reserved_idx
      ON run_budget_reservations (run_id)
      WHERE status = 'reserved';

    CREATE FUNCTION enforce_budget_reservation_update()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF OLD.status <> 'reserved' AND NEW IS DISTINCT FROM OLD THEN
        RAISE EXCEPTION 'terminal budget reservation is immutable';
      END IF;
      IF ROW(NEW.id, NEW.workspace_id, NEW.run_id, NEW.reservation_key, NEW.kind,
             NEW.pricing_id, NEW.estimated_tokens, NEW.estimated_cost_micros, NEW.created_at)
        IS DISTINCT FROM
         ROW(OLD.id, OLD.workspace_id, OLD.run_id, OLD.reservation_key, OLD.kind,
             OLD.pricing_id, OLD.estimated_tokens, OLD.estimated_cost_micros, OLD.created_at) THEN
        RAISE EXCEPTION 'budget reservation identity is immutable';
      END IF;
      IF NEW.status <> OLD.status AND NOT (
        OLD.status = 'reserved' AND NEW.status IN ('reconciled', 'released', 'unknown')
      ) THEN
        RAISE EXCEPTION 'invalid budget reservation transition';
      END IF;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER run_budget_reservations_validate_update
      BEFORE UPDATE ON run_budget_reservations
      FOR EACH ROW EXECUTE FUNCTION enforce_budget_reservation_update();

    CREATE FUNCTION reject_budget_reservation_delete()
    RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'budget reservations are immutable history';
    END;
    $$;

    CREATE TRIGGER run_budget_reservations_no_delete
      BEFORE DELETE OR TRUNCATE ON run_budget_reservations
      FOR EACH STATEMENT EXECUTE FUNCTION reject_budget_reservation_delete();
  `.execute(db);
}

export async function down(db: Kysely<Database>): Promise<void> {
  await sql`
    DROP TRIGGER IF EXISTS run_budget_reservations_no_delete ON run_budget_reservations;
    DROP FUNCTION IF EXISTS reject_budget_reservation_delete();
    DROP TRIGGER IF EXISTS run_budget_reservations_validate_update ON run_budget_reservations;
    DROP FUNCTION IF EXISTS enforce_budget_reservation_update();
    DROP TABLE IF EXISTS run_budget_reservations;
    DROP TABLE IF EXISTS run_budgets;
    DROP TABLE IF EXISTS model_pricing;
  `.execute(db);
}
