import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { z, ZodError } from 'zod';
import { databaseEnvironmentSchema } from '@resumable/database';
import { isSafeProviderBaseUrl } from '@resumable/llm';
import { isGithubRepository } from './github.js';

const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

function isPostgresText(value: string): boolean {
  return !value.includes('\0') && !/\p{Surrogate}/u.test(value);
}

const optionalSecret = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().trim().min(1).max(500).optional(),
);

const providerBaseUrlSchema = z
  .string()
  .url()
  .max(500)
  .refine(
    isSafeProviderBaseUrl,
    'Provider base URL must use https except loopback http, and must not include credentials, a query, or a fragment.',
  );

const workspaceIdSchema = z.uuid().transform((uuid) => uuid.toLowerCase());
const githubRepositorySchema = z.string().refine(isGithubRepository, 'Invalid repository name.');
const githubRepositoriesSchema = z.record(
  workspaceIdSchema,
  z.array(githubRepositorySchema).min(1).max(100),
);

const workerBaseSchema = z
  .object({
    WORKER_ID: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine(isPostgresText, 'WORKER_ID must be valid PostgreSQL text')
      .default(`worker-${hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
    WORKER_LEASE_MS: z.coerce.number().int().min(1_000).max(300_000).default(30_000),
    WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(50).max(10_000).default(500),
    WORKER_POLL_MAX_INTERVAL_MS: z.coerce.number().int().min(500).max(60_000).default(5_000),
    WORKER_RECOVERY_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
    WORKER_RECOVERY_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20),
    WORKER_SHUTDOWN_DEADLINE_MS: z.coerce.number().int().min(1_000).max(60_000).default(15_000),
    LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
    OPERATIONAL_METRICS_INTERVAL_MS: z
      .union([
        z.coerce.number().pipe(z.literal(0)),
        z.coerce.number().int().min(1_000).max(300_000),
      ])
      .default(0),
    OPENAI_API_KEY: optionalSecret,
    OPENAI_BASE_URL: providerBaseUrlSchema.default('https://api.openai.com/v1'),
    OPENAI_MAX_TOKENS_FIELD: z
      .enum(['max_tokens', 'max_completion_tokens'])
      .default('max_completion_tokens'),
    GEMINI_API_KEY: optionalSecret,
    GEMINI_BASE_URL: providerBaseUrlSchema.default(
      'https://generativelanguage.googleapis.com/v1beta',
    ),
    LLM_CREDENTIAL_WORKSPACE_IDS: z
      .string()
      .max(3_700)
      .default('')
      .transform((value) => (value.trim() === '' ? [] : value.split(',').map((id) => id.trim())))
      .pipe(z.array(workspaceIdSchema).max(100)),
    LLM_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(300_000).default(60_000),
    LLM_MAX_REQUEST_BYTES: z.coerce.number().int().min(1_000).max(120_000).default(120_000),
    LLM_MAX_RESPONSE_BYTES: z.coerce.number().int().min(1_000).max(120_000).default(120_000),
    LLM_MAX_OUTPUT_TOKENS: z.coerce.number().int().min(1).max(200_000).default(200_000),
    LLM_MAX_TOOL_ARGUMENT_BYTES: z.coerce.number().int().min(1_000).max(65_536).default(65_536),
    GITHUB_TOKEN: optionalSecret,
    GITHUB_TOKEN_REPOSITORIES: z
      .string()
      .max(30_000)
      .default('')
      .transform((value, context): unknown => {
        try {
          return value.trim() === '' ? {} : (JSON.parse(value) as unknown);
        } catch {
          context.addIssue({ code: 'custom', message: 'Expected a JSON object.' });
          return z.NEVER;
        }
      })
      .pipe(githubRepositoriesSchema),
    GITHUB_API_BASE_URL: providerBaseUrlSchema.default('https://api.github.com'),
    GITHUB_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(15_000),
    GITHUB_MAX_FILES: z.coerce.number().int().min(1).max(3_000).default(300),
    GITHUB_MAX_DIFF_BYTES: z.coerce.number().int().min(1_000).max(1_000_000).default(200_000),
    GITHUB_DEMO_FIXTURE: z
      .enum(['true', 'false'])
      .default('false')
      .transform((value) => value === 'true'),
  })
  .extend(databaseEnvironmentSchema.shape);

export const workerEnvironmentSchema = workerBaseSchema.superRefine((environment, context) => {
  if (
    (environment.OPENAI_API_KEY !== undefined || environment.GEMINI_API_KEY !== undefined) &&
    environment.LLM_CREDENTIAL_WORKSPACE_IDS.length === 0
  ) {
    context.addIssue({
      code: 'custom',
      path: ['LLM_CREDENTIAL_WORKSPACE_IDS'],
      message: 'Set at least one workspace ID to use a live provider key.',
    });
  }
  if (
    environment.GITHUB_TOKEN !== undefined &&
    Object.keys(environment.GITHUB_TOKEN_REPOSITORIES).length === 0
  ) {
    context.addIssue({
      code: 'custom',
      path: ['GITHUB_TOKEN_REPOSITORIES'],
      message: 'Set at least one workspace and repository to use the GitHub token.',
    });
  }
  if (environment.WORKER_POLL_MAX_INTERVAL_MS < environment.WORKER_POLL_INTERVAL_MS) {
    context.addIssue({
      code: 'custom',
      path: ['WORKER_POLL_MAX_INTERVAL_MS'],
      message: 'Maximum poll interval must be at least the base poll interval.',
    });
  }
  if (environment.WORKER_CONCURRENCY > environment.DATABASE_POOL_MAX) {
    context.addIssue({
      code: 'custom',
      path: ['WORKER_CONCURRENCY'],
      message: 'Worker concurrency must not exceed the database pool maximum.',
    });
  }
});

const KNOWN_FIELDS = new Set(Object.keys(workerBaseSchema.shape));

export function safeWorkerConfigurationFields(error: unknown): string[] {
  if (!(error instanceof ZodError)) return [];
  return [
    ...new Set(
      error.issues
        .map((issue) => (typeof issue.path[0] === 'string' ? issue.path[0] : undefined))
        .filter((field): field is string => field !== undefined && KNOWN_FIELDS.has(field)),
    ),
  ].slice(0, 20);
}

export type WorkerEnvironment = z.infer<typeof workerEnvironmentSchema>;
