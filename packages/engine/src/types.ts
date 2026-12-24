import type { NormalizedWorkflowDefinition } from './schema.js';

/** Any value that is representable in JSON. */
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export type WorkflowIssuePath = Array<string | number>;

export interface WorkflowValidationIssue {
  /** Structural location of the problem within the definition. */
  path: WorkflowIssuePath;
  /** Safe, human-readable explanation that never echoes user-supplied values. */
  message: string;
}

export interface WorkflowGraphSummary {
  nodeCount: number;
  edgeCount: number;
  topologicalOrder: string[];
  roots: string[];
  terminals: string[];
  /** Direct dependencies for each node, with sorted keys and sorted values. */
  adjacency: Record<string, string[]>;
  /** Direct dependents for each node, with sorted keys and sorted values. */
  dependents: Record<string, string[]>;
}

export type WorkflowValidationResult =
  | {
      valid: true;
      definition: NormalizedWorkflowDefinition;
      graph: WorkflowGraphSummary;
    }
  | {
      valid: false;
      issues: WorkflowValidationIssue[];
    };
