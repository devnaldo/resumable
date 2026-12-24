import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createApplication } from './bootstrap.js';
import { AppModule } from './app.module.js';
import { safeConfigurationMessage, safeErrorMetadata } from './common/errors/safe-error.js';
import type { Environment } from './config/environment.js';

const SHUTDOWN_DEADLINE_MS = 5_000;

function armShutdownDeadline(logger: Logger): void {
  const timer = setTimeout(() => {
    logger.error('Application shutdown deadline exceeded');
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS);

  // Do not keep the process alive solely for this safety timer.
  timer.unref();
}

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');
  // Load .env before constructing Fastify so TRUST_PROXY is available for the
  // adapter. ConfigModule still validates the resulting environment.
  try {
    (process as unknown as { loadEnvFile?: () => void }).loadEnvFile?.();
  } catch {
    // A missing .env is normal in container deployments.
  }
  const app = await createApplication(AppModule, {
    trustProxy: process.env['TRUST_PROXY'] === 'true',
  });
  const configService = app.get(ConfigService);

  const host = configService.getOrThrow<Environment['HOST']>('HOST');
  const port = configService.getOrThrow<Environment['PORT']>('PORT');

  process.once('SIGTERM', () => armShutdownDeadline(logger));
  process.once('SIGINT', () => armShutdownDeadline(logger));

  await app.listen(port, host);
  logger.log(`Resumable API listening on http://${host}:${port}/api/v1`);
}

bootstrap().catch((error: unknown) => {
  const logger = new Logger('Bootstrap');
  const metadata = safeErrorMetadata(error);
  const classification = metadata.errorCode
    ? `${metadata.errorName}/${metadata.errorCode}`
    : metadata.errorName;
  const configurationMessage = safeConfigurationMessage(error);

  logger.error(
    configurationMessage
      ? `Resumable API failed to start: ${configurationMessage}`
      : `Resumable API failed to start (${classification})`,
  );
  process.exit(1);
});
