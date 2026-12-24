import { ConflictException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DatabaseClient, WorkspaceRole } from '@resumable/database';
import { DATABASE_CLIENT } from '../database/database.constants.js';
import type { LoginInput, RegisterInput } from './auth.schemas.js';
import type {
  ApiKeyPrincipal,
  ApiKeyScope,
  PublicUser,
  SessionPrincipal,
  WorkspaceSummary,
} from './auth.types.js';
import { API_KEY_SCOPES } from './auth.types.js';
import { PasswordService } from './password.service.js';
import { parseApiKeyToken, randomToken, safeEqualStrings, sha256Hex } from './token.js';

export interface SessionCredentials {
  token: string;
  csrfToken: string;
  expiresAt: Date;
}

export interface AuthResult {
  user: PublicUser;
  session: SessionCredentials;
}

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  created_at: Date;
}

function toPublicUser(row: UserRow): PublicUser {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

function isEmailUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { code?: unknown }).code === '23505' &&
    (error as { constraint?: unknown }).constraint === 'users_email_key'
  );
}

@Injectable()
export class AuthService {
  readonly #sessionTtlMs: number;

  constructor(
    @Inject(DATABASE_CLIENT) private readonly database: DatabaseClient,
    private readonly passwords: PasswordService,
    configService: ConfigService,
  ) {
    this.#sessionTtlMs = configService.getOrThrow<number>('SESSION_TTL_HOURS') * 60 * 60 * 1000;
  }

  async register(input: RegisterInput): Promise<AuthResult> {
    const passwordHash = await this.passwords.hash(input.password);
    const session = this.newSessionCredentials();

    try {
      const user = await this.database.db.transaction().execute(async (trx) => {
        const inserted = await trx
          .insertInto('users')
          .values({
            email: input.email,
            password_hash: passwordHash,
            display_name: input.displayName,
          })
          .returning(['id', 'email', 'display_name', 'created_at'])
          .executeTakeFirstOrThrow();

        await trx
          .insertInto('auth_sessions')
          .values({
            user_id: inserted.id,
            token_hash: sha256Hex(session.token),
            csrf_token_hash: sha256Hex(session.csrfToken),
            expires_at: session.expiresAt.toISOString(),
          })
          .execute();

        return inserted;
      });

      return { user: toPublicUser(user), session };
    } catch (error) {
      if (isEmailUniqueViolation(error)) {
        throw new ConflictException('Registration could not be completed.');
      }
      throw error;
    }
  }

  async login(input: LoginInput): Promise<AuthResult> {
    const user = await this.database.db
      .selectFrom('users')
      .select(['id', 'email', 'password_hash', 'display_name', 'created_at'])
      .where('email', '=', input.email)
      .executeTakeFirst();

    const passwordValid = user
      ? await this.passwords.verify(user.password_hash, input.password)
      : await this.passwords.verifyDummy(input.password);

    if (!user || !passwordValid) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const session = await this.persistSession(user.id);
    return { user: toPublicUser(user), session };
  }

  async authenticateSession(token: string): Promise<SessionPrincipal | undefined> {
    const row = await this.database.db
      .updateTable('auth_sessions as sessions')
      .from('users as users')
      .set({ last_used_at: new Date().toISOString() })
      .whereRef('users.id', '=', 'sessions.user_id')
      .where('sessions.token_hash', '=', sha256Hex(token))
      .where('sessions.revoked_at', 'is', null)
      .where('sessions.expires_at', '>', new Date())
      .returning([
        'sessions.id as session_id',
        'sessions.csrf_token_hash',
        'sessions.expires_at',
        'users.id as user_id',
        'users.email',
        'users.display_name',
        'users.created_at as user_created_at',
      ])
      .executeTakeFirst();

    if (!row || row.expires_at <= new Date()) {
      return undefined;
    }

    return {
      type: 'session',
      user: {
        id: row.user_id,
        email: row.email,
        displayName: row.display_name,
        createdAt: new Date(row.user_created_at).toISOString(),
      },
      sessionId: row.session_id,
      csrfTokenHash: row.csrf_token_hash,
    };
  }

