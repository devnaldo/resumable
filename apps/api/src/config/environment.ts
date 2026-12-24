import { z } from 'zod';
import { databaseEnvironmentSchema } from '@resumable/database';
import { normalizeCorsOrigins } from './cors.js';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const corsOriginsSchema = z
  .string()
  .trim()
  .optional()
  .transform((value, context) => {
    try {
      return normalizeCorsOrigins(value);
    } catch (error) {
      context.addIssue({
        code: 'custom',
        message: error instanceof Error ? error.message : 'Invalid CORS origin',
      });
      return z.NEVER;
    }
  });

/**
 * The complete set of environment variables the API understands.
 *
 * The schema is also passed to `ConfigModule` as a Standard Schema. Zod strips
 * unknown keys and converts the string values supplied by the process
 * environment into their runtime types. Database variables are reused from the
 * framework-independent database package.
 */
export const environmentSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    HOST: z.string().trim().min(1).default('127.0.0.1'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    OPERATIONAL_METRICS_INTERVAL_MS: z
      .union([
        z.coerce.number().pipe(z.literal(0)),
        z.coerce.number().int().min(1_000).max(300_000),
      ])
      .default(0),
    CORS_ORIGINS: corsOriginsSchema,
    COOKIE_SECURE: z
      .enum(['true', 'false'])
      .optional()
      .transform((value) => (value === undefined ? undefined : value === 'true')),
    TRUST_PROXY: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(168),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(10),
    AUTH_LOGIN_IP_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(30),
    AUTH_REGISTRATION_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(1000).default(30),
    AUTH_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(60),
  })
  .extend(databaseEnvironmentSchema.shape);

export type Environment = z.infer<typeof environmentSchema>;
