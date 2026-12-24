import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { DatabaseReadinessProbe } from '@resumable/database';
import { DATABASE_CLIENT } from './database.constants.js';
import type { DatabaseClient } from '@resumable/database';

@Injectable()
export class DatabaseLifecycleService implements BeforeApplicationShutdown, OnApplicationShutdown {
  private readonly logger = new Logger(DatabaseLifecycleService.name);

  constructor(
    @Inject(DATABASE_CLIENT) private readonly client: DatabaseClient,
    @Inject(DatabaseReadinessProbe) private readonly readiness: DatabaseReadinessProbe,
  ) {}

  async beforeApplicationShutdown(): Promise<void> {
    // Cancel probes before Fastify waits for active requests to finish.
    await this.readiness.close();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
    this.logger.debug('PostgreSQL connection pool closed');
  }
}
