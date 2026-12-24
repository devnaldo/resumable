import { describe, expect, it } from 'vitest';
import { formatSafeError, parseDatabaseEnvironment, toDatabaseConfig } from '../src/index.js';

const DATABASE_URL = 'postgres://resumable:local@127.0.0.1:5434/resumable';

describe('database environment configuration', () => {
  it('applies documented defaults', () => {
    expect(parseDatabaseEnvironment({ DATABASE_URL })).toEqual({
      DATABASE_URL,
      DATABASE_POOL_MAX: 10,
      DATABASE_CONNECTION_TIMEOUT_MS: 5000,
      DATABASE_IDLE_TIMEOUT_MS: 30000,
      DATABASE_READINESS_TIMEOUT_MS: 2000,
      DATABASE_READINESS_MAX_CONCURRENT: 1,
    });
  });

  it('rejects missing, non-PostgreSQL, and out-of-range values', () => {
    expect(() => parseDatabaseEnvironment({})).toThrow(/DATABASE_URL/);
    expect(() => parseDatabaseEnvironment({ DATABASE_URL: 'mysql://localhost/db' })).toThrow(
      /DATABASE_URL/,
    );
    expect(() => parseDatabaseEnvironment({ DATABASE_URL, DATABASE_POOL_MAX: '0' })).toThrow(
      /DATABASE_POOL_MAX/,
    );
    expect(() =>
      parseDatabaseEnvironment({ DATABASE_URL, DATABASE_CONNECTION_TIMEOUT_MS: '10' }),
    ).toThrow(/DATABASE_CONNECTION_TIMEOUT_MS/);
  });

  it('does not echo a rejected connection string', () => {
    const invalidValue = 'postgres-not-a-url-with-a-secret-password';

    let message = '';
    try {
      parseDatabaseEnvironment({ DATABASE_URL: invalidValue });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }

    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain(invalidValue);
  });

  it('maps validated values into a pool configuration', () => {
    const config = toDatabaseConfig(
      parseDatabaseEnvironment({
        DATABASE_URL,
        DATABASE_POOL_MAX: '4',
        DATABASE_READINESS_TIMEOUT_MS: '750',
      }),
      'resumable-test',
    );

    expect(config).toEqual({
      connectionString: DATABASE_URL,
      poolMax: 4,
      connectionTimeoutMs: 5000,
      idleTimeoutMs: 30000,
      readinessTimeoutMs: 750,
      readinessMaxConcurrent: 1,
      applicationName: 'resumable-test',
    });
  });

  it('formats errors without messages, causes, or credentials', () => {
    const error = new Error('postgres://user:SENTINEL-PASSWORD@db:5432/resumable') as Error & {
      code: string;
    };
    error.name = 'SENTINEL-NAME';
    error.code = 'ERR_SENTINEL_CODE';
    error.cause = new Error('nested SENTINEL-PASSWORD');

    const output = formatSafeError(error);
    expect(output).toBe('Error');
    expect(output).not.toContain('SENTINEL-PASSWORD');
    expect(output).not.toContain('SENTINEL-NAME');
    expect(output).not.toContain('SENTINEL_CODE');
    expect(output).not.toContain('postgres://user');
    expect(formatSafeError(Object.assign(error, { code: 'ABCDE' }))).toBe('Error');
    expect(formatSafeError(Object.assign(error, { code: 'ECONNREFUSED' }))).toBe(
      'Error/ECONNREFUSED',
    );
  });

  it('keeps configuration field names but redacts credential-like values', () => {
    const output = formatSafeError(
      new Error('Invalid database configuration: DATABASE_URL: invalid SENTINEL_CONFIG'),
    );

    expect(output).toContain('DATABASE_URL');
    expect(output).not.toContain('SENTINEL_CONFIG');
  });
});
