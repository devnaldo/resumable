import { Inject, Injectable, Logger } from '@nestjs/common';
import { DatabaseReadinessProbe } from '@resumable/database';

export interface DatabaseHealthResult {
  name: 'database';
  status: 'up' | 'down';
  latencyMs: number;
}

@Injectable()
export class DatabaseHealthIndicator {
  private readonly logger = new Logger(DatabaseHealthIndicator.name);

  constructor(@Inject(DatabaseReadinessProbe) private readonly probe: DatabaseReadinessProbe) {}

  async check(): Promise<DatabaseHealthResult> {
    const startedAt = Date.now();

    try {
      await this.probe.check();
      return {
        name: 'database',
        status: 'up',
        latencyMs: Date.now() - startedAt,
      };
    } catch {
      // Do not log or return the connection string or driver error details.
      this.logger.warn('Database readiness check failed');
      return {
        name: 'database',
        status: 'down',
        latencyMs: Date.now() - startedAt,
      };
    }
  }
}
