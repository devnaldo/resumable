import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { environmentSchema } from '../src/config/environment.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { HealthModule } from '../src/health/health.module.js';
import type { ReadinessResponse } from '../src/health/health.service.js';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      ignoreEnvFile: true,
      validationSchema: environmentSchema,
    }),
    DatabaseModule.forRoot({
      databaseUrl: 'postgres://resumable:supersecret@127.0.0.1:1/resumable',
      poolMax: 1,
      connectionTimeoutMs: 200,
      idleTimeoutMs: 1_000,
      readinessTimeoutMs: 500,
      applicationName: 'resumable-api-unavailable-test',
    }),
    HealthModule,
  ],
})
class UnavailableDatabaseTestModule {}

describe('database-unavailable readiness', () => {
  let testApplication: TestApplication;

  beforeAll(async () => {
    testApplication = await startTestApplication(UnavailableDatabaseTestModule);
  });

  afterAll(async () => {
    if (testApplication) {
      await testApplication.app.close();
    }
  });

  it('keeps liveness available while PostgreSQL is unavailable', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/health/live`);
    expect(response.status).toBe(200);
  });

  it('returns HTTP 503 with a safe readiness body when PostgreSQL is unavailable', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/health/ready`);
    const body = (await response.json()) as ReadinessResponse;
    const serialized = JSON.stringify(body);

    expect(response.status).toBe(503);
    expect(body.status).toBe('not_ready');
    expect(body.checks).toEqual([expect.objectContaining({ name: 'database', status: 'down' })]);
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('postgres://');
  });
});
it('releases an in-flight readiness socket before Fastify drains requests', async () => {
  const sockets = new Set<Socket>();
  const peer = createServer((socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.resume();
  });
  peer.listen(0, '127.0.0.1');
  await once(peer, 'listening');
  const address = peer.address();
  if (!address || typeof address === 'string') {
    throw new Error('Expected an IPv4 test peer');
  }

  @Module({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, validationSchema: environmentSchema }),
      DatabaseModule.forRoot({
        databaseUrl: `postgres://resumable:local@127.0.0.1:${address.port}/resumable`,
        readinessTimeoutMs: 4_000,
      }),
      HealthModule,
    ],
  })
  class SilentDatabaseTestModule {}

  let testApplication: TestApplication | undefined;
  let shutdown: Promise<void> | undefined;
  try {
    testApplication = await startTestApplication(SilentDatabaseTestModule);
    const connected = once(peer, 'connection', { signal: AbortSignal.timeout(2_000) });
    const response = fetch(`${testApplication.baseUrl}/api/v1/health/ready`, {
      headers: { connection: 'close' },
      signal: AbortSignal.timeout(6_000),
    });
    // Observe a failed fetch even if an earlier assertion ends the test.
    void response.catch(() => undefined);
    await connected;
    const [socket] = sockets;
    if (!socket) throw new Error('Expected an active readiness socket');
    const peerClosed = once(socket, 'close', { signal: AbortSignal.timeout(6_000) });

    const started = performance.now();
    shutdown = testApplication.app.close();
    const [reply] = await Promise.all([response, shutdown, peerClosed]);

    expect(reply.status).toBe(503);
    expect(sockets.size).toBe(0);
    expect(performance.now() - started).toBeLessThan(2_000);
  } finally {
    for (const socket of sockets) socket.destroy();
    peer.close();
    await (shutdown ?? testApplication?.app.close());
  }
});
