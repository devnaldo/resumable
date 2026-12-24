import { randomBytes } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, type OnModuleInit } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';

/**
 * OWASP Password Storage Cheat Sheet baseline for Argon2id:
 * 19 MiB memory, 2 iterations, 1 degree of parallelism, 32-byte output.
 */
const ARGON2_OPTIONS = {
  // @node-rs/argon2 exposes Argon2id as a const enum (value 2). Using the
  // numeric value avoids ambient-const-enum access under verbatimModuleSyntax.
  algorithm: 2,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

// Limit admitted native jobs as well as their Argon2 memory, independently of
// the number of authentication rate-limit keys or native worker threads.
const MAX_PASSWORD_OPERATIONS = 4;

@Injectable()
export class PasswordService implements OnModuleInit {
  #dummyHash?: string;
  #active = 0;

  async onModuleInit(): Promise<void> {
    this.#dummyHash = await this.hash(randomBytes(32).toString('base64url'));
  }

  hash(password: string): Promise<string> {
    return this.run(() => hash(password, ARGON2_OPTIONS));
  }

  verify(passwordHash: string, password: string): Promise<boolean> {
    return this.run(async () => {
      try {
        return await verify(passwordHash, password);
      } catch {
        return false;
      }
    });
  }

  /**
   * Verify against a throwaway Argon2id hash when the account does not exist,
   * reducing the timing difference between unknown-user and wrong-password
   * login attempts.
   */
  verifyDummy(password: string): Promise<boolean> {
    if (!this.#dummyHash) {
      throw new Error('Password service is not initialized');
    }
    return this.verify(this.#dummyHash, password);
  }

  private async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#active >= MAX_PASSWORD_OPERATIONS) {
      throw new HttpException(
        'Too many authentication attempts. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    this.#active += 1;
    try {
      return await operation();
    } finally {
      this.#active -= 1;
    }
  }
}
