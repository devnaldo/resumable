import { Injectable, Module, type OnApplicationShutdown } from '@nestjs/common';
import { DatabaseReadinessProbe, type DatabaseClient } from '@resumable/database';
import { describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { DATABASE_CLIENT } from '../src/database/database.constants.js';
import { startTestApplication } from './helpers/start-test-application.js';

@Injectable()
class ShutdownProbe implements OnApplicationShutdown {
  called = false;

  onApplicationShutdown(): void {
    this.called = true;
  }
}

@Module({
  imports: [AppModule],
  providers: [ShutdownProbe],
})
class LifecycleTestModule {}

async function expectConnectionRefused(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
    throw new Error('Expected the HTTP listener to refuse the connection');
  } catch (error) {
    expect(error).toBeInstanceOf(TypeError);
    const cause = (error as TypeError & { cause?: { code?: unknown } }).cause;
    expect(cause?.code).toBe('ECONNREFUSED');
  }
}

describe('application lifecycle', () => {
  it('starts, serves requests, and closes its HTTP socket', async () => {
    const { app, baseUrl } = await startTestApplication();

    try {
      const response = await fetch(`${baseUrl}/api/v1/health/live`);
      expect(response.status).toBe(200);
    } finally {
      await app.close();
    }

    await expectConnectionRefused(
      fetch(`${baseUrl}/api/v1/health/live`, {
        signal: AbortSignal.timeout(2_000),
      }),
    );
  });

  it('executes application shutdown hooks when the application closes', async () => {
    const { app } = await startTestApplication(LifecycleTestModule);
    const probe = app.get(ShutdownProbe);

    expect(probe.called).toBe(false);
    await app.close();
    expect(probe.called).toBe(true);
  });

  it('closes the PostgreSQL pool and readiness probe on shutdown', async () => {
    const { app } = await startTestApplication();
    const client = app.get<DatabaseClient>(DATABASE_CLIENT);
    const readiness = app.get(DatabaseReadinessProbe);

    await expect(client.db.selectFrom('app_metadata').selectAll().execute()).resolves.toHaveLength(
      1,
    );
    await expect(readiness.check(1_000)).resolves.toBeUndefined();

    await app.close();

    await expect(client.db.selectFrom('app_metadata').selectAll().execute()).rejects.toThrow(
      /Cannot use a pool after calling end on the pool/i,
    );
    await expect(readiness.check(100)).rejects.toThrow(/closed/i);
  });
});
