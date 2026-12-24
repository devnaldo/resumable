import { z } from 'zod';

import {
  DEFAULT_RETRY_BACKOFF_SECONDS,
  DEFAULT_RETRY_MAX_ATTEMPTS,
  MAX_IDENTIFIER_LENGTH,
  MAX_NODE_DEPENDENCIES,
  MAX_NODE_INPUTS,
  MAX_NODE_OUTPUTS,
  MAX_RETRY_ATTEMPTS,
  MAX_RETRY_BACKOFF_SECONDS,
  MAX_TIMEOUT_SECONDS,
  MAX_WORKFLOW_DESCRIPTION_LENGTH,
  MAX_WORKFLOW_INPUTS,
  MAX_WORKFLOW_NODES,
} from './constants.js';

export const WORKFLOW_INPUT_TYPES = ['string', 'number', 'boolean', 'json'] as const;
export type WorkflowInputType = (typeof WORKFLOW_INPUT_TYPES)[number];

export const WORKFLOW_NODE_TYPES = ['llm', 'tool', 'agent', 'human_approval', 'transform'] as const;
export type WorkflowNodeType = (typeof WORKFLOW_NODE_TYPES)[number];

// `__proto__` is excluded because Zod record objects cannot preserve it safely.
const IDENTIFIER_PATTERN = /^(?!__proto__$)[A-Za-z_][A-Za-z0-9_-]*$/;

const identifierSchema = z
  .string()
  .min(1)
  .max(MAX_IDENTIFIER_LENGTH)
  .regex(IDENTIFIER_PATTERN, 'Must be a valid identifier.');

const descriptionSchema = (maximum: number) => z.string().max(maximum);

export const retryPolicySchema = z.strictObject({
  maxAttempts: z.number().int().min(1).max(MAX_RETRY_ATTEMPTS).default(DEFAULT_RETRY_MAX_ATTEMPTS),
  backoffSeconds: z
    .number()
    .min(0)
    .max(MAX_RETRY_BACKOFF_SECONDS)
    .default(DEFAULT_RETRY_BACKOFF_SECONDS),
});

const nodeInputsSchema = z
  .record(identifierSchema, z.string())
  .refine((value) => Object.keys(value).length <= MAX_NODE_INPUTS, {
    message: `A node may declare at most ${MAX_NODE_INPUTS} input references.`,
  })
  .default({});

export const workflowInputSchema = z.strictObject({
  name: identifierSchema,
  type: z.enum(WORKFLOW_INPUT_TYPES),
  required: z.boolean().default(true),
  default: z.json().optional(),
});

const providerNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(50)
  .regex(/^[A-Za-z0-9_.-]+$/, 'Must be a valid provider name.');

const llmResponseFormatSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('text') }),
  z.strictObject({ type: z.literal('json_object') }),
  z.strictObject({
    type: z.literal('json_schema'),
    name: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/, 'Must be a valid schema name.'),
    schema: z.json(),
    strict: z.boolean().optional(),
  }),
]);

const llmNodeConfigSchema = z.strictObject({
  provider: providerNameSchema.default('simulated'),
  connectionId: z.uuid().optional(),
  model: z.string().min(1).max(200),
  prompt: z.string().min(1).max(20_000),
  systemPrompt: z.string().max(20_000).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().min(1).max(200_000).optional(),
  responseFormat: llmResponseFormatSchema.optional(),
});

const toolNodeConfigSchema = z.strictObject({
  tool: z.string().min(1).max(100),
  parameters: z.record(z.string(), z.json()).default({}),
});

const agentNodeConfigSchema = z.strictObject({
  agent: z.string().min(1).max(100),
  instructions: descriptionSchema(10_000).optional(),
  provider: providerNameSchema.default('simulated'),
  connectionId: z.uuid().optional(),
  model: z.string().min(1).max(200).default('mock-model'),
  systemPrompt: z.string().max(20_000).optional(),
  tools: z.array(identifierSchema).max(32).default([]),
  maxIterations: z.number().int().min(1).max(64).default(8),
  maxModelCalls: z.number().int().min(1).max(64).default(8),
  maxToolCalls: z.number().int().min(0).max(64).default(16),
  maxDurationSeconds: z.number().int().min(1).max(3_600).default(300),
  maxContextBytes: z.number().int().min(1_024).max(120_000).default(120_000),
  responseFormat: llmResponseFormatSchema.optional(),
});

const humanApprovalNodeConfigSchema = z.strictObject({
  instructions: descriptionSchema(2_000).optional(),
  reason: descriptionSchema(2_000).optional(),
  expiresInSeconds: z.number().int().min(60).max(604_800).optional(),
});

const transformNodeConfigSchema = z.strictObject({
  description: descriptionSchema(2_000).optional(),
});

const nodeBaseShape = {
  id: identifierSchema,
  dependencies: z.array(identifierSchema).max(MAX_NODE_DEPENDENCIES).default([]),
  inputs: nodeInputsSchema,
  outputs: z.array(identifierSchema).max(MAX_NODE_OUTPUTS).default([]),
  retry: retryPolicySchema.optional(),
  timeoutSeconds: z.number().int().min(1).max(MAX_TIMEOUT_SECONDS).optional(),
};

const llmNodeSchema = z.strictObject({
  ...nodeBaseShape,
  type: z.literal('llm'),
  config: llmNodeConfigSchema,
});

const toolNodeSchema = z.strictObject({
  ...nodeBaseShape,
  type: z.literal('tool'),
  config: toolNodeConfigSchema,
});

const agentNodeSchema = z.strictObject({
  ...nodeBaseShape,
  type: z.literal('agent'),
  config: agentNodeConfigSchema,
});

const humanApprovalNodeSchema = z.strictObject({
  ...nodeBaseShape,
  type: z.literal('human_approval'),
  config: humanApprovalNodeConfigSchema,
});

const transformNodeSchema = z.strictObject({
  ...nodeBaseShape,
  type: z.literal('transform'),
  config: transformNodeConfigSchema,
});

export const workflowNodeSchema = z.discriminatedUnion('type', [
  llmNodeSchema,
  toolNodeSchema,
  agentNodeSchema,
  humanApprovalNodeSchema,
  transformNodeSchema,
]);

export const workflowDefinitionSchema = z.strictObject({
  schemaVersion: z.literal('1'),
  description: descriptionSchema(MAX_WORKFLOW_DESCRIPTION_LENGTH).optional(),
  inputs: z.array(workflowInputSchema).max(MAX_WORKFLOW_INPUTS).default([]),
  nodes: z.array(workflowNodeSchema).min(1).max(MAX_WORKFLOW_NODES),
});

/**
 * A declarative workflow definition as supplied by a caller. Defaults are
 * optional on input and are applied by validation.
 */
export type WorkflowDefinition = z.input<typeof workflowDefinitionSchema>;
export type WorkflowNode = z.input<typeof workflowNodeSchema>;
export type WorkflowInput = z.input<typeof workflowInputSchema>;

/** A workflow definition after schema defaults have been applied. */
export type NormalizedWorkflowDefinition = z.output<typeof workflowDefinitionSchema>;
export type NormalizedWorkflowNode = z.output<typeof workflowNodeSchema>;
export type NormalizedWorkflowInput = z.output<typeof workflowInputSchema>;

export type RetryPolicy = z.output<typeof retryPolicySchema>;
