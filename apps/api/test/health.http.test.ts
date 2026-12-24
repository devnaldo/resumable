import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LivenessResponse, ReadinessResponse } from '../src/health/health.service.js';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('health HTTP endpoints', () => {
  let testApplication: TestApplication;

  beforeAll(async () => {
    testApplication = await startTestApplication();
  });

  afterAll(async () => {
    if (testApplication) {
      await testApplication.app.close();
    }
  });

  it('returns liveness at the versioned API path', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/health/live`);
    const body = (await response.json()) as LivenessResponse;

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(body.status).toBe('ok');
    expect(body.service).toBe('resumable-api');
    expect(body.uptimeSeconds).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
  });

  it('returns readiness with a real database check', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/health/ready`);
    const body = (await response.json()) as ReadinessResponse;

    expect(response.status).toBe(200);
    expect(body.status).toBe('ready');
    expect(body.checks).toHaveLength(1);
    expect(body.checks[0]).toMatchObject({ name: 'database', status: 'up' });
    expect(body.checks[0]?.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('returns a server-generated request identifier', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/health/live`);
    const requestId = response.headers.get('x-request-id');

    expect(requestId).toMatch(UUID_V4);
  });

  it('does not trust a client-supplied request identifier', async () => {
    const suppliedRequestId = '11111111-1111-4111-8111-111111111111';
    const response = await fetch(`${testApplication.baseUrl}/api/v1/health/live`, {
      headers: { 'x-request-id': suppliedRequestId },
    });

    const requestId = response.headers.get('x-request-id');

    expect(requestId).toMatch(UUID_V4);
    expect(requestId).not.toBe(suppliedRequestId);
  });
});
