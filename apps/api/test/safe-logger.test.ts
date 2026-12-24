import { Module } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApplication } from '../src/bootstrap.js';
import { safeConfigurationMessage } from '../src/common/errors/safe-error.js';
import { SafeNestLogger } from '../src/logging/safe-nest-logger.js';

@Module({
  providers: [
    {
      provide: 'BROKEN_PROVIDER',
      useFactory: () => {
        throw new Error('startup postgres://user:SENTINEL-STARTUP@db/db');
      },
    },
  ],
})
class BrokenStartupModule {}

@Module({
  providers: [
    {
      provide: 'REJECTED_PROVIDER',
      useFactory: () => {
        throw 'UNLABELLED_STARTUP_SENTINEL';
      },
    },
  ],
})
class RejectedStartupModule {}

describe('SafeNestLogger', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reduces Error objects and nested causes to safe metadata', () => {
    const error = new Error('postgres://user:SENTINEL-PASSWORD@db:5432/resumable');
    error.name = 'SENTINEL-NAME';
    Object.assign(error, { code: 'ERR_SENTINEL_CODE', statusCode: 8675309 });
    error.cause = new Error('nested SENTINEL-PASSWORD');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    new SafeNestLogger().error(error, 'SENTINEL-PASSWORD stack', 'Startup');

    const output = consoleError.mock.calls.flat().join(' ');
    expect(output).toContain('"errorName":"Error"');
    expect(output).toContain('Startup');
    expect(output).not.toContain('SENTINEL-PASSWORD');
    expect(output).not.toContain('SENTINEL-NAME');
    expect(output).not.toContain('SENTINEL_CODE');
    expect(output).not.toContain('8675309');
    expect(output).not.toContain('postgres://user');
    expect(output).not.toContain('nested');
  });

  it('keeps safe field paths in a configuration validation message', () => {
    const message = safeConfigurationMessage(
      new Error('Config validation error: PORT: invalid SENTINEL_CONFIG\nDATABASE_URL: invalid'),
    );

    expect(message).toContain('PORT');
    expect(message).toContain('DATABASE_URL');
    expect(message).not.toContain('SENTINEL_CONFIG');
  });

  it('redacts credential-like strings passed to lifecycle logging', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    new SafeNestLogger().error(
      'startup failed database=postgres://user:SENTINEL-PASSWORD@db/db password=SENTINEL-PASSWORD {"password":"SENTINEL-PASSWORD"} PGPASSWORD=SENTINEL-PASSWORD',
      undefined,
      'Startup',
    );

    const output = consoleError.mock.calls.flat().join(' ');
    expect(output).not.toContain('SENTINEL-PASSWORD');
    expect(output).toContain('startup failed');
    expect(output).not.toContain('"password":"SENTINEL-PASSWORD"');
    expect(output).not.toContain('PGPASSWORD=SENTINEL-PASSWORD');
  });

  it('keeps sentinel credentials out of a real Nest initialization failure log', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(createApplication(BrokenStartupModule)).rejects.toThrow();
    await expect(createApplication(RejectedStartupModule)).rejects.toBe(
      'UNLABELLED_STARTUP_SENTINEL',
    );

    const output = consoleError.mock.calls.flat().join(' ');
    expect(output).not.toContain('SENTINEL-STARTUP');
    expect(output).not.toContain('postgres://user');
    expect(output).not.toContain('UNLABELLED_STARTUP_SENTINEL');
    expect(output).toContain('"errorName":"Error"');
    expect(output).toContain('"errorName":"UnknownError"');
  });
});