  async authenticateApiKey(token: string): Promise<ApiKeyPrincipal | undefined> {
    const parsed = parseApiKeyToken(token);
    if (!parsed) {
      return undefined;
    }

    const row = await this.database.db
      .selectFrom('api_keys as keys')
      .innerJoin('users as users', 'users.id', 'keys.created_by')
      .innerJoin('workspace_memberships as memberships', (join) =>
        join
          .onRef('memberships.workspace_id', '=', 'keys.workspace_id')
          .onRef('memberships.user_id', '=', 'keys.created_by'),
      )
      .select([
        'keys.id as api_key_id',
        'keys.workspace_id',
        'keys.key_hash',
        'keys.scopes',
        'users.id as user_id',
        'users.email',
        'users.display_name',
        'users.created_at as user_created_at',
        'memberships.role',
      ])
      .where('keys.key_prefix', '=', parsed.prefix)
      .where('keys.revoked_at', 'is', null)
      .executeTakeFirst();

    if (!row || !safeEqualStrings(row.key_hash, sha256Hex(parsed.token))) {
      return undefined;
    }

    const scopes = row.scopes.filter((scope): scope is ApiKeyScope =>
      (API_KEY_SCOPES as readonly string[]).includes(scope),
    );

    if (scopes.length !== row.scopes.length) {
      return undefined;
    }

    // Revocation can commit while the constant-time secret check is in progress.
    const activeKey = await this.database.db
      .updateTable('api_keys')
      .set({ last_used_at: new Date().toISOString() })
      .where('id', '=', row.api_key_id)
      .where('revoked_at', 'is', null)
      .returning('id')
      .executeTakeFirst();

    if (!activeKey) {
      return undefined;
    }

    return {
      type: 'apiKey',
      user: {
        id: row.user_id,
        email: row.email,
        displayName: row.display_name,
        createdAt: new Date(row.user_created_at).toISOString(),
      },
      apiKeyId: row.api_key_id,
      workspaceId: row.workspace_id,
      workspaceRole: row.role as WorkspaceRole,
      scopes,
    };
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.database.db
      .updateTable('auth_sessions')
      .set({ revoked_at: new Date().toISOString() })
      .where('id', '=', sessionId)
      .where('revoked_at', 'is', null)
      .execute();
  }

  async getCurrentUser(
    userId: string,
    workspaceId?: string,
  ): Promise<{ user: PublicUser; workspaces: WorkspaceSummary[] }> {
    const user = await this.database.db
      .selectFrom('users')
      .select(['id', 'email', 'display_name', 'created_at'])
      .where('id', '=', userId)
      .executeTakeFirst();

    if (!user) {
      throw new UnauthorizedException('Authentication required.');
    }

    const workspaces = await this.database.db
      .selectFrom('workspace_memberships as memberships')
      .innerJoin('workspaces as workspaces', 'workspaces.id', 'memberships.workspace_id')
      .select(['workspaces.id as id', 'workspaces.name as name', 'memberships.role as role'])
      .where('memberships.user_id', '=', userId)
      .$if(workspaceId !== undefined, (query) =>
        query.where('workspaces.id', '=', workspaceId as string),
      )
      .orderBy('workspaces.name', 'asc')
      .orderBy('workspaces.id', 'asc')
      .execute();

    return {
      user: toPublicUser(user),
      workspaces: workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        role: workspace.role as WorkspaceRole,
      })),
    };
  }

  private newSessionCredentials(): SessionCredentials {
    return {
      token: randomToken(),
      csrfToken: randomToken(),
      expiresAt: new Date(Date.now() + this.#sessionTtlMs),
    };
  }

  private async persistSession(userId: string): Promise<SessionCredentials> {
    const session = this.newSessionCredentials();

    await this.database.db
      .insertInto('auth_sessions')
      .values({
        user_id: userId,
        token_hash: sha256Hex(session.token),
        csrf_token_hash: sha256Hex(session.csrfToken),
        expires_at: session.expiresAt.toISOString(),
      })
      .execute();

    return session;
  }
}
