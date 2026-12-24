import { ConfigModule } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { environmentSchema } from '../src/config/environment.js';

const DATABASE_URL = 'postgres://resumable:local@127.0.0.1:5434/resumable';

describe('environment configuration', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('applies safe local-first defaults', () => {
    expect(environmentSchema.parse({ DATABASE_URL })).toEqual({
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: 4000,
      LOG_LEVEL: 'info',
      OPERATIONAL_METRICS_INTERVAL_MS: 0,
      DATABASE_URL,
      DATABASE_POOL_MAX: 10,
      DATABASE_CONNECTION_TIMEOUT_MS: 5000,
      DATABASE_IDLE_TIMEOUT_MS: 30000,
      DATABASE_READINESS_TIMEOUT_MS: 2000,
      DATABASE_READINESS_MAX_CONCURRENT: 1,
      CORS_ORIGINS: [],
      COOKIE_SECURE: undefined,
      TRUST_PROXY: false,
      SESSION_TTL_HOURS: 168,
      AUTH_RATE_LIMIT_MAX: 10,
      AUTH_LOGIN_IP_RATE_LIMIT_MAX: 30,
      AUTH_REGISTRATION_RATE_LIMIT_MAX: 30,
      AUTH_RATE_LIMIT_WINDOW_SECONDS: 60,
    });
  });

  it('converts numeric values from the environment', () => {
    const result = environmentSchema.parse({
      DATABASE_URL,
      PORT: '4321',
      DATABASE_POOL_MAX: '4',
      OPERATIONAL_METRICS_INTERVAL_MS: '1000',
    });

    expect(result.PORT).toBe(4321);
    expect(result.DATABASE_POOL_MAX).toBe(4);
    expect(result.OPERATIONAL_METRICS_INTERVAL_MS).toBe(1000);
    expect(environmentSchema.parse({ DATABASE_URL, COOKIE_SECURE: 'false' }).COOKIE_SECURE).toBe(
      false,
    );
    expect(environmentSchema.parse({ DATABASE_URL, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true);
  });

  it('rejects invalid host, port, log level, and database values', () => {
    expect(() => environmentSchema.parse({ DATABASE_URL, HOST: '   ' })).toThrow();
    expect(() => environmentSchema.parse({ DATABASE_URL, PORT: '70000' })).toThrow();
    expect(() => environmentSchema.parse({ DATABASE_URL, PORT: 'not-a-port' })).toThrow();
    expect(() => environmentSchema.parse({ DATABASE_URL, LOG_LEVEL: 'verbose' })).toThrow();
    expect(() =>
      environmentSchema.parse({ DATABASE_URL, OPERATIONAL_METRICS_INTERVAL_MS: '999' }),
    ).toThrow();
    expect(() => environmentSchema.parse({ DATABASE_URL, NODE_ENV: 'staging' })).toThrow();
    expect(() => environmentSchema.parse({ DATABASE_URL: 'mysql://localhost/db' })).toThrow();
    expect(() => environmentSchema.parse({})).toThrow();
  });

  it('does not echo invalid values in validation errors', () => {
    const cases = [
      ['PORT', 'highly-sensitive-invalid-port'],
      ['LOG_LEVEL', 'highly-sensitive-invalid-level'],
      ['DATABASE_URL', 'highly-sensitive-invalid-database'],
    ] as const;

    for (const [field, invalidValue] of cases) {
      const input: Record<string, string> = { DATABASE_URL };
      input[field] = invalidValue;

      let message = '';
      try {
        environmentSchema.parse(input);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }

      expect(message).toContain(field);
      expect(message).not.toContain(invalidValue);
    }
  });

  it('rejects an invalid environment through the real ConfigModule startup path', async () => {
    vi.stubEnv('PORT', 'not-a-port');

    const loadingConfiguration = ConfigModule.forRoot({
      ignoreEnvFile: true,
      validationSchema: environmentSchema,
    });

    await expect(loadingConfiguration).rejects.toThrow(/Config validation error/);
    await expect(loadingConfiguration).rejects.toThrow(/PORT/);
    await expect(loadingConfiguration).rejects.not.toThrow(/not-a-port/);
  });
});
