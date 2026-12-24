import type { Migration, MigrationProvider } from 'kysely/migration';
import * as createAppMetadata from './0001_create_app_metadata.js';
import * as createAuthTables from './0002_create_auth_tables.js';
import * as createWorkflowTables from './0003_create_workflow_tables.js';
import * as adjustWorkflowDefinitionSize from './0004_adjust_workflow_definition_size.js';
import * as enforceWorkspaceOwnership from './0005_enforce_workspace_ownership.js';
import * as enforceWorkflowVersionImmutability from './0006_enforce_workflow_version_immutability.js';
import * as createExecutionTables from './0007_create_execution_tables.js';
import * as addTaskEffectSafety from './0008_add_task_effect_safety.js';
import * as hardenExecutionInvariants from './0009_harden_execution_invariants.js';
import * as createExecutionModelCalls from './0010_create_execution_model_calls.js';
import * as createAgentTables from './0011_create_agent_tables.js';
import * as createBudgetTables from './0012_create_budget_tables.js';
import * as createExecutionReplays from './0013_create_execution_replays.js';
import * as addBudgetReservationSource from './0014_budget_reservation_source.js';
import * as createApprovalsAndResolutions from './0015_create_approvals_and_resolutions.js';
import * as allowOperatorTaskRearm from './0016_allow_operator_task_rearm.js';

import * as createWorkflowEditorTables from './0017_create_workflow_editor_tables.js';
import * as createProviderConnections from './0018_create_provider_connections.js';

const migrations: Record<string, Migration> = {
  '0001_create_app_metadata': createAppMetadata,
  '0002_create_auth_tables': createAuthTables,
  '0003_create_workflow_tables': createWorkflowTables,
  '0004_adjust_workflow_definition_size': adjustWorkflowDefinitionSize,
  '0005_enforce_workspace_ownership': enforceWorkspaceOwnership,
  '0006_enforce_workflow_version_immutability': enforceWorkflowVersionImmutability,
  '0007_create_execution_tables': createExecutionTables,
  '0008_add_task_effect_safety': addTaskEffectSafety,
  '0009_harden_execution_invariants': hardenExecutionInvariants,
  '0010_create_execution_model_calls': createExecutionModelCalls,
  '0011_create_agent_tables': createAgentTables,
  '0012_create_budget_tables': createBudgetTables,
  '0013_create_execution_replays': createExecutionReplays,
  '0014_budget_reservation_source': addBudgetReservationSource,
  '0015_create_approvals_and_resolutions': createApprovalsAndResolutions,
  '0016_allow_operator_task_rearm': allowOperatorTaskRearm,
  '0017_create_workflow_editor_tables': createWorkflowEditorTables,
  '0018_create_provider_connections': createProviderConnections,
};

/**
 * Static provider keeps migration imports explicit and ESM/NodeNext-safe.
 * Adding a migration requires adding its import here.
 */
export class StaticMigrationProvider implements MigrationProvider {
  async getMigrations(): Promise<Record<string, Migration>> {
    return migrations;
  }
}
