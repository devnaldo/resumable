import { Global, Logger, Module, type DynamicModule } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createDatabase,
  parseDatabaseEnvironment,
  toDatabaseConfig,
  type DatabaseClient,
  type DatabaseConfig,
  DatabaseReadinessProbe,
} from '@resumable/database';
import { DATABASE_CLIENT, DATABASE_CONFIG } from './database.constants.js';
import { DatabaseHealthIndicator } from './database-health.indicator.js';
import { DatabaseLifecycleService } from './database-lifecycle.service.js';
import { safeErrorMetadata } from '../common/errors/safe-error.js';

export interface DatabaseModuleOptions {
  databaseUrl?: string;
  poolMax?: number;
  connectionTimeoutMs?: number;
  idleTimeoutMs?: number;
  readinessTimeoutMs?: number;
  readinessMaxConcurrent?: number;
  applicationName?: string;
}

@Global()
@Module({})
export class DatabaseModule {
  static forRoot(options: DatabaseModuleOptions = {}): DynamicModule {
    return {
      module: DatabaseModule,
      global: true,
      providers: [
        {
          provide: DATABASE_CONFIG,
          inject: [ConfigService],
          useFactory: (configService: ConfigService): DatabaseConfig => {
            const environment = parseDatabaseEnvironment({
              DATABASE_URL: options.databaseUrl ?? configService.getOrThrow<string>('DATABASE_URL'),
              DATABASE_POOL_MAX:
                options.poolMax ?? configService.getOrThrow<number>('DATABASE_POOL_MAX'),
              DATABASE_CONNECTION_TIMEOUT_MS:
                options.connectionTimeoutMs ??
                configService.getOrThrow<number>('DATABASE_CONNECTION_TIMEOUT_MS'),
              DATABASE_IDLE_TIMEOUT_MS:
                options.idleTimeoutMs ??
                configService.getOrThrow<number>('DATABASE_IDLE_TIMEOUT_MS'),
              DATABASE_READINESS_TIMEOUT_MS:
                options.readinessTimeoutMs ??
                configService.getOrThrow<number>('DATABASE_READINESS_TIMEOUT_MS'),
              DATABASE_READINESS_MAX_CONCURRENT:
                options.readinessMaxConcurrent ??
                configService.getOrThrow<number>('DATABASE_READINESS_MAX_CONCURRENT'),
            });

            return toDatabaseConfig(environment, options.applicationName ?? 'resumable-api');
          },
        },
        {
          provide: DATABASE_CLIENT,
          inject: [DATABASE_CONFIG],
          useFactory: (config: DatabaseConfig): DatabaseClient =>
            createDatabase(config, {
              onPoolError: (error) => {
                const metadata = safeErrorMetadata(error);
                const classification = metadata.errorCode
                  ? `${metadata.errorName}/${metadata.errorCode}`
                  : metadata.errorName;
                new Logger('DatabasePool').error(
                  `Idle PostgreSQL client error (${classification})`,
                );
              },
            }),
        },
        {
          provide: DatabaseReadinessProbe,
          inject: [DATABASE_CONFIG],
          useFactory: (config: DatabaseConfig): DatabaseReadinessProbe =>
            new DatabaseReadinessProbe(config, {
              maxConcurrent: config.readinessMaxConcurrent,
            }),
        },
        DatabaseLifecycleService,
        DatabaseHealthIndicator,
      ],
      exports: [
        DATABASE_CLIENT,
        DATABASE_CONFIG,
        DatabaseReadinessProbe,
        DatabaseHealthIndicator,
        DatabaseLifecycleService,
      ],
    };
  }
}
