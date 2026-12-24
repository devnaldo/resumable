import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sql, type Transaction } from 'kysely';
import type { Database, DatabaseClient, WorkspaceRole } from '@resumable/database';
import { DATABASE_CLIENT } from '../database/database.constants.js';
import { requireActiveSession } from '../auth/active-session.js';
import type { ApiKeyScope, SessionPrincipal } from '../auth/auth.types.js';
import { generateApiKey, sha256Hex } from '../auth/token.js';

export interface WorkspaceDetail {
  id: string;
  name: string;
  role: WorkspaceRole;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceMember {
  userId: string;
  email: string;
  displayName: string;
  role: WorkspaceRole;
  createdAt: string;
}

export interface ApiKeySummary {
  id: string;
  name: string;
  prefix: string;
  scopes: ApiKeyScope[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreatedApiKey {
  apiKey: ApiKeySummary;
  secret: string;
}

interface MemberRow {
  user_id: string;
  email: string;
  display_name: string;
  role: WorkspaceRole;
  created_at: Date;
}

interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

function toIso(value: Date | string): string {
  return new Date(value).toISOString();
}

function toMember(row: MemberRow): WorkspaceMember {
  return {
    userId: row.user_id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    createdAt: toIso(row.created_at),
  };
}

function toApiKey(row: ApiKeyRow): ApiKeySummary {
  return {
    id: row.id,
    name: row.name,
    prefix: row.key_prefix,
    scopes: row.scopes as ApiKeyScope[],
    createdAt: toIso(row.created_at),
    lastUsedAt: row.last_used_at ? toIso(row.last_used_at) : null,
    revokedAt: row.revoked_at ? toIso(row.revoked_at) : null,
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === '23505'
  );
}

function isOwnerInvariantViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === 'P0001' &&
    String((error as { message?: unknown }).message).includes('owner')
  );
}

@Injectable()
export class WorkspacesService {
  constructor(@Inject(DATABASE_CLIENT) private readonly database: DatabaseClient) {}

  async createWorkspace(actor: SessionPrincipal, name: string): Promise<WorkspaceDetail> {
    return this.database.db.transaction().execute(async (trx) => {
      await requireActiveSession(trx, actor);

      const workspace = await trx
        .insertInto('workspaces')
        .values({ name, created_by: actor.user.id })
        .returning(['id', 'name', 'created_at', 'updated_at'])
        .executeTakeFirstOrThrow();

      await trx
        .insertInto('workspace_memberships')
        .values({ workspace_id: workspace.id, user_id: actor.user.id, role: 'owner' })
        .execute();

      return {
        id: workspace.id,
        name: workspace.name,
        role: 'owner',
        createdAt: toIso(workspace.created_at),
        updatedAt: toIso(workspace.updated_at),
      };
    });
  }

