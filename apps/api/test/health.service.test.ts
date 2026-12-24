import { describe, expect, it } from 'vitest';
import { HealthService } from '../src/health/health.service.js';
import type { DatabaseHealthIndicator } from '../src/database/database-health.indicator.js';

function healthServiceWith(status: 'up' | 'down'): HealthService {
  const indicator = {
    check: async () => ({
      name: 'database' as const,
      status,
      latencyMs: 1,
    }),
  } as DatabaseHealthIndicator;

  return new HealthService(indicator);
}

describe('HealthService', () => {
  it('reports liveness with process metadata', () => {
    const uptimeBefore = Math.floor(process.uptime());

    const response = healthServiceWith('up').getLiveness();

    expect(response.status).toBe('ok');
    expect(response.service).toBe('resumable-api');
    expect(response.uptimeSeconds).toBeGreaterThanOrEqual(uptimeBefore);
    expect(Number.isNaN(Date.parse(response.timestamp))).toBe(false);
  });

  it('reports readiness when the database check is up', async () => {
    const response = await healthServiceWith('up').getReadiness();

    expect(response.status).toBe('ready');
    expect(response.checks).toEqual([{ name: 'database', status: 'up', latencyMs: 1 }]);
  });

  it('reports not ready when the database check is down', async () => {
    const response = await healthServiceWith('down').getReadiness();

    expect(response.status).toBe('not_ready');
    expect(response.checks).toEqual([{ name: 'database', status: 'down', latencyMs: 1 }]);
    expect(response).not.toHaveProperty('error');
  });
});
