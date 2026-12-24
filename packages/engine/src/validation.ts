import type { ZodError } from 'zod';

import { MAX_JSON_DEPTH, MAX_WORKFLOW_DEFINITION_BYTES } from './constants.js';
import { WorkflowValidationError } from './errors.js';
import { parseNodeInputReference } from './references.js';
import { analyzeWorkflowGraph, type WorkflowGraphAnalysis } from './graph.js';
import {
  workflowDefinitionSchema,
  type NormalizedWorkflowDefinition,
  type NormalizedWorkflowInput,
  type NormalizedWorkflowNode,
} from './schema.js';
import type {
  WorkflowIssuePath,
  WorkflowValidationIssue,
  WorkflowValidationResult,
} from './types.js';

const utf8 = new TextEncoder();

const SCHEMA_MESSAGES: Readonly<Record<string, string>> = {
  invalid_type: 'Expected a value of the required type.',
  too_big: 'Value exceeds the maximum allowed size.',
  too_small: 'Value is below the minimum allowed size.',
  invalid_format: 'Value does not match the required format.',
  invalid_value: 'Value is not one of the allowed options.',
  invalid_union: 'Value does not match any allowed variant.',
  invalid_key: 'An object key is invalid.',
  invalid_element: 'A collection element is invalid.',
  not_multiple_of: 'Value must be a multiple of the required step.',
  unrecognized_keys: 'Unrecognized property is not allowed.',
  custom: 'Value is invalid.',
};

function schemaMessage(code: string): string {
  return SCHEMA_MESSAGES[code] ?? 'Workflow definition is invalid.';
}

function safeSchemaPath(path: readonly PropertyKey[]): WorkflowIssuePath {
  const segments = path.filter(
    (segment): segment is string | number =>
      typeof segment === 'string' || typeof segment === 'number',
  );
  // Report locations up to the containing record. All deeper keys come from
  // the workflow author, including a key that fails record-key validation.
  if (
    (segments[0] === 'nodes' && segments[2] === 'inputs') ||
    (segments[0] === 'inputs' && segments[2] === 'default')
  ) {
    return segments.slice(0, 3);
  }
  if (segments[0] === 'nodes' && segments[2] === 'config' && segments[3] === 'parameters') {
    return segments.slice(0, 4);
  }
  return segments;
}

function mapZodIssues(error: ZodError): WorkflowValidationIssue[] {
  return error.issues.map((issue) => ({
    path: safeSchemaPath(issue.path),
    message: schemaMessage(issue.code),
  }));
}

function validUnicode(value: string): boolean {
  // The Unicode flag treats well-formed pairs as one supplementary code point.
  return !value.includes('\0') && !/\p{Surrogate}/u.test(value);
}

const JSON_CHARACTER_MESSAGE = 'Workflow definition contains invalid Unicode text.';
const JSON_SIZE_MESSAGE = `Workflow definition exceeds the ${MAX_WORKFLOW_DEFINITION_BYTES}-byte limit.`;

function invalidDefinition(message: string): WorkflowValidationResult {
  return { valid: false, issues: [{ path: [], message }] };
}

function inspectJsonValue(value: unknown): string | undefined {
  const stack: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];

  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) {
      continue;
    }

    if (current.depth > MAX_JSON_DEPTH) {
      return 'Workflow definition is too deeply nested.';
    }
    if (typeof current.value === 'string' && !validUnicode(current.value)) {
      return JSON_CHARACTER_MESSAGE;
    }
    if (typeof current.value === 'number' && !Number.isFinite(current.value)) {
      return 'Workflow definition contains a non-finite number.';
    }

    if (Array.isArray(current.value)) {
      if (stack.length + current.value.length > MAX_WORKFLOW_DEFINITION_BYTES) {
        return JSON_SIZE_MESSAGE;
      }
      for (const item of current.value) {
        stack.push({ value: item, depth: current.depth + 1 });
      }
      continue;
    }

    if (typeof current.value === 'object' && current.value !== null) {
      const keys = Object.keys(current.value);
      if (stack.length + keys.length > MAX_WORKFLOW_DEFINITION_BYTES) {
        return JSON_SIZE_MESSAGE;
      }
      for (const key of keys) {
        if (key === '__proto__') {
          return 'Workflow definition contains a reserved JSON key.';
        }
        if (!validUnicode(key)) {
          return JSON_CHARACTER_MESSAGE;
        }
        stack.push({
          value: (current.value as Record<string, unknown>)[key],
          depth: current.depth + 1,
        });
      }
    }
  }

  return undefined;
}

