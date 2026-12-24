import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Environment } from '../config/environment.js';

interface Bucket {
  count: number;
  resetAt: number;
}

const MAX_BUCKETS = 20_000;

/**
 * Local-first fixed-window limiter for authentication endpoints. It is
 * process-local by design; a distributed deployment would need a shared store.
 */
@Injectable()
export class AuthRateLimiter {
  readonly #max: number;
  readonly loginIpMax: number;
  readonly registrationMax: number;
  readonly #windowMs: number;
  readonly #buckets = new Map<string, Bucket>();

  constructor(configService: ConfigService) {
    this.#max = configService.getOrThrow<Environment['AUTH_RATE_LIMIT_MAX']>('AUTH_RATE_LIMIT_MAX');
    this.loginIpMax = configService.getOrThrow<Environment['AUTH_LOGIN_IP_RATE_LIMIT_MAX']>(
      'AUTH_LOGIN_IP_RATE_LIMIT_MAX',
    );
    this.registrationMax = configService.getOrThrow<
      Environment['AUTH_REGISTRATION_RATE_LIMIT_MAX']
    >('AUTH_REGISTRATION_RATE_LIMIT_MAX');
    this.#windowMs =
      configService.getOrThrow<Environment['AUTH_RATE_LIMIT_WINDOW_SECONDS']>(
        'AUTH_RATE_LIMIT_WINDOW_SECONDS',
      ) * 1000;
  }

  consume(key: string, max = this.#max): void {
    const now = performance.now();
    // All windows have the same duration and use a monotonic clock, so map
    // insertion order is also expiration order.
    for (const [bucketKey, bucket] of this.#buckets) {
      if (bucket.resetAt > now) {
        break;
      }
      this.#buckets.delete(bucketKey);
    }
    const existing = this.#buckets.get(key);

    if (!existing) {
      if (this.#buckets.size >= MAX_BUCKETS) {
        this.rejectAttempt();
      }
      this.#buckets.set(key, { count: 1, resetAt: now + this.#windowMs });
      return;
    }

    if (existing.count >= max) {
      this.rejectAttempt();
    }
    existing.count += 1;
  }

  reset(key: string): void {
    this.#buckets.delete(key);
  }

  clear(): void {
    this.#buckets.clear();
  }

  private rejectAttempt(): never {
    throw new HttpException(
      'Too many authentication attempts. Try again later.',
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
