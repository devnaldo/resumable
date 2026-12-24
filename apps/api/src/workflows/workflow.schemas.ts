import { z } from 'zod';
import { isPostgresText } from '../common/validation/zod.js';
import { uuidSchema } from '../workspaces/workspace.schemas.js';

export const createWorkflowSchema = z
  .object({
    name: z.string().trim().min(1).max(100).refine(isPostgresText),
    description: z.string().max(2_000).refine(isPostgresText).default(''),
  })
  .strict();

export const workflowDefinitionBodySchema = z.object({ definition: z.unknown() }).strict();

export const workflowIdSchema = uuidSchema;

export const versionSchema = z.coerce.number().int().min(1).max(2_147_483_647);

const draftRevision = z.number().int().min(0).max(2_147_483_647);
const draftVersion = draftRevision.positive().nullable();
const coordinate = z.number().min(-1_000_000).max(1_000_000);
const layout = z
  .record(
    z.string().regex(/^(?!__proto__$)[A-Za-z_][A-Za-z0-9_-]{0,63}$/),
    z.strictObject({ x: coordinate, y: coordinate }),
  )
  .refine((value) => Object.keys(value).length <= 100);
export type WorkflowLayout = z.infer<typeof layout>;

export const saveDraftSchema = z.strictObject({
  definition: z.unknown().refine((value) => value !== undefined),
  layout,
  sourceVersion: draftVersion,
  expectedRevision: draftRevision,
});
export const publishDraftSchema = z.strictObject({
  expectedRevision: draftRevision.positive(),
  expectedHead: draftVersion,
});
export type SaveDraftInput = z.infer<typeof saveDraftSchema>;
export type PublishDraftInput = z.infer<typeof publishDraftSchema>;
