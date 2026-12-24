import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decryptProviderCredential,
  encryptProviderCredential,
  loadProviderKeyring,
  ProviderKeyringError,
  type ProviderCredentialIdentity,
} from '../src/index.js';
import { ProviderKeyring } from '../src/provider-keyring.js';

const identity: ProviderCredentialIdentity = {
  workspaceId: randomUUID(),
  connectionId: randomUUID(),
  provider: 'gemini',
  generation: 1,
};
const fakeCredential = 'synthetic-credential-for-tests';

describe('provider keyring', () => {
  it('encrypts with a fresh nonce and binds the credential to its workspace and generation', () => {
    const ring = new ProviderKeyring('one', new Map([['one', Buffer.alloc(32, 7)]]));
    const first = encryptProviderCredential(ring, identity, fakeCredential);
    const second = encryptProviderCredential(ring, identity, fakeCredential);

    expect(first.nonce).toHaveLength(12);
    expect(first.auth_tag).toHaveLength(16);
    expect(first.nonce.equals(second.nonce)).toBe(false);
    expect(first.ciphertext.includes(Buffer.from(fakeCredential))).toBe(false);
    expect(decryptProviderCredential(ring, identity, first)).toBe(fakeCredential);

    for (const context of [
      { ...identity, workspaceId: randomUUID() },
      { ...identity, connectionId: randomUUID() },
      { ...identity, provider: 'openai' as const },
      { ...identity, generation: 2 },
    ]) {
      expect(() => decryptProviderCredential(ring, context, first)).toThrow(ProviderKeyringError);
    }
  });

  it('rejects tampering and incorrect or missing key material without exposing the credential', () => {
    const ring = new ProviderKeyring('one', new Map([['one', Buffer.alloc(32, 7)]]));
    const row = encryptProviderCredential(ring, identity, fakeCredential);
    const wrong = new ProviderKeyring('one', new Map([['one', Buffer.alloc(32, 8)]]));
    const missing = new ProviderKeyring('two', new Map([['two', Buffer.alloc(32, 8)]]));
    const corrupted = Buffer.from(row.ciphertext);
    corrupted[0] = corrupted[0]! ^ 1;
    for (const run of [
      () => decryptProviderCredential(wrong, identity, row),
      () => decryptProviderCredential(missing, identity, row),
      () => decryptProviderCredential(ring, identity, { ...row, ciphertext: corrupted }),
      () => decryptProviderCredential(ring, identity, { ...row, format_version: 2 }),
    ]) {
      expect(run).toThrow('Managed provider credentials are unavailable');
    }
  });

  it('can read an older ciphertext while using the new active key for encryption', () => {
    const oldKey = Buffer.alloc(32, 7);
    const oldRing = new ProviderKeyring('old', new Map([['old', oldKey]]));
    const nextRing = new ProviderKeyring(
      'next',
      new Map([
        ['old', oldKey],
        ['next', Buffer.alloc(32, 8)],
      ]),
    );
    const old = encryptProviderCredential(oldRing, identity, fakeCredential);
    const current = encryptProviderCredential(
      nextRing,
      identity,
      decryptProviderCredential(nextRing, identity, old),
    );

    expect(current.key_id).toBe('next');
    expect(decryptProviderCredential(nextRing, identity, current)).toBe(fakeCredential);
    expect(() => decryptProviderCredential(oldRing, identity, current)).toThrow(
      ProviderKeyringError,
    );
  });

  it('rejects missing or malformed installation files and accepts valid versioned keys', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'resumable-keyring-'));
    const path = join(directory, 'keys.json');
    try {
      await expect(loadProviderKeyring(path)).rejects.toThrow(ProviderKeyringError);
      await writeFile(path, '{"activeKeyId":"v1","keys":{"v1":"invalid"}}', { mode: 0o600 });
      await expect(loadProviderKeyring(path)).rejects.toThrow(ProviderKeyringError);
      await writeFile(
        path,
        JSON.stringify({ activeKeyId: 'v1', keys: { v1: Buffer.alloc(32, 7).toString('base64') } }),
      );
      await expect(loadProviderKeyring(path)).resolves.toHaveProperty('activeKeyId', 'v1');
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});