function defaultMatchesType(input: NormalizedWorkflowInput): boolean {
  if (input.default === undefined) {
    return true;
  }

  switch (input.type) {
    case 'string':
      return typeof input.default === 'string';
    case 'number':
      return typeof input.default === 'number';
    case 'boolean':
      return typeof input.default === 'boolean';
    case 'json':
      return true;
  }
}

function validateInputDefinitions(
  inputs: readonly NormalizedWorkflowInput[],
  issues: WorkflowValidationIssue[],
): void {
  const seenNames = new Set<string>();

  inputs.forEach((input, index) => {
    if (seenNames.has(input.name)) {
      issues.push({
        path: ['inputs', index, 'name'],
        message: 'Workflow input names must be unique.',
      });
    } else {
      seenNames.add(input.name);
    }

    if (!defaultMatchesType(input)) {
      issues.push({
        path: ['inputs', index, 'default'],
        message: 'Workflow input default is not compatible with its declared type.',
      });
    }
  });
}

interface NodeStructureResult {
  idsUnique: boolean;
  referencesResolvable: boolean;
  nodeById: Map<string, NormalizedWorkflowNode>;
  outputNamesByNode: Map<string, Set<string>>;
}

function validateNodeStructure(
  nodes: readonly NormalizedWorkflowNode[],
  issues: WorkflowValidationIssue[],
): NodeStructureResult {
  const nodeById = new Map<string, NormalizedWorkflowNode>();
  const outputNamesByNode = new Map<string, Set<string>>();
  let idsUnique = true;

  nodes.forEach((node, index) => {
    if (nodeById.has(node.id)) {
      idsUnique = false;
      issues.push({
        path: ['nodes', index, 'id'],
        message: 'Node IDs must be unique.',
      });
    } else {
      nodeById.set(node.id, node);
    }

    const outputNames = new Set<string>();
    node.outputs.forEach((output, outputIndex) => {
      if (outputNames.has(output)) {
        issues.push({
          path: ['nodes', index, 'outputs', outputIndex],
          message: 'Node output names must be unique.',
        });
      } else {
        outputNames.add(output);
      }
    });
    outputNamesByNode.set(node.id, outputNames);
  });

  let referencesResolvable = true;
  nodes.forEach((node, index) => {
    const seenDependencies = new Set<string>();
    node.dependencies.forEach((dependency, dependencyIndex) => {
      if (seenDependencies.has(dependency)) {
        issues.push({
          path: ['nodes', index, 'dependencies', dependencyIndex],
          message: 'Node dependencies must be unique.',
        });
      } else {
        seenDependencies.add(dependency);
      }

      if (dependency === node.id) {
        referencesResolvable = false;
        issues.push({
          path: ['nodes', index, 'dependencies', dependencyIndex],
          message: 'A node cannot depend on itself.',
        });
      } else if (!nodeById.has(dependency)) {
        referencesResolvable = false;
        issues.push({
          path: ['nodes', index, 'dependencies', dependencyIndex],
          message: 'Node dependency references an unknown node.',
        });
      }
    });
  });

  return { idsUnique, referencesResolvable, nodeById, outputNamesByNode };
}

function validateNodeInputReferences(
  definition: NormalizedWorkflowDefinition,
  nodeById: ReadonlyMap<string, NormalizedWorkflowNode>,
  outputNamesByNode: ReadonlyMap<string, Set<string>>,
  analysis: WorkflowGraphAnalysis | null,
  issues: WorkflowValidationIssue[],
): void {
  const inputNames = new Set(definition.inputs.map((input) => input.name));

  definition.nodes.forEach((node, nodeIndex) => {
    const path = ['nodes', nodeIndex, 'inputs'];
    for (const key of Object.keys(node.inputs).sort()) {
      const value = node.inputs[key];
      if (value === undefined) {
        continue;
      }

      const reference = parseNodeInputReference(value);
      if (reference === null) {
        issues.push({
          path,
          message:
            'Node input values must use $inputs.<name> or $nodes.<id>.outputs.<name> reference syntax.',
        });
        continue;
      }

      if (reference.kind === 'workflow_input') {
        if (!inputNames.has(reference.name)) {
          issues.push({
            path,
            message: 'Node input references an unknown workflow input.',
          });
        }
        continue;
      }

      const target = nodeById.get(reference.nodeId);
      if (target === undefined) {
        issues.push({
          path,
          message: 'Node input references an unknown node.',
        });
        continue;
      }

      if (reference.nodeId === node.id) {
        issues.push({
          path,
          message: 'Node input cannot reference the node itself.',
        });
        continue;
      }

      const targetOutputs = outputNamesByNode.get(reference.nodeId);
      if (targetOutputs === undefined || !targetOutputs.has(reference.outputName)) {
        issues.push({
          path,
          message: 'Node input references an output that the target node does not declare.',
        });
        continue;
      }

      if (analysis !== null) {
        const targetIndex = analysis.indexById.get(reference.nodeId);
        const ancestors = analysis.ancestors.get(node.id) ?? 0n;
        if (targetIndex === undefined || (ancestors & (1n << BigInt(targetIndex))) === 0n) {
          issues.push({
            path,
            message: 'Node input references a node that is not an ancestor.',
          });
        }
      }
    }
  });
}

