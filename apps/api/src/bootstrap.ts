import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { VersioningType, type DynamicModule, type Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyCors from '@fastify/cors';
import type { FastifyRequest, FastifyServerOptions } from 'fastify';
import { AppModule } from './app.module.js';
import { handleFrameworkError } from './common/errors/fastify-error-handler.js';
import { safeErrorMetadata } from './common/errors/safe-error.js';
import type { Environment } from './config/environment.js';
import { assertCorsOrigins } from './config/cors.js';
import { SafeNestLogger } from './logging/safe-nest-logger.js';
import { configureOperationalMetrics } from './logging/operational-metrics.js';

export type ApplicationModule = Type<unknown> | DynamicModule;

export interface ApplicationOptions {
  loggerStream?: NodeJS.WritableStream;
  loggerLevel?: string;
  /** Trust X-Forwarded-* headers from a same-host reverse proxy. */
  trustProxy?: boolean;
  /** Programmatic CORS override; production defaults to validated CORS_ORIGINS. */
  corsOrigins?: readonly string[];
  /** Programmatic sampling override; production uses validated environment. */
  operationalMetricsIntervalMs?: number;
}

/**
 * Fastify owns request logging. Nest startup logs use SafeNestLogger.
 * Request IDs are always generated here and are never accepted from a client
 * supplied header. Request log URLs omit query strings.
 */
function createFastifyAdapter(options: ApplicationOptions): FastifyAdapter {
  const logger: FastifyServerOptions['logger'] = {
    level: 'info',
    serializers: {
      err: (error) => {
        const { errorName, errorCode } = safeErrorMetadata(error);
        return {
          type: errorName,
          message: 'Internal error',
          stack: '',
          ...(errorCode ? { code: errorCode } : {}),
        };
      },
      req: (request: FastifyRequest) => ({
        method: request.method,
        url: request.url.split('?')[0] || request.url,
        host: request.host,
        remoteAddress: request.ip,
        remotePort: request.socket?.remotePort ?? 0,
      }),
    },
    ...(options.loggerStream ? { stream: options.loggerStream } : {}),
  };

  return new FastifyAdapter({
    logger,
    bodyLimit: 128 * 1024,
    trustProxy: options.trustProxy ?? false,
    genReqId: () => randomUUID(),
    requestIdHeader: false,
    frameworkErrors: handleFrameworkError,
  });
}

function configureApplication(app: NestFastifyApplication, options: ApplicationOptions): void {
  app.setGlobalPrefix('api');
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });

  const configService = app.get(ConfigService);
  const fastify = app.getHttpAdapter().getInstance();

  // The logger is created before configuration validation, so its level is
  // applied only after ConfigModule has accepted the environment.
  fastify.log.level =
    options.loggerLevel ?? configService.getOrThrow<Environment['LOG_LEVEL']>('LOG_LEVEL');

  fastify.addHook('onRequest', (request, reply, done) => {
    reply.header('x-request-id', request.id);
    reply.header('cache-control', 'no-store');
    done();
  });

  app.enableShutdownHooks();
}

/**
 * Builds a configured application without starting a listener. Fastify's
 * frameworkErrors hook covers routing failures before Nest's exception layer.
 */
export async function createApplication(
  module: ApplicationModule = AppModule,
  options: ApplicationOptions = {},
): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    module,
    createFastifyAdapter(options),
    {
      abortOnError: false,
      logger: new SafeNestLogger(),
    },
  );

  configureApplication(app, options);

  const configService = app.get(ConfigService);
  await app.register(fastifyCookie);

  const corsOrigins =
    options.corsOrigins ?? configService.getOrThrow<Environment['CORS_ORIGINS']>('CORS_ORIGINS');

  try {
    if (options.corsOrigins) {
      assertCorsOrigins(options.corsOrigins);
    }

    if (corsOrigins.length > 0) {
      await app.register(fastifyCors, {
        origin: [...corsOrigins],
        credentials: true,
        methods: ['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: [
          'content-type',
          'authorization',
          'x-csrf-token',
          'x-request-id',
          'idempotency-key',
          'last-event-id',
        ],
        exposedHeaders: ['x-request-id'],
        maxAge: 600,
      });
    }
    configureOperationalMetrics(app, options.operationalMetricsIntervalMs);
  } catch (error) {
    await app.close().catch(() => undefined);
    throw error;
  }

  return app;
}
