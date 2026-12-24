import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import {
  validateWorkflowDefinition,
  type WorkflowGraphSummary,
  type WorkflowValidationIssue,
  type WorkflowValidationResult,
} from '@resumable/engine';
import type { Database, DatabaseClient } from '@resumable/database';
import { isPostgresText } from '../common/validation/zod.js';
import type { PublishDraftInput, SaveDraftInput, WorkflowLayout } from './workflow.schemas.js';
import { requireActiveSession } from '../auth/active-session.js';
import type { AuthPrincipal } from '../auth/auth.types.js';
import { DATABASE_CLIENT } from '../database/database.constants.js';
import { sha256Hex } from '../auth/token.js';
import { canonicalJson } from './canonical-json.js';
import { jsonbTextSize } from './jsonb-text-size.js';

const MAX_JSONB_TEXT_BYTES = 131_072;

export interface WorkflowSummary {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  updatedAt: string;
  versionCount: number;
  latestVersion: number | null;
}

export interface WorkflowVersionSummary {
  id: string;
  workflowId: string;
  version: number;
  definitionHash: string;
  createdBy: string;
  createdAt: string;
}

export interface WorkflowVersionDetail extends WorkflowVersionSummary {
  definition: unknown;
  layout?: WorkflowLayout;
}

export interface CreatedWorkflowVersion {
  version: WorkflowVersionSummary;
  graph: WorkflowGraphSummary;
}

export type ValidationResponse =
  | { valid: true; graph: WorkflowGraphSummary }
  | { valid: false; issues: WorkflowValidationIssue[] };

interface WorkflowAggregateRow {
  id: string;
  name: string;
  description: string;
  created_at: Date;
  updated_at: Date;
  version_count: string;
  latest_version: number | null;
}

interface VersionRow {
  id: string;
  workflow_id: string;
  version: number;
  definition_hash: string;
  created_by: string;
  created_at: Date;
}

function toIso(value: Date | string): string {
  return new Date(value).toISOString();
}

function toWorkflow(row: WorkflowAggregateRow): WorkflowSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    versionCount: Number(row.version_count),
    latestVersion: row.latest_version === null ? null : Number(row.latest_version),
  };
}

function toVersion(row: VersionRow): WorkflowVersionSummary {
  return {
    id: row.id,
    workflowId: row.workflow_id,
    version: row.version,
    definitionHash: row.definition_hash,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
  };
}

function isCheckViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23514'
  );
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}

@Injectable()
export class WorkflowsService {
  constructor(@Inject(DATABASE_CLIENT) private readonly database: DatabaseClient) {}

