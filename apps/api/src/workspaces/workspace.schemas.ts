import { z } from 'zod';
import { emailSchema } from '../auth/auth.schemas.js';
import { API_KEY_SCOPES } from '../auth/auth.types.js';
import { isPostgresText } from '../common/validation/zod.js';

export const uuidSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    'Invalid identifier.',
  );

export const workspaceNameSchema = z.string().trim().min(1).max(100).refine(isPostgresText);

export const createWorkspaceSchema = z.object({ name: workspaceNameSchema }).strict();

export const workspaceRoleSchema = z.enum(['owner', 'member']);

export const addMemberSchema = z
  .object({
    email: emailSchema,
    role: workspaceRoleSchema.default('member'),
  })
  .strict();

export const updateMemberRoleSchema = z.object({ role: workspaceRoleSchema }).strict();

export const createApiKeySchema = z
  .object({
    name: workspaceNameSchema,
    scopes: z
      .array(z.enum(API_KEY_SCOPES))
      .min(1)
      .max(API_KEY_SCOPES.length)
      .refine((scopes) => new Set(scopes).size === scopes.length, {
        message: 'Scopes must be unique.',
      }),
  })
  .strict();
