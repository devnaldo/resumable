import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { open } from 'node:fs/promises';
import type { Kysely } from 'kysely';
import type { Database, ManagedProvider, ProviderConnectionCredentialsTable } from './types.js';

const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const KEY_BASE64_PATTERN = /^[A-Za-z0-9+/]{43}=$/u;
const MAX_FILE_BYTES = 16_384;
const MAX_SECRET_BYTES = 16_384;
const FORMAT_VERSION = 1;

export class ProviderKeyringError extends Error {
  constructor() {
    super('Managed provider credentials are unavailable. Check the installation keyring.');
    this.name = 'ProviderKeyringError';
  }
}

export class ProviderKeyring {
  readonly #keys: ReadonlyMap<string, Buffer>;

  constructor(
    readonly activeKeyId: string,
    keys: ReadonlyMap<string, Buffer>,
  ) {
    this.#keys = keys;
  }

  keyIds(): string[] {
    return [...this.#keys.keys()];
  }

  key(id: string): Buffer {
    const key = this.#keys.get(id);
    if (!key) throw new ProviderKeyringError();
    return key;
  }
}

export interface ProviderCredentialIdentity {
  workspaceId: string;
  connectionId: string;
  provider: ManagedProvider;
  generation: number;
}

type CredentialPayload = Pick<
  ProviderConnectionCredentialsTable,
  'format_version' | 'key_id' | 'nonce' | 'auth_tag' | 'ciphertext'
>;

export async function loadProviderKeyring(
  file = process.env['RESUMABLE_PROVIDER_KEYRING_FILE'],
): Promise<ProviderKeyring> {
  try {
    if (!file) throw new ProviderKeyringError();
    const handle = await open(file, 'r');
    let source: string;
    try {
      if (!(await handle.stat()).isFile()) throw new ProviderKeyringError();
      const buffer = Buffer.alloc(MAX_FILE_BYTES + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      if (offset > MAX_FILE_BYTES) throw new ProviderKeyringError();
      source = buffer.toString('utf8', 0, offset);
      buffer.fill(0);
    } finally {
      await handle.close();
    }

    const item: unknown = JSON.parse(source);
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ProviderKeyringError();
    const { activeKeyId, keys } = item as Record<string, unknown>;
    if (
      typeof activeKeyId !== 'string' ||
      !keys ||
      typeof keys !== 'object' ||
      Array.isArray(keys)
    ) {
      throw new ProviderKeyringError();
    }
    const result = new Map<string, Buffer>();
    for (const [id, encoded] of Object.entries(keys)) {
      if (
        !KEY_ID_PATTERN.test(id) ||
        typeof encoded !== 'string' ||
        !KEY_BASE64_PATTERN.test(encoded)
      ) {
        throw new ProviderKeyringError();
      }
      const key = Buffer.from(encoded, 'base64');
      if (key.length !== 32 || key.toString('base64') !== encoded) throw new ProviderKeyringError();
      result.set(id, key);
    }
    if (!result.has(activeKeyId)) throw new ProviderKeyringError();
    return new ProviderKeyring(activeKeyId, result);
  } catch {
    throw new ProviderKeyringError();
  }
}

export async function assertProviderKeyring(
  db: Kysely<Database>,
  keyring: ProviderKeyring,
): Promise<void> {
  const keyId = keyring.activeKeyId;
  // Version 1 binds existing verifiers to the original protocol label.
  const verifier = createHmac('sha256', keyring.key(keyId))
    .update(`duraflow-keyring-v1:${keyId}`)
    .digest();
  await db
    .insertInto('provider_keyring_verifiers')
    .values({ key_id: keyId, verifier })
    .onConflict((conflict) => conflict.column('key_id').doNothing())
    .execute();
  const stored = await db
    .selectFrom('provider_keyring_verifiers')
    .select('verifier')
    .where('key_id', '=', keyId)
    .executeTakeFirst();
  if (
    !stored ||
    stored.verifier.length !== verifier.length ||
    !timingSafeEqual(stored.verifier, verifier)
  ) {
    throw new ProviderKeyringError();
  }
}

function authenticatedData(identity: ProviderCredentialIdentity, keyId: string): Buffer {
  // Keep the original label to authenticate existing version 1 ciphertext.
  return Buffer.from(
    JSON.stringify([
      'duraflow-provider-credential',
      FORMAT_VERSION,
      keyId,
      identity.workspaceId,
      identity.connectionId,
      identity.provider,
      identity.generation,
    ]),
  );
}

export function encryptProviderCredential(
  keyring: ProviderKeyring,
  identity: ProviderCredentialIdentity,
  secret: string,
): CredentialPayload {
  const plaintext = Buffer.from(secret, 'utf8');
  try {
    if (!plaintext.length || plaintext.length > MAX_SECRET_BYTES) throw new ProviderKeyringError();
    const keyId = keyring.activeKeyId;
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', keyring.key(keyId), nonce, { authTagLength: 16 });
    cipher.setAAD(authenticatedData(identity, keyId));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return {
      format_version: FORMAT_VERSION,
      key_id: keyId,
      nonce,
      auth_tag: cipher.getAuthTag(),
      ciphertext,
    };
  } finally {
    plaintext.fill(0);
  }
}

export function decryptProviderCredential(
  keyring: ProviderKeyring,
  identity: ProviderCredentialIdentity,
  payload: CredentialPayload,
): string {
  let plaintext: Buffer | undefined;
  try {
    if (
      payload.format_version !== FORMAT_VERSION ||
      payload.nonce.length !== 12 ||
      payload.auth_tag.length !== 16 ||
      !payload.ciphertext.length ||
      payload.ciphertext.length > MAX_SECRET_BYTES
    ) {
      throw new ProviderKeyringError();
    }
    const cipher = createDecipheriv('aes-256-gcm', keyring.key(payload.key_id), payload.nonce, {
      authTagLength: 16,
    });
    cipher.setAAD(authenticatedData(identity, payload.key_id));
    cipher.setAuthTag(payload.auth_tag);
    plaintext = cipher.update(payload.ciphertext);
    cipher.final();
    return plaintext.toString('utf8');
  } catch {
    throw new ProviderKeyringError();
  } finally {
    plaintext?.fill(0);
  }
}
