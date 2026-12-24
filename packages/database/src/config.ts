import { z } from 'zod';

function isPostgresUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'postgres:' || url.protocol === 'postgresql:') &&
      url.hostname.length > 0 &&
      url.pathname.length > 1
    );
  } catch {
    return false;
  }
}

/**
 * Database configuration is validated independently of NestJS so migrations,
 * tests, and other processes can reuse the same contract.
 */
export const databaseEnvironmentSchema = z.object({
  DATABASE_URL: z
    .string()
    .min(1)
    .refine(isPostgresUrl, 'DATABASE_URL must be a PostgreSQL connection URL'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  DATABASE_CONNECTION_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
  DATABASE_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
  DATABASE_READINESS_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(2_000),
  DATABASE_READINESS_MAX_CONCURRENT: z.coerce.number().int().min(1).max(10).default(1),
});

export type DatabaseEnvironment = z.infer<typeof databaseEnvironmentSchema>;

export interface DatabaseConfig {
  connectionString: string;
  poolMax: number;
  connectionTimeoutMs: number;
  idleTimeoutMs: number;
  readinessTimeoutMs: number;
  readinessMaxConcurrent: number;
  applicationName: string;
}

export function parseDatabaseEnvironment(
  source: Record<string, unknown> = process.env,
): DatabaseEnvironment {
  const result = databaseEnvironmentSchema.safeParse(source);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid database configuration: ${details}`);
  }

  return result.data;
}

export function toDatabaseConfig(
  environment: DatabaseEnvironment,
  applicationName = 'resumable-api',
): DatabaseConfig {
  return {
    connectionString: environment.DATABASE_URL,
    poolMax: environment.DATABASE_POOL_MAX,
    connectionTimeoutMs: environment.DATABASE_CONNECTION_TIMEOUT_MS,
    idleTimeoutMs: environment.DATABASE_IDLE_TIMEOUT_MS,
    readinessTimeoutMs: environment.DATABASE_READINESS_TIMEOUT_MS,
    readinessMaxConcurrent: environment.DATABASE_READINESS_MAX_CONCURRENT,
    applicationName,
  };
}
