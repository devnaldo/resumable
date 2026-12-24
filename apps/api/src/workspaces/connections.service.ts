import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  assertProviderKeyring,
  encryptProviderCredential,
  loadProviderKeyring,
  type Database,
  type DatabaseClient,
} from '@resumable/database';
import { randomUUID } from 'node:crypto';
import type { Transaction } from 'kysely';
import { authorizeWorkspaceScope } from '../auth/workspace-authorization.js';
import type { SessionPrincipal } from '../auth/auth.types.js';
import { DATABASE_CLIENT } from '../database/database.constants.js';

type Provider = 'gemini' | 'openai';
type Action = 'rename' | 'rotate' | 'enable' | 'disable' | 'revoke' | 'delete';
const connectionFields = [
  'id',
  'workspace_id',
  'name',
  'provider',
  'state',
  'revision',
  'credential_generation',
] as const;
const checkFields = ['id', 'state', 'result_code', 'finished_at'] as const;

@Injectable()
export class ConnectionsService {
  constructor(@Inject(DATABASE_CLIENT) private readonly database: DatabaseClient) {}

  async list(workspaceId: string) {
    const rows = await this.database.db
      .selectFrom('provider_connections')
      .select(connectionFields)
      .where('workspace_id', '=', workspaceId)
      .where('state', '!=', 'deleted')
      .orderBy('name')
      .limit(200)
      .execute();
    return Promise.all(rows.map((row) => this.detail(workspaceId, row.id, row)));
  }

  async detail(
    workspaceId: string,
    id: string,
    existing?: Awaited<ReturnType<ConnectionsService['lookup']>>,
  ) {
    const row = existing ?? (await this.lookup(workspaceId, id));
    const check = await this.database.db
      .selectFrom('provider_connection_checks')
      .select(checkFields)
      .where('workspace_id', '=', workspaceId)
      .where('connection_id', '=', id)
      .where('generation', '=', row.credential_generation)
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    return {
      id,
      name: row.name,
      provider: row.provider,
      state: row.state,
      revision: row.revision,
      lastCheck: check ? this.checkView(check) : null,
    };
  }

  private async lookup(workspaceId: string, id: string) {
    const row = await this.database.db
      .selectFrom('provider_connections')
      .select(connectionFields)
      .where('workspace_id', '=', workspaceId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw new NotFoundException('Connection not found.');
    return row;
  }

  private checkView(row: {
    id: string;
    state: string;
    result_code: string | null;
    finished_at: Date | string | null;
  }) {
    return {
      id: row.id,
      state: row.state,
      resultCode: row.result_code,
      finishedAt: row.finished_at,
    };
  }

  private async storeCredential(
    trx: Transaction<Database>,
    workspaceId: string,
    id: string,
    provider: Provider,
    generation: number,
    apiKey: string,
  ) {
    let encrypted;
    try {
      const keyring = await loadProviderKeyring();
      await assertProviderKeyring(trx, keyring);
      encrypted = encryptProviderCredential(
        keyring,
        {
          workspaceId,
          connectionId: id,
          provider,
          generation,
        },
        apiKey,
      );
    } catch {
      throw new ServiceUnavailableException(
        'Provider credential storage is unavailable. Ask your operator to verify the installation keyring.',
      );
    }
    await trx
      .deleteFrom('provider_connection_credentials')
      .where('workspace_id', '=', workspaceId)
      .where('connection_id', '=', id)
      .execute();
    await trx
      .insertInto('provider_connection_credentials')
      .values({
        workspace_id: workspaceId,
        connection_id: id,
        generation,
        ...encrypted,
      })
      .execute();
  }

  async create(
    workspaceId: string,
    actor: SessionPrincipal,
    input: { name: string; provider: Provider; apiKey: string },
  ) {
    const id = randomUUID();
    await this.database.db
      .transaction()
      .execute(async (trx) => {
        await authorizeWorkspaceScope(trx, workspaceId, actor, 'workflows:write', 'owner');
        await trx
          .insertInto('provider_connections')
          .values({
            id,
            workspace_id: workspaceId,
            name: input.name,
            provider: input.provider,
            state: 'enabled',
            revision: 1,
            credential_generation: 1,
            created_by: actor.user.id,
          })
          .execute();
        await this.storeCredential(trx, workspaceId, id, input.provider, 1, input.apiKey);
        await this.audit(trx, workspaceId, id, actor, 1, 'create');
      })
      .catch((error: unknown) => this.conflict(error));
    return this.detail(workspaceId, id);
  }

  async change(
    workspaceId: string,
    id: string,
    actor: SessionPrincipal,
    action: Action,
    input: { expectedRevision: number; name?: string | undefined; apiKey?: string | undefined },
  ) {
    await this.database.db
      .transaction()
      .execute(async (trx) => {
        await authorizeWorkspaceScope(trx, workspaceId, actor, 'workflows:write', 'owner');
        const row = await trx
          .selectFrom('provider_connections')
          .select(connectionFields)
          .where('workspace_id', '=', workspaceId)
          .where('id', '=', id)
          .forUpdate()
          .executeTakeFirst();
        if (!row || row.state === 'deleted') throw new NotFoundException('Connection not found.');
        if (row.revision !== input.expectedRevision)
          throw new ConflictException('Connection changed. Refresh and retry.');
        if (
          (action === 'enable' && row.state !== 'disabled') ||
          (action === 'disable' && row.state !== 'enabled') ||
          (action === 'revoke' && row.state === 'revoked')
        ) {
          throw new ConflictException(
            'This action is unavailable in the current connection state.',
          );
        }
        const generation =
          row.credential_generation +
          (action === 'rotate' || action === 'revoke' || action === 'delete' ? 1 : 0);
        const state =
          action === 'enable'
            ? 'enabled'
            : action === 'disable'
              ? 'disabled'
              : action === 'revoke'
                ? 'revoked'
                : action === 'delete'
                  ? 'deleted'
                  : action === 'rotate' && row.state === 'revoked'
                    ? 'disabled'
                    : row.state;
        await trx
          .updateTable('provider_connections')
          .set({
            name: input.name ?? row.name,
            state,
            credential_generation: generation,
            revision: row.revision + 1,
            updated_at: new Date().toISOString(),
          })
          .where('workspace_id', '=', workspaceId)
          .where('id', '=', id)
          .execute();
        if (action === 'rotate')
          await this.storeCredential(trx, workspaceId, id, row.provider, generation, input.apiKey!);
        if (action === 'revoke' || action === 'delete') {
          await trx
            .deleteFrom('provider_connection_credentials')
            .where('workspace_id', '=', workspaceId)
            .where('connection_id', '=', id)
            .execute();
        }
        await this.audit(trx, workspaceId, id, actor, generation, action);
      })
      .catch((error: unknown) => this.conflict(error));
    return this.detail(workspaceId, id);
  }

  private conflict(error: unknown): never {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
      throw new ConflictException('A connection with this name already exists.');
    }
    throw error;
  }

