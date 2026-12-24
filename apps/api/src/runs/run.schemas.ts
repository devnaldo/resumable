import { z } from 'zod';
import { isPostgresText } from '../common/validation/zod.js';

export const runBudgetSchema = z
  .object({
    tokenLimit: z.number().int().min(0).max(2_147_483_647).optional(),
    costLimitMicros: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
    modelCallLimit: z.number().int().min(0).max(1_000_000).optional(),
    toolCallLimit: z.number().int().min(0).max(1_000_000).optional(),
  })
  .strict();

export const startRunSchema = z
  .object({
    version: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
    input: z.unknown().optional(),
    budget: runBudgetSchema.optional(),
    idempotencyKey: z.string().min(1).max(200).refine(isPostgresText).optional(),
  })
  .strict();

export const paginationSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();

export const runResolutionSchema = z
  .object({
    action: z.enum(['terminate', 'confirm_failure', 'attest_task_outcome', 'resume_safe']),
    taskId: z.string().uuid().optional(),
    outcome: z.enum(['succeeded', 'failed']).optional(),
    outputs: z.unknown().optional(),
    reason: z.string().trim().min(1).max(2_000).refine(isPostgresText),
    evidence: z.unknown().optional(),
    idempotencyKey: z.string().trim().min(1).max(200).refine(isPostgresText),
  })
  .strict();

export const streamQuerySchema = z
  .object({
    after: z
      .string()
      .regex(/^[0-9]{1,19}$/)
      .refine(
        (value) => {
          try {
            return BigInt(value) <= 9_223_372_036_854_775_807n;
          } catch {
            return false;
          }
        },
        { message: 'Stream cursor exceeds bigint range.' },
      )
      .default('0'),
  })
  .strict();

export const historyQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();

export const budgetPaginationSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();

export const replayPaginationSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();

export const eventPaginationSchema = z
  .object({
    after: z
      .string()
      .regex(/^[0-9]{1,19}$/)
      .refine(
        (value) => {
          try {
            return BigInt(value) <= 9_223_372_036_854_775_807n;
          } catch {
            return false;
          }
        },
        { message: 'Event cursor exceeds bigint range.' },
      )
      .default('0'),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();