/**
 * Validates an already-parsed workflow definition, including graph integrity
 * and reference resolution.
 */
function validateParsedDefinition(
  definition: NormalizedWorkflowDefinition,
): WorkflowValidationResult {
  const issues: WorkflowValidationIssue[] = [];

  validateInputDefinitions(definition.inputs, issues);

  const structure = validateNodeStructure(definition.nodes, issues);
  let analysis: WorkflowGraphAnalysis | null = null;

  if (structure.idsUnique && structure.referencesResolvable) {
    const graphResult = analyzeWorkflowGraph(definition.nodes);
    if (graphResult.ok) {
      analysis = graphResult.analysis;
    } else {
      issues.push({
        path: ['nodes'],
        message: 'Workflow contains a dependency cycle.',
      });
    }
  }

  if (structure.idsUnique) {
    validateNodeInputReferences(
      definition,
      structure.nodeById,
      structure.outputNamesByNode,
      analysis,
      issues,
    );
  }

  if (issues.length > 0) {
    return { valid: false, issues };
  }

  if (analysis === null) {
    return {
      valid: false,
      issues: [{ path: ['nodes'], message: 'Workflow graph could not be analyzed.' }],
    };
  }

  return {
    valid: true,
    definition,
    graph: analysis.summary,
  };
}

/**
 * Validates an unknown value as a workflow definition. Never throws for invalid
 * input and never includes user-supplied values in issue messages.
 */
export function validateWorkflowDefinition(input: unknown): WorkflowValidationResult {
  try {
    const invalidJson = inspectJsonValue(input);
    if (invalidJson !== undefined) {
      return invalidDefinition(invalidJson);
    }
    const serialized = JSON.stringify(input);
    if (serialized === undefined) {
      return invalidDefinition('Workflow definition must be JSON-serializable.');
    }
    if (utf8.encode(serialized).byteLength > MAX_WORKFLOW_DEFINITION_BYTES) {
      return invalidDefinition(JSON_SIZE_MESSAGE);
    }
  } catch {
    return invalidDefinition('Workflow definition must be JSON-serializable.');
  }

  let parsed: ReturnType<typeof workflowDefinitionSchema.safeParse>;
  try {
    parsed = workflowDefinitionSchema.safeParse(input);
  } catch (error) {
    if (error instanceof RangeError) {
      return {
        valid: false,
        issues: [{ path: [], message: 'Workflow definition is too deeply nested.' }],
      };
    }
    throw error;
  }

  if (!parsed.success) {
    return { valid: false, issues: mapZodIssues(parsed.error) };
  }

  // The persisted form has defaults applied. Enforce the same limit there so
  // a version returned by storage can be validated again by the engine.
  if (utf8.encode(JSON.stringify(parsed.data)).byteLength > MAX_WORKFLOW_DEFINITION_BYTES) {
    return invalidDefinition(JSON_SIZE_MESSAGE);
  }

  return validateParsedDefinition(parsed.data);
}

/**
 * Validates a serialized JSON workflow definition. Enforces the UTF-8 byte
 * limit before parsing and reports malformed JSON without echoing its content.
 */
export function validateWorkflowDefinitionJson(raw: string): WorkflowValidationResult {
  if (typeof raw !== 'string') {
    return {
      valid: false,
      issues: [{ path: [], message: 'Workflow definition JSON must be a string.' }],
    };
  }

  if (utf8.encode(raw).byteLength > MAX_WORKFLOW_DEFINITION_BYTES) {
    return invalidDefinition(JSON_SIZE_MESSAGE);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      valid: false,
      issues: [{ path: [], message: 'Workflow definition is not valid JSON.' }],
    };
  }

  return validateWorkflowDefinition(parsed);
}

/** Validates a definition, throwing {@link WorkflowValidationError} on failure. */
export function assertValidWorkflowDefinition(input: unknown): NormalizedWorkflowDefinition {
  const result = validateWorkflowDefinition(input);
  if (!result.valid) {
    throw new WorkflowValidationError(result.issues);
  }
  return result.definition;
}
