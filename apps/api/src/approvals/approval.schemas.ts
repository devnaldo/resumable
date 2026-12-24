import { z } from 'zod';
import { isPostgresText } from '../common/validation/zod.js';

export const approvalStatusSchema = z.enum([
  'pending',
  'approved',
  'rejected',
  'expired',
  'cancelled',
]);

export const approvalListSchema = z
  .object({
    status: approvalStatusSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();

export const approvalDecisionSchema = z
  .object({
    decision: z.enum(['approve', 'reject']),
    reason: z.string().trim().min(1).max(2_000).refine(isPostgresText),
    idempotencyKey: z.string().trim().min(1).max(200).refine(isPostgresText),
  })
  .strict();
