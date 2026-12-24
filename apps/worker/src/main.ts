import { processProviderCheck } from './provider-checks.js';
import { randomUUID } from 'node:crypto';
import {
  createDatabase,
  parseDatabaseEnvironment,
  safeErrorMetadata,
  toDatabaseConfig,
} from '@resumable/database';
import { ExecutionStore, OperationalMetrics, WorkerRuntime } from '@resumable/execution';
import { safeWorkerConfigurationFields, workerEnvironmentSchema } from './config.js';
import { createWorkerLlmConfiguration } from './llm.js';
import { createWorkerLogger } from './logger.js';

const HARD_EXIT_GRACE_MS = 5_000;

async function main(): Promise<void> {
  const environment = workerEnvironmentSchema.parse(process.env);
  const database = createDatabase(
    toDatabaseConfig(
      parseDatabaseEnvironment(environment),
      `${environment.WORKER_ID.slice(0, 40)}-worker`,
    ),
    {
      // PostgreSQL must release transaction locks if the process stalls
      // between statements while still holding its TCP connection open.
      idleInTransactionTimeoutMs: Math.min(environment.WORKER_LEASE_MS, 30_000),
      onPoolError: (error) => {
        const metadata = safeErrorMetadata(error);
        console.log(
          JSON.stringify({
            level: 'error',
            workerId: environment.WORKER_ID,
            event: 'pool_error',
            errorName: metadata.errorName,
            ...(metadata.errorCode ? { code: metadata.errorCode } : {}),
          }),
        );
      },
    },
  );

  const llm = createWorkerLlmConfiguration(environment, database);
  console.log(
    JSON.stringify({
      level: 'info',
      workerId: environment.WORKER_ID,
      event: 'llm_providers_configured',
      providers: llm.providers,
    }),
  );
  const metrics =
    environment.OPERATIONAL_METRICS_INTERVAL_MS > 0 &&
    ['info', 'debug', 'trace'].includes(environment.LOG_LEVEL)
      ? new OperationalMetrics()
      : undefined;
  const metricsTimer =
    metrics === undefined
      ? undefined
      : setInterval(() => {
          console.log(
            JSON.stringify({
              level: 'info',
              event: 'operational_metrics',
              schemaVersion: 1,
              process: 'worker',
              time: new Date().toISOString(),
              ...metrics.snapshot(database, environment.DATABASE_POOL_MAX),
            }),
          );
        }, environment.OPERATIONAL_METRICS_INTERVAL_MS);
  metricsTimer?.unref();
  const store = new ExecutionStore(database, metrics);
  const runtime = new WorkerRuntime(store, {
    workerId: environment.WORKER_ID,
    concurrency: environment.WORKER_CONCURRENCY,
    leaseMs: environment.WORKER_LEASE_MS,
    pollIntervalMs: environment.WORKER_POLL_INTERVAL_MS,
    pollMaxIntervalMs: environment.WORKER_POLL_MAX_INTERVAL_MS,
    recoveryIntervalMs: environment.WORKER_RECOVERY_INTERVAL_MS,
    recoveryBatchSize: environment.WORKER_RECOVERY_BATCH_SIZE,
    registry: llm.registry,
    ...(metrics === undefined ? {} : { metrics }),
    logger: createWorkerLogger({
      workerId: environment.WORKER_ID,
      level: environment.LOG_LEVEL,
    }),
  });

  let stopping = false;
  let hardExit: NodeJS.Timeout | undefined;
  const armShutdownDeadline = (): void => {
    hardExit ??= setTimeout(() => {
      console.log(
        JSON.stringify({
          level: 'error',
          workerId: environment.WORKER_ID,
          event: 'shutdown_hard_deadline',
        }),
      );
      process.exit(1);
    }, environment.WORKER_SHUTDOWN_DEADLINE_MS + HARD_EXIT_GRACE_MS);
  };
  const shutdown = (signal: 'SIGTERM' | 'SIGINT'): void => {
    if (stopping) return;
    stopping = true;
    console.log(
      JSON.stringify({
        level: 'info',
        workerId: environment.WORKER_ID,
        event: 'shutdown_requested',
        signal,
      }),
    );
    armShutdownDeadline();
    void runtime.stop(environment.WORKER_SHUTDOWN_DEADLINE_MS);
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));

  let check: Promise<void> | undefined;
  const checkTimer = setInterval(
    () => {
      if (stopping || check) return;
      check = processProviderCheck(database)
        .catch(() =>
          console.log(JSON.stringify({ level: 'warn', event: 'provider_check_unavailable' })),
        )
        .finally(() => {
          check = undefined;
        });
    },
    Math.max(environment.WORKER_POLL_INTERVAL_MS, 500),
  );
  checkTimer.unref();
  let failed = false;
  try {
    await runtime.run();
  } catch (error) {
    const metadata = safeErrorMetadata(error);
    failed = true;
    console.log(
      JSON.stringify({
        level: 'error',
        workerId: environment.WORKER_ID,
        event: 'worker_runtime_failed',
        errorName: metadata.errorName,
        ...(metadata.errorCode ? { code: metadata.errorCode } : {}),
      }),
    );
  } finally {
    armShutdownDeadline();
    clearInterval(metricsTimer);
    clearInterval(checkTimer);
    await check;
    await runtime.stop(environment.WORKER_SHUTDOWN_DEADLINE_MS);
    await database.close().catch((error: unknown) => {
      failed = true;
      const metadata = safeErrorMetadata(error);
      console.log(
        JSON.stringify({
          level: 'error',
          workerId: environment.WORKER_ID,
          event: 'close_error',
          errorName: metadata.errorName,
          ...(metadata.errorCode ? { code: metadata.errorCode } : {}),
          requestId: randomUUID(),
        }),
      );
    });
    clearTimeout(hardExit);
  }
  // The executable owns the process. A failed executor may still hold its own
  // handles even after the worker has stopped and the database has drained.
  if (failed || stopping) process.exit(failed ? 1 : 0);
}

main().catch((error: unknown) => {
  const metadata = safeErrorMetadata(error);
  const fields = safeWorkerConfigurationFields(error);
  console.log(
    JSON.stringify({
      level: 'error',
      event: 'worker_startup_failed',
      errorName: metadata.errorName,
      ...(metadata.errorCode ? { code: metadata.errorCode } : {}),
      ...(fields.length > 0 ? { fields } : {}),
    }),
  );
  process.exit(1);
});
