import {
  decryptProviderCredential,
  loadProviderKeyring,
  type DatabaseClient,
} from '@resumable/database';
import {
  GeminiProvider,
  LlmProviderError,
  OpenAiCompatibleProvider,
  asLlmProviderError,
  type LlmProvider,
  type LlmProviderLimits,
  type ManagedProviderResolver,
} from '@resumable/llm';

function unavailable(message: string): LlmProviderError {
  return new LlmProviderError({
    kind: 'provider_not_configured',
    message,
    retryable: false,
    ambiguous: false,
  });
}

export async function loadManagedCredential(
  database: DatabaseClient,
  workspaceId: string,
  connectionId: string,
  expectedProvider?: string,
) {
  const row = await database.db
    .selectFrom('provider_connections as connection')
    .innerJoin('provider_connection_credentials as credential', (join) =>
      join
        .onRef('credential.workspace_id', '=', 'connection.workspace_id')
        .onRef('credential.connection_id', '=', 'connection.id')
        .onRef('credential.generation', '=', 'connection.credential_generation'),
    )
    .selectAll('credential')
    .select('connection.provider')
    .where('connection.workspace_id', '=', workspaceId)
    .where('connection.id', '=', connectionId)
    .where('connection.state', '=', 'enabled')
    .executeTakeFirst();
  if (!row || (expectedProvider !== undefined && row.provider !== expectedProvider)) {
    throw unavailable(
      'The selected connection is unavailable. Ask a workspace owner to check Connections.',
    );
  }

  try {
    const keyring = await loadProviderKeyring();
    const apiKey = decryptProviderCredential(
      keyring,
      { workspaceId, connectionId, provider: row.provider, generation: row.generation },
      row,
    );
    return { apiKey, provider: row.provider, generation: row.generation };
  } catch {
    throw unavailable(
      'The provider credential could not be unlocked. Ask the installation operator to check the keyring.',
    );
  }
}

export function createManagedProviderResolver(
  database: DatabaseClient,
  limits: LlmProviderLimits,
  timeoutMs: number,
): ManagedProviderResolver {
  return async (workspaceId, connectionId, expectedProvider) => {
    const { apiKey, provider, generation } = await loadManagedCredential(
      database,
      workspaceId,
      connectionId,
      expectedProvider,
    );
    const adapter =
      provider === 'gemini'
        ? new GeminiProvider({ apiKey, timeoutMs, limits })
        : new OpenAiCompatibleProvider({ apiKey, timeoutMs, limits });
    const escapedSecret = JSON.stringify(apiKey).slice(1, -1);
    const containsSecret = (value: unknown) =>
      JSON.stringify(value)?.includes(escapedSecret) ?? false;
    const guarded: LlmProvider = {
      name: adapter.name,
      async complete(request, options) {
        try {
          const response = await adapter.complete(request, options);
          if (containsSecret(response)) {
            throw new LlmProviderError({
              kind: 'malformed_response',
              message:
                'The provider returned credential material. Rotate this credential before trying again.',
              retryable: false,
              ambiguous: true,
            });
          }
          return response;
        } catch (error) {
          const failure = asLlmProviderError(error);
          // Raw upstream metadata can contain echoed request or authorization values.
          throw new LlmProviderError({
            kind: failure.kind,
            message: failure.message,
            retryable: failure.retryable,
            ambiguous: failure.ambiguous,
            ...(failure.statusCode === undefined ? {} : { statusCode: failure.statusCode }),
            ...(failure.retryAfterMs === undefined ? {} : { retryAfterMs: failure.retryAfterMs }),
          });
        }
      },
    };
    return {
      provider: guarded,
      connection: { id: connectionId, generation },
      assertSafeRequest(request) {
        if (containsSecret(request)) {
          throw unavailable(
            'The model request contains credential material. Remove it from workflow configuration and inputs.',
          );
        }
      },
    };
  };
}