  private async audit(
    trx: Transaction<Database>,
    workspaceId: string,
    id: string,
    actor: SessionPrincipal,
    generation: number,
    action: string,
  ) {
    await trx
      .insertInto('provider_connection_audit_events')
      .values({
        id: randomUUID(),
        workspace_id: workspaceId,
        connection_id: id,
        actor_id: actor.user.id,
        generation,
        action,
      })
      .execute();
  }

  async queueCheck(workspaceId: string, id: string, actor: SessionPrincipal) {
    return this.database.db.transaction().execute(async (trx) => {
      await authorizeWorkspaceScope(trx, workspaceId, actor, 'workflows:write', 'owner');
      const connection = await trx
        .selectFrom('provider_connections')
        .select(connectionFields)
        .where('workspace_id', '=', workspaceId)
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!connection || connection.state === 'deleted')
        throw new NotFoundException('Connection not found.');
      if (connection.state !== 'enabled')
        throw new ConflictException('Enable the connection before testing.');
      const pending = await trx
        .selectFrom('provider_connection_checks')
        .select(checkFields)
        .where('workspace_id', '=', workspaceId)
        .where('connection_id', '=', id)
        .where('generation', '=', connection.credential_generation)
        .where('state', 'in', ['queued', 'running'])
        .executeTakeFirst();
      if (pending) return this.checkView(pending);
      const recent = await trx
        .selectFrom('provider_connection_checks')
        .select('id')
        .where('workspace_id', '=', workspaceId)
        .where('created_at', '>', new Date(Date.now() - 60000))
        .limit(20)
        .execute();
      if (recent.length >= 20)
        throw new ConflictException('Too many connection checks. Try again in a minute.');
      const check = await trx
        .insertInto('provider_connection_checks')
        .values({
          id: randomUUID(),
          workspace_id: workspaceId,
          connection_id: id,
          generation: connection.credential_generation,
          connection_revision: connection.revision,
          state: 'queued',
          created_by: actor.user.id,
        })
        .returning(checkFields)
        .executeTakeFirstOrThrow();
      await this.audit(trx, workspaceId, id, actor, connection.credential_generation, 'check');
      return this.checkView(check);
    });
  }

  async check(workspaceId: string, id: string, checkId: string) {
    const row = await this.database.db
      .selectFrom('provider_connection_checks')
      .select(checkFields)
      .where('workspace_id', '=', workspaceId)
      .where('connection_id', '=', id)
      .where('id', '=', checkId)
      .executeTakeFirst();
    if (!row) throw new NotFoundException('Connection check not found.');
    return this.checkView(row);
  }

  async models(workspaceId: string, id: string) {
    const connection = await this.lookup(workspaceId, id);
    if (connection.state !== 'enabled') return [];
    const row = await this.database.db
      .selectFrom('provider_connection_checks')
      .select('models')
      .where('workspace_id', '=', workspaceId)
      .where('connection_id', '=', id)
      .where('generation', '=', connection.credential_generation)
      .where('state', '=', 'succeeded')
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    return row?.models ?? [];
  }

  async auditHistory(workspaceId: string, id: string, offset: number) {
    await this.lookup(workspaceId, id);
    return this.database.db
      .selectFrom('provider_connection_audit_events')
      .select(['id', 'actor_id', 'generation', 'action', 'created_at'])
      .where('workspace_id', '=', workspaceId)
      .where('connection_id', '=', id)
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(50)
      .offset(offset)
      .execute();
  }
}
