import { HttpException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthRateLimiter } from '../src/auth/auth-rate-limiter.service.js';
import { PasswordService } from '../src/auth/password.service.js';

describe('authentication resource limits', () => {
  afterEach(() => vi.useRealTimers());

  it('retains live buckets at capacity and admits new keys after expiry', () => {
    vi.useFakeTimers({ toFake: ['performance'] });
    const limiter = new AuthRateLimiter(
      new ConfigService({
        AUTH_RATE_LIMIT_MAX: 1,
        AUTH_LOGIN_IP_RATE_LIMIT_MAX: 1,
        AUTH_REGISTRATION_RATE_LIMIT_MAX: 1,
        AUTH_RATE_LIMIT_WINDOW_SECONDS: 1,
      }),
    );

    for (let index = 0; index < 20_000; index += 1) {
      limiter.consume(`client-${index}`);
    }

    expect(() => limiter.consume('unseen-client')).toThrow(HttpException);
    expect(() => limiter.consume('client-0')).toThrow(HttpException);

    vi.advanceTimersByTime(1_000);

    expect(() => limiter.consume('unseen-client')).not.toThrow();
    expect(() => limiter.consume('client-0')).not.toThrow();
  });

  it('bounds concurrent Argon2 work and restores admission after completion', async () => {
    const passwords = new PasswordService();
    await passwords.onModuleInit();

    const password = 'fixture-password-123';
    const pending = [
      passwords.hash(password),
      passwords.hash(password),
      passwords.verifyDummy(password),
      passwords.verifyDummy(password),
    ];

    await expect(passwords.hash(password)).rejects.toMatchObject({ status: 429 });
    await expect(passwords.verifyDummy(password)).rejects.toMatchObject({ status: 429 });

    const [hash] = await Promise.all(pending);
    if (typeof hash !== 'string') throw new Error('Expected a password hash');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    await expect(passwords.verify(hash, password)).resolves.toBe(true);
  });
});