  async createWorkflow(
    workspaceId: string,
    principal: AuthPrincipal,
    name: string,
    description: string,
  ): Promise<WorkflowSummary> {
    try {
      const row = await this.database.db.transaction().execute(async (trx) => {
        await this.authorizeWrite(trx, workspaceId, principal);
        return trx
          .insertInto('workflows')
          .values({
            workspace_id: workspaceId,
            created_by: principal.user.id,
            name,
            description,
          })
          .returning(['id', 'name', 'description', 'created_at', 'updated_at'])
          .executeTakeFirstOrThrow();
      });

      return {
        id: row.id,
        name: row.name,
        description: row.description,
        createdAt: toIso(row.created_at),
        updatedAt: toIso(row.updated_at),
        versionCount: 0,
        latestVersion: null,
      };
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('A workflow with this name already exists in the workspace.');
      }
      throw error;
    }
  }

  async listWorkflows(workspaceId: string): Promise<WorkflowSummary[]> {
    const rows = await this.database.db
      .selectFrom('workflows')
      .leftJoin('workflow_versions as versions', 'versions.workflow_id', 'workflows.id')
      .select([
        'workflows.id',
        'workflows.name',
        'workflows.description',
        'workflows.created_at',
        'workflows.updated_at',
        sql<string>`count(versions.id)`.as('version_count'),
        sql<number | null>`max(versions.version)`.as('latest_version'),
      ])
      .where('workflows.workspace_id', '=', workspaceId)
      .groupBy([
        'workflows.id',
        'workflows.name',
        'workflows.description',
        'workflows.created_at',
        'workflows.updated_at',
      ])
      .orderBy('workflows.name', 'asc')
      .orderBy('workflows.id', 'asc')
      .execute();

    return rows.map((row) => toWorkflow(row as WorkflowAggregateRow));
  }

  async getWorkflow(workspaceId: string, workflowId: string): Promise<WorkflowSummary> {
    const row = await this.database.db
      .selectFrom('workflows')
      .leftJoin('workflow_versions as versions', 'versions.workflow_id', 'workflows.id')
      .select([
        'workflows.id',
        'workflows.name',
        'workflows.description',
        'workflows.created_at',
        'workflows.updated_at',
        sql<string>`count(versions.id)`.as('version_count'),
        sql<number | null>`max(versions.version)`.as('latest_version'),
      ])
      .where('workflows.workspace_id', '=', workspaceId)
      .where('workflows.id', '=', workflowId)
      .groupBy([
        'workflows.id',
        'workflows.name',
        'workflows.description',
        'workflows.created_at',
        'workflows.updated_at',
      ])
      .executeTakeFirst();

    if (!row) {
      throw new NotFoundException('Workflow not found.');
    }

    return toWorkflow(row as WorkflowAggregateRow);
  }

  async createVersion(
    workspaceId: string,
    workflowId: string,
    principal: AuthPrincipal,
    definition: unknown,
  ): Promise<CreatedWorkflowVersion> {
    const validation = this.validDefinition(definition);
    try {
      return await this.database.db.transaction().execute(async (trx) => {
        await this.lockWorkflow(trx, workspaceId, workflowId, principal);
        const head = await this.readHead(trx, workflowId);
        return this.insertVersion(trx, workspaceId, workflowId, principal, head, validation);
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictException('Workflow version was created concurrently. Retry.');
      }
      if (isCheckViolation(error)) {
        throw new BadRequestException('Workflow definition exceeds storage limits.');
      }
      throw error;
    }
  }

  async getDraft(workspaceId: string, workflowId: string, principal: AuthPrincipal) {
    return this.database.db.transaction().execute(async (trx) => {
      this.requireBrowserSession(principal);
      await this.lockWorkflow(trx, workspaceId, workflowId, principal);
      const row = await trx
        .selectFrom('workflow_drafts')
        .selectAll()
        .where('workflow_id', '=', workflowId)
        .executeTakeFirst();
      return {
        draft: row ? this.presentDraft(row) : null,
        head: await this.readHead(trx, workflowId),
      };
    });
  }

  async saveDraft(
    workspaceId: string,
    workflowId: string,
    principal: AuthPrincipal,
    input: SaveDraftInput,
  ) {
    this.requireBrowserSession(principal);
    const definition = this.serializeDraft(input.definition);
    const layout = JSON.stringify(input.layout);
    if (jsonbTextSize(input.layout) > 16_384)
      throw new BadRequestException('Canvas layout exceeds storage limits.');
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockWorkflow(trx, workspaceId, workflowId, principal);
      const current = await trx
        .selectFrom('workflow_drafts')
        .select('revision')
        .where('workflow_id', '=', workflowId)
        .executeTakeFirst();
      if ((current?.revision ?? 0) !== input.expectedRevision) {
        throw new ConflictException('The draft revision changed.');
      }
      const head = await this.readHead(trx, workflowId);
      if (input.sourceVersion !== null && (head === null || input.sourceVersion > head)) {
        throw new BadRequestException('Draft source version does not exist.');
      }
      const row = await trx
        .insertInto('workflow_drafts')
        .values({
          workflow_id: workflowId,
          revision: input.expectedRevision + 1,
          source_version: input.sourceVersion,
          definition,
          layout,
          updated_by: principal.user.id,
          updated_at: new Date().toISOString(),
        })
        .onConflict((conflict) =>
          conflict.column('workflow_id').doUpdateSet(({ ref }) => ({
            revision: ref('excluded.revision'),
            source_version: ref('excluded.source_version'),
            definition: ref('excluded.definition'),
            layout: ref('excluded.layout'),
            updated_by: ref('excluded.updated_by'),
            updated_at: ref('excluded.updated_at'),
          })),
        )
        .returningAll()
        .executeTakeFirstOrThrow();
      return { draft: this.presentDraft(row), head };
    });
  }

  async publishDraft(
    workspaceId: string,
    workflowId: string,
    principal: AuthPrincipal,
    input: PublishDraftInput,
  ) {
    this.requireBrowserSession(principal);
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockWorkflow(trx, workspaceId, workflowId, principal);
      const receipt = await trx
        .selectFrom('workflow_version_layouts as layout')
        .innerJoin('workflow_versions as versions', (join) =>
          join
            .onRef('layout.workflow_id', '=', 'versions.workflow_id')
            .onRef('layout.version', '=', 'versions.version'),
        )
        .selectAll('versions')
        .select('layout.expected_head')
        .where('layout.workflow_id', '=', workflowId)
        .where('layout.draft_revision', '=', input.expectedRevision)
        .executeTakeFirst();
      if (receipt) {
        if (receipt.expected_head !== input.expectedHead) {
          throw new ConflictException(
            'This revision was already published against a different head.',
          );
        }
        return {
          version: toVersion(receipt),
          graph: this.validDefinition(receipt.definition).graph,
        };
      }
      const draft = await trx
        .selectFrom('workflow_drafts')
        .selectAll()
        .where('workflow_id', '=', workflowId)
        .executeTakeFirst();
      if (!draft || draft.revision !== input.expectedRevision) {
        throw new ConflictException('The draft revision changed.');
      }
      const head = await this.readHead(trx, workflowId);
      if (head !== input.expectedHead) throw new ConflictException('The published head changed.');
      const validated = this.validDefinition(draft.definition);
      const result = await this.insertVersion(
        trx,
        workspaceId,
        workflowId,
        principal,
        head,
        validated,
      );
      const nodeIds = new Set(validated.definition.nodes.map((node) => node.id));
      const positions = Object.fromEntries(
        Object.entries(draft.layout).filter(([id]) => nodeIds.has(id)),
      );
      await trx
        .insertInto('workflow_version_layouts')
        .values({
          workflow_id: workflowId,
          version: result.version.version,
          draft_revision: draft.revision,
          expected_head: head,
          layout: JSON.stringify(positions),
        })
        .execute();
      await trx
        .updateTable('workflow_drafts')
        .set({
          source_version: result.version.version,
          revision: draft.revision + 1,
          updated_at: new Date().toISOString(),
          updated_by: principal.user.id,
        })
        .where('workflow_id', '=', workflowId)
        .execute();
      return result;
    });
  }

  private presentDraft(row: {
    definition: unknown;
    layout: WorkflowLayout;
    source_version: number | null;
    revision: number;
    updated_by: string;
    updated_at: Date;
  }) {
    return {
      definition: row.definition,
      layout: row.layout,
      sourceVersion: row.source_version,
      revision: row.revision,
      updatedBy: row.updated_by,
      updatedAt: toIso(row.updated_at),
    };
  }

  private serializeDraft(definition: unknown): string {
    function jsonSafe(value: unknown, depth: number): boolean {
      if (depth > 32) return false;
      if (typeof value === 'string') return isPostgresText(value);
      if (typeof value === 'number') return Number.isFinite(value);
      if (typeof value === 'boolean' || value === null) return true;
      if (Array.isArray(value)) return value.every((item) => jsonSafe(item, depth + 1));
      return (
        typeof value === 'object' &&
        Object.entries(value).every(
          ([key, item]) => isPostgresText(key) && jsonSafe(item, depth + 1),
        )
      );
    }
    if (!jsonSafe(definition, 0))
      throw new BadRequestException('Draft must contain PostgreSQL-safe JSON.');
    const serialized = JSON.stringify(definition);
    if (
      Buffer.byteLength(serialized, 'utf8') > 65_536 ||
      jsonbTextSize(definition) > MAX_JSONB_TEXT_BYTES
    ) {
      throw new BadRequestException('Draft definition exceeds storage limits.');
    }
    return serialized;
  }

  private requireBrowserSession(principal: AuthPrincipal): void {
    if (principal.type !== 'session')
      throw new ForbiddenException('This operation requires a browser session.');
  }

  private async lockWorkflow(
    trx: Transaction<Database>,
    workspaceId: string,
    workflowId: string,
    principal: AuthPrincipal,
  ) {
    await this.authorizeWrite(trx, workspaceId, principal);
    const row = await trx
      .selectFrom('workflows')
      .select('id')
      .where('id', '=', workflowId)
      .where('workspace_id', '=', workspaceId)
      .forUpdate()
      .executeTakeFirst();
    if (!row) throw new NotFoundException('Workflow not found.');
  }

  private async readHead(trx: Transaction<Database>, workflowId: string): Promise<number | null> {
    const result = await trx
      .selectFrom('workflow_versions')
      .select(sql<number | null>`max(version)`.as('head'))
      .where('workflow_id', '=', workflowId)
      .executeTakeFirstOrThrow();
    return result.head;
  }

  private async insertVersion(
    trx: Transaction<Database>,
    workspaceId: string,
    workflowId: string,
    principal: AuthPrincipal,
    head: number | null,
    validation: Extract<WorkflowValidationResult, { valid: true }>,
  ): Promise<CreatedWorkflowVersion> {
    const managed = validation.definition.nodes.flatMap((node) =>
      (node.type === 'llm' || node.type === 'agent') && node.config.connectionId
        ? [{ id: node.config.connectionId, provider: node.config.provider }]
        : [],
    );
    if (managed.length > 0) {
      const rows = await trx
        .selectFrom('provider_connections')
        .select(['id', 'provider'])
        .where('workspace_id', '=', workspaceId)
        .where('state', '=', 'enabled')
        .where('id', 'in', [...new Set(managed.map(({ id }) => id))])
        .orderBy('id')
        .forShare()
        .execute();
      const providers = new Map(rows.map(({ id, provider }) => [id, provider]));
      if (managed.some(({ id, provider }) => providers.get(id) !== provider)) {
        throw new ConflictException(
          'A provider connection is unavailable. Select an enabled workspace connection before publishing.',
        );
      }
    }
    const row = await trx
      .insertInto('workflow_versions')
      .values({
        workflow_id: workflowId,
        version: (head ?? 0) + 1,
        definition: validation.definition,
        definition_hash: sha256Hex(canonicalJson(validation.definition)),
        created_by: principal.user.id,
      })
      .returning(['id', 'workflow_id', 'version', 'definition_hash', 'created_by', 'created_at'])
      .executeTakeFirstOrThrow();
    await trx
      .updateTable('workflows')
      .set({ updated_at: new Date().toISOString() })
      .where('id', '=', workflowId)
      .execute();
    return { version: toVersion(row), graph: validation.graph };
  }

  private validDefinition(definition: unknown): Extract<WorkflowValidationResult, { valid: true }> {
    const validation = this.validate(definition);
    if (!validation.valid) throw new BadRequestException(this.validationMessage(validation.issues));
    return validation;
  }

  async listVersions(workspaceId: string, workflowId: string): Promise<WorkflowVersionSummary[]> {
    await this.assertWorkflowExists(workspaceId, workflowId);

    const rows = await this.database.db
      .selectFrom('workflow_versions as versions')
      .innerJoin('workflows', 'workflows.id', 'versions.workflow_id')
      .select([
        'versions.id',
        'versions.workflow_id',
        'versions.version',
        'versions.definition_hash',
        'versions.created_by',
        'versions.created_at',
      ])
      .where('workflows.workspace_id', '=', workspaceId)
      .where('versions.workflow_id', '=', workflowId)
      .orderBy('versions.version', 'desc')
      .execute();

    return rows.map((row) => toVersion(row as VersionRow));
  }

  async getVersion(
    workspaceId: string,
    workflowId: string,
    version: number,
  ): Promise<WorkflowVersionDetail> {
    const row = await this.database.db
      .selectFrom('workflow_versions as versions')
      .innerJoin('workflows as workflows', 'workflows.id', 'versions.workflow_id')
      .leftJoin('workflow_version_layouts as layout', (join) =>
        join
          .onRef('layout.workflow_id', '=', 'versions.workflow_id')
          .onRef('layout.version', '=', 'versions.version'),
      )
      .select([
        'versions.id',
        'versions.workflow_id',
        'versions.version',
        'versions.definition',
        'layout.layout',
        'versions.definition_hash',
        'versions.created_by',
        'versions.created_at',
      ])
      .where('workflows.workspace_id', '=', workspaceId)
      .where('workflows.id', '=', workflowId)
      .where('versions.version', '=', version)
      .executeTakeFirst();

    if (!row) {
      throw new NotFoundException('Workflow version not found.');
    }

    return {
      ...toVersion(row as VersionRow),
      definition: row.definition,
      ...(row.layout === null ? {} : { layout: row.layout }),
    };
  }

  validateOnly(definition: unknown): ValidationResponse {
    const result = this.validate(definition);
    if (!result.valid) {
      return { valid: false, issues: result.issues };
    }

    return { valid: true, graph: result.graph };
  }

  private validate(definition: unknown): WorkflowValidationResult {
    const result = validateWorkflowDefinition(definition);
    if (result.valid && jsonbTextSize(result.definition) > MAX_JSONB_TEXT_BYTES) {
      return {
        valid: false,
        issues: [{ path: [], message: 'Workflow definition exceeds storage limits.' }],
      };
    }
    return result;
  }

  private validationMessage(issues: readonly WorkflowValidationIssue[]): string {
    const paths = [...new Set(issues.map((issue) => issue.path.join('.') || 'definition'))].slice(
      0,
      10,
    );

    return `Invalid workflow definition: ${paths.join(', ')}`;
  }

  private async authorizeWrite(
    trx: Transaction<Database>,
    workspaceId: string,
    principal: AuthPrincipal,
  ): Promise<void> {
    // Workspace management takes an incompatible lock on this row first.
    // Shared locks allow independent workflow writes within the workspace.
    const workspace = await trx
      .selectFrom('workspaces')
      .select('id')
      .where('id', '=', workspaceId)
      .forShare()
      .executeTakeFirst();
    if (!workspace) throw new ForbiddenException('Workspace access denied.');

    const membership = await trx
      .selectFrom('workspace_memberships')
      .select('user_id')
      .where('workspace_id', '=', workspaceId)
      .where('user_id', '=', principal.user.id)
      .forShare()
      .executeTakeFirst();
    if (!membership) throw new ForbiddenException('Workspace access denied.');

    if (principal.type === 'apiKey') {
      const key = await trx
        .selectFrom('api_keys')
        .select('scopes')
        .where('id', '=', principal.apiKeyId)
        .where('workspace_id', '=', workspaceId)
        .where('created_by', '=', principal.user.id)
        .where('revoked_at', 'is', null)
        .forShare()
        .executeTakeFirst();
      if (!key) throw new UnauthorizedException('Authentication required.');
      if (!key.scopes.includes('workflows:write')) {
        throw new ForbiddenException('API key scope does not permit this operation.');
      }
    } else {
      await requireActiveSession(trx, principal);
    }
  }

  private async assertWorkflowExists(workspaceId: string, workflowId: string): Promise<void> {
    const workflow = await this.database.db
      .selectFrom('workflows')
      .select('id')
      .where('workspace_id', '=', workspaceId)
      .where('id', '=', workflowId)
      .executeTakeFirst();

    if (!workflow) {
      throw new NotFoundException('Workflow not found.');
    }
  }
}
