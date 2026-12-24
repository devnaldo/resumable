import type { JournalStartResult, ModelCallStartEntry } from '@resumable/engine';
import { LlmProviderError } from './errors.js';
import type { LlmProvider } from './types.js';

export interface ResolvedModelProvider {
  provider: LlmProvider;
  connection?: { id: string; generation: number };
  assertSafeRequest?: (request: unknown) => void;
}

export type ManagedProviderResolver = (
  workspaceId: string,
  connectionId: string,
  provider: string,
) => Promise<ResolvedModelProvider>;

const PROVIDER_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,50}$/;

export class LlmProviderRegistry {
  readonly #providers = new Map<string, LlmProvider>();
  readonly #workspaceAccess: ReadonlyMap<string, ReadonlySet<string>>;

  constructor(
    providers: readonly LlmProvider[] = [],
    workspaceAccess: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
    private readonly resolveManaged?: ManagedProviderResolver,
  ) {
    this.#workspaceAccess = workspaceAccess;
    for (const provider of providers) {
      if (!PROVIDER_NAME_PATTERN.test(provider.name)) {
        throw new TypeError('LLM provider names must be safe identifiers.');
      }
      if (this.#providers.has(provider.name)) {
        throw new TypeError(`Duplicate LLM provider name: ${provider.name}`);
      }
      this.#providers.set(provider.name, provider);
    }
  }

  get(name: string, workspaceId?: string): LlmProvider | undefined {
    const allowed = this.#workspaceAccess.get(name);
    if (allowed !== undefined && (workspaceId === undefined || !allowed.has(workspaceId))) {
      return undefined;
    }
    return this.#providers.get(name);
  }

  require(name: string, workspaceId?: string): LlmProvider {
    const provider = this.get(name, workspaceId);
    if (!provider) {
      throw new LlmProviderError({
        kind: 'provider_not_configured',
        message: `LLM provider "${name}" is not configured.`,
        retryable: false,
        ambiguous: false,
      });
    }
    return provider;
  }

  async resolve(
    name: string,
    workspaceId?: string,
    connectionId?: string,
  ): Promise<ResolvedModelProvider> {
    if (connectionId === undefined) return { provider: this.require(name, workspaceId) };
    if (workspaceId !== undefined && this.resolveManaged) {
      return this.resolveManaged(workspaceId, connectionId, name);
    }
    throw new LlmProviderError({
      kind: 'provider_not_configured',
      message: 'Managed connections are unavailable. Check the installation keyring.',
      retryable: false,
      ambiguous: false,
    });
  }

  async admit<E extends ModelCallStartEntry>(
    name: string,
    workspaceId: string | undefined,
    connectionId: string | undefined,
    entry: Omit<E, 'provider' | 'connection'>,
    start: (entry: E) => Promise<JournalStartResult>,
  ): Promise<{ provider: LlmProvider; started: JournalStartResult }> {
    for (let attempt = 0; ; attempt++) {
      const { provider, connection, assertSafeRequest } = await this.resolve(
        name,
        workspaceId,
        connectionId,
      );
      assertSafeRequest?.(entry.request);
      const started = await start({
        ...entry,
        provider: provider.name,
        ...(connection ? { connection } : {}),
      } as E);
      if (started.started || started.reason !== 'connection_changed' || attempt >= 2) {
        return { provider, started };
      }
    }
  }

  names(): string[] {
    return [...this.#providers.keys()].sort();
  }
}