  async listWorkspaces(userId: string): Promise<WorkspaceDetail[]> {
    const rows = await this.database.db
      .selectFrom('workspace_memberships as memberships')
      .innerJoin('workspaces as workspaces', 'workspaces.id', 'memberships.workspace_id')
      .select([
        'workspaces.id as id',
        'workspaces.name as name',
        'memberships.role as role',
        'workspaces.created_at as created_at',
        'workspaces.updated_at as updated_at',
      ])
      .where('memberships.user_id', '=', userId)
      .orderBy('workspaces.name', 'asc')
      .orderBy('workspaces.id', 'asc')
      .execute();

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      role: row.role as WorkspaceRole,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    }));
  }

  async getWorkspace(workspaceId: string, role: WorkspaceRole): Promise<WorkspaceDetail> {
    const row = await this.database.db
      .selectFrom('workspaces')
      .select(['id', 'name', 'created_at', 'updated_at'])
      .where('id', '=', workspaceId)
      .executeTakeFirst();

    if (!row) {
      throw new NotFoundException('Workspace not found.');
    }

    return {
      id: row.id,
      name: row.name,
      role,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    };
  }

  async listMembers(workspaceId: string): Promise<WorkspaceMember[]> {
    const rows = await this.database.db
      .selectFrom('workspace_memberships as memberships')
      .innerJoin('users as users', 'users.id', 'memberships.user_id')
      .select([
        'users.id as user_id',
        'users.email as email',
        'users.display_name as display_name',
        'memberships.role as role',
        'memberships.created_at as created_at',
      ])
      .where('memberships.workspace_id', '=', workspaceId)
      .orderBy('users.email', 'asc')
      .execute();

    return rows.map((row) => toMember(row as MemberRow));
  }

  async addMember(
    workspaceId: string,
    actor: SessionPrincipal,
    email: string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockOwnedWorkspace(trx, workspaceId, actor);

      const user = await trx
        .selectFrom('users')
        .select(['id', 'email', 'display_name', 'created_at'])
        .where('email', '=', email)
        .executeTakeFirst();

      if (!user) {
        throw new NotFoundException('User not found.');
      }

      try {
        const membership = await trx
          .insertInto('workspace_memberships')
          .values({ workspace_id: workspaceId, user_id: user.id, role })
          .returning('created_at')
          .executeTakeFirstOrThrow();
        return {
          userId: user.id,
          email: user.email,
          displayName: user.display_name,
          role,
          createdAt: toIso(membership.created_at),
        };
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictException('User is already a member of this workspace.');
        }
        throw error;
      }
    });
  }

  async updateMemberRole(
    workspaceId: string,
    actor: SessionPrincipal,
    targetUserId: string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockOwnedWorkspace(trx, workspaceId, actor);

      const target = await trx
        .selectFrom('workspace_memberships as memberships')
        .innerJoin('users as users', 'users.id', 'memberships.user_id')
        .select([
          'users.id as user_id',
          'users.email as email',
          'users.display_name as display_name',
          'memberships.role as role',
          'memberships.created_at as created_at',
        ])
        .where('memberships.workspace_id', '=', workspaceId)
        .where('memberships.user_id', '=', targetUserId)
        .executeTakeFirst();

      if (!target) {
        throw new NotFoundException('Workspace member not found.');
      }

      if (target.role === 'owner' && role !== 'owner') {
        await this.assertAnotherOwnerExists(trx, workspaceId, targetUserId);
      }

      try {
        await trx
          .updateTable('workspace_memberships')
          .set({ role, updated_at: new Date().toISOString() })
          .where('workspace_id', '=', workspaceId)
          .where('user_id', '=', targetUserId)
          .execute();
      } catch (error) {
        if (isOwnerInvariantViolation(error)) {
          throw new ConflictException('Workspace must retain at least one owner.');
        }
        throw error;
      }

      return { ...toMember(target as MemberRow), role };
    });
  }

  async removeMember(
    workspaceId: string,
    actor: SessionPrincipal,
    targetUserId: string,
  ): Promise<void> {
    await this.database.db.transaction().execute(async (trx) => {
      await this.lockOwnedWorkspace(trx, workspaceId, actor);

      const target = await trx
        .selectFrom('workspace_memberships')
        .select(['role'])
        .where('workspace_id', '=', workspaceId)
        .where('user_id', '=', targetUserId)
        .executeTakeFirst();

      if (!target) {
        throw new NotFoundException('Workspace member not found.');
      }

      if (target.role === 'owner') {
        await this.assertAnotherOwnerExists(trx, workspaceId, targetUserId);
      }

      try {
        await trx
          .deleteFrom('workspace_memberships')
          .where('workspace_id', '=', workspaceId)
          .where('user_id', '=', targetUserId)
          .execute();
      } catch (error) {
        if (isOwnerInvariantViolation(error)) {
          throw new ConflictException('Workspace must retain at least one owner.');
        }
        throw error;
      }
    });
  }

  async createApiKey(
    workspaceId: string,
    actor: SessionPrincipal,
    name: string,
    scopes: ApiKeyScope[],
  ): Promise<CreatedApiKey> {
    return this.database.db.transaction().execute(async (trx) => {
      await this.lockOwnedWorkspace(trx, workspaceId, actor);

      const generated = generateApiKey();

      const row = await trx
        .insertInto('api_keys')
        .values({
          workspace_id: workspaceId,
          created_by: actor.user.id,
          name,
          key_prefix: generated.prefix,
          key_hash: sha256Hex(generated.token),
          scopes,
        })
        .returning([
          'id',
          'name',
          'key_prefix',
          'scopes',
          'created_at',
          'last_used_at',
          'revoked_at',
        ])
        .executeTakeFirstOrThrow();

      return {
        apiKey: toApiKey(row as ApiKeyRow),
        secret: generated.token,
      };
    });
  }

  async listApiKeys(workspaceId: string): Promise<ApiKeySummary[]> {
    const rows = await this.database.db
      .selectFrom('api_keys')
      .select(['id', 'name', 'key_prefix', 'scopes', 'created_at', 'last_used_at', 'revoked_at'])
      .where('workspace_id', '=', workspaceId)
      .orderBy('created_at', 'desc')
      .execute();

    return rows.map((row) => toApiKey(row as ApiKeyRow));
  }

  async revokeApiKey(
    workspaceId: string,
    actor: SessionPrincipal,
    apiKeyId: string,
  ): Promise<void> {
    await this.database.db.transaction().execute(async (trx) => {
      await this.lockOwnedWorkspace(trx, workspaceId, actor);

      const result = await trx
        .updateTable('api_keys')
        .set({ revoked_at: new Date().toISOString() })
        .where('id', '=', apiKeyId)
        .where('workspace_id', '=', workspaceId)
        .where('revoked_at', 'is', null)
        .executeTakeFirst();

      if (Number(result.numUpdatedRows) === 0) {
        throw new NotFoundException('API key not found.');
      }
    });
  }

  private async lockOwnedWorkspace(
    trx: Transaction<Database>,
    workspaceId: string,
    actor: SessionPrincipal,
  ): Promise<void> {
    const workspace = await trx
      .selectFrom('workspaces')
      .select('id')
      .where('id', '=', workspaceId)
      .forNoKeyUpdate()
      .executeTakeFirst();
    if (!workspace) {
      throw new ForbiddenException('Workspace access denied.');
    }

    await requireActiveSession(trx, actor);
    const membership = await trx
      .selectFrom('workspace_memberships')
      .select('role')
      .where('workspace_id', '=', workspaceId)
      .where('user_id', '=', actor.user.id)
      .executeTakeFirst();

    if (!membership || membership.role !== 'owner') {
      throw new ForbiddenException('Workspace role does not permit this operation.');
    }
  }

  private async assertAnotherOwnerExists(
    trx: Transaction<Database>,
    workspaceId: string,
    excludedUserId: string,
  ): Promise<void> {
    const remaining = await trx
      .selectFrom('workspace_memberships')
      .select(sql<string>`count(*)`.as('count'))
      .where('workspace_id', '=', workspaceId)
      .where('role', '=', 'owner')
      .where('user_id', '!=', excludedUserId)
      .executeTakeFirstOrThrow();

    if (Number(remaining.count) === 0) {
      throw new ConflictException('Workspace must retain at least one owner.');
    }
  }
}
