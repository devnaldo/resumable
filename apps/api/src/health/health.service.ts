import { Injectable } from '@nestjs/common';
import { DatabaseHealthIndicator } from '../database/database-health.indicator.js';

export interface LivenessResponse {
  status: 'ok';
  service: 'resumable-api';
  timestamp: string;
  uptimeSeconds: number;
}

export interface ReadinessCheck {
  name: string;
  status: 'up' | 'down';
  latencyMs?: number;
}

export interface ReadinessResponse {
  status: 'ready' | 'not_ready';
  service: 'resumable-api';
  timestamp: string;
  uptimeSeconds: number;
  checks: ReadinessCheck[];
}

@Injectable()
export class HealthService {
  constructor(private readonly databaseHealth: DatabaseHealthIndicator) {}

  getLiveness(): LivenessResponse {
    return {
      status: 'ok',
      service: 'resumable-api',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    };
  }

  async getReadiness(): Promise<ReadinessResponse> {
    const database = await this.databaseHealth.check();

    return {
      status: database.status === 'up' ? 'ready' : 'not_ready',
      service: 'resumable-api',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      checks: [database],
    };
  }
}
