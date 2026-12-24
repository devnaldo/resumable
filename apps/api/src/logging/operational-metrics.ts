import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { ConfigService } from '@nestjs/config';
import type { DatabaseClient, DatabaseConfig } from '@resumable/database';
import { OperationalMetrics, readQueueMetrics, type QueueMetrics } from '@resumable/execution';
import { DATABASE_CLIENT, DATABASE_CONFIG } from '../database/database.constants.js';

declare module 'fastify' {
  interface FastifyInstance {
    operationalMetrics?: OperationalMetrics;
  }
}

export function configureOperationalMetrics(
  app: NestFastifyApplication,
  intervalOverride?: number,
): void {
  const config = app.get(ConfigService);
  const interval = intervalOverride ?? config.get<number>('OPERATIONAL_METRICS_INTERVAL_MS') ?? 0;
  if (interval === 0) return;
  const fastify = app.getHttpAdapter().getInstance();
  if (!['info', 'debug', 'trace'].includes(fastify.log.level)) return;
  const database = app.get<DatabaseClient>(DATABASE_CLIENT);
  const { poolMax } = app.get<DatabaseConfig>(DATABASE_CONFIG);
  const metrics = new OperationalMetrics();
  metrics.set('activeStreams', 0);
  fastify.decorate('operationalMetrics', metrics);

  fastify.addHook('onResponse', (_request, reply, done) => {
    if (reply.raw.getHeader('content-type') !== 'text/event-stream; charset=utf-8') {
      metrics.count('httpResponses');
      if (reply.statusCode >= 500) metrics.count('httpServerErrors');
      else if (reply.statusCode >= 400) metrics.count('httpClientErrors');
      metrics.observe('httpRequest', reply.elapsedTime);
    }
    done();
  });

  let sampling = false;
  let queue: QueueMetrics | null = null;
  let queueSampledAt: string | null = null;
  const timer = setInterval(() => {
    if (!sampling) {
      sampling = true;
      void readQueueMetrics(database)
        .then((sample) => {
          queue = sample;
          queueSampledAt = new Date().toISOString();
        })
        .catch(() => {
          metrics.count('queueSampleErrors');
          queue = null;
          queueSampledAt = null;
        })
        .finally(() => {
          sampling = false;
        });
    }
    fastify.log.info({
      event: 'operational_metrics',
      schemaVersion: 1,
      process: 'api',
      queueSampledAt,
      ...metrics.snapshot(database, poolMax, queue),
    });
  }, interval);
  timer.unref();
  fastify.addHook('preClose', (done) => {
    clearInterval(timer);
    done();
  });
}
