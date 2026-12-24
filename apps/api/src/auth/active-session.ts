import { UnauthorizedException } from '@nestjs/common';
import type { Database } from '@resumable/database';
import { sql, type Transaction } from 'kysely';
import type { SessionPrincipal } from './auth.types.js';

/** Recheck the session at the write boundary and serialize with revocation. */
export async function requireActiveSession(
  trx: Transaction<Database>,
  principal: SessionPrincipal,
): Promise<void> {
  const session = await trx
    .selectFrom('auth_sessions')
    .select('id')
    .where('id', '=', principal.sessionId)
    .where('user_id', '=', principal.user.id)
    .where('revoked_at', 'is', null)
    .where('expires_at', '>', sql<Date>`clock_timestamp()`)
    .forShare()
    .executeTakeFirst();

  if (!session) {
    throw new UnauthorizedException('Authentication required.');
  }
}
