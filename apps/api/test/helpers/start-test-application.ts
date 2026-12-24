import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  createApplication,
  type ApplicationModule,
  type ApplicationOptions,
} from '../../src/bootstrap.js';

export interface TestApplication {
  app: NestFastifyApplication;
  baseUrl: string;
}

/**
 * Starts the real application on an ephemeral loopback port. Tests exercise
 * the same bootstrap path as production and must close the returned app.
 */
export async function startTestApplication(
  module?: ApplicationModule,
  options: ApplicationOptions = {},
): Promise<TestApplication> {
  const app = await createApplication(module, options);

  await app.listen(0, '127.0.0.1');
  const baseUrl = await app.getUrl();

  return { app, baseUrl };
}
