import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Transaction } from 'kysely';
import type { Database, WorkspaceRole } from '@resumable/database';
import { requireActiveSession } from './active-session.js';
import type { ApiKeyScope, AuthPrincipal } from './auth.types.js';

/**
 * Revalidates workspace membership, API-key scope, and session state inside a
 * write transaction. Callers must not rely only on pre-route guards.
 */
export async function authorizeWorkspaceScope(
  trx: Transaction<Database>,
  workspaceId: string,
  principal: AuthPrincipal,
  scope: ApiKeyScope,
  requiredRole?: WorkspaceRole,
): Promise<void> {
  const workspace = await trx
    .selectFrom('workspaces')
    .select('id')
    .where('id', '=', workspaceId)
    .forShare()
    .executeTakeFirst();
  if (!workspace) throw new ForbiddenException('Workspace access denied.');

  const membership = await trx
    .selectFrom('workspace_memberships')
    .select('role')
    .where('workspace_id', '=', workspaceId)
    .where('user_id', '=', principal.user.id)
    .forShare()
    .executeTakeFirst();
  if (!membership) throw new ForbiddenException('Workspace access denied.');
  if (requiredRole !== undefined && membership.role !== requiredRole) {
    throw new ForbiddenException('Workspace role does not permit this operation.');
  }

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
    if (!key.scopes.includes(scope)) {
      throw new ForbiddenException('API key scope does not permit this operation.');
    }
  } else {
    await requireActiveSession(trx, principal);
  }
}
