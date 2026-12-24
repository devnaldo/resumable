import type {
  AgentNode,
  HumanApprovalNode,
  LlmNode,
  ToolNode,
  TransformNode,
  WorkflowDefinition,
  WorkflowInputDefinition,
  WorkflowNode,
} from './types.js';

export interface NodeOptions {
  dependencies?: string[];
  inputs?: Record<string, string>;
  outputs?: string[];
  retry?: { maxAttempts?: number; backoffSeconds?: number };
  timeoutSeconds?: number;
}

function withNodeOptions<T extends WorkflowNode>(node: T, options: NodeOptions = {}): T {
  return {
    ...node,
    ...(options.dependencies !== undefined ? { dependencies: options.dependencies } : {}),
    ...(options.inputs !== undefined ? { inputs: options.inputs } : {}),
    ...(options.outputs !== undefined ? { outputs: options.outputs } : {}),
    ...(options.retry !== undefined ? { retry: options.retry } : {}),
    ...(options.timeoutSeconds !== undefined ? { timeoutSeconds: options.timeoutSeconds } : {}),
  };
}

export function transformNode(
  id: string,
  options: NodeOptions & { description?: string } = {},
): TransformNode {
  const { description, ...nodeOptions } = options;
  return withNodeOptions(
    {
      id,
      type: 'transform',
      config: description === undefined ? {} : { description },
    },
    nodeOptions,
  );
}

export function llmNode(id: string, config: LlmNode['config'], options: NodeOptions = {}): LlmNode {
  return withNodeOptions({ id, type: 'llm', config }, options);
}

export function toolNode(
  id: string,
  config: ToolNode['config'],
  options: NodeOptions = {},
): ToolNode {
  return withNodeOptions({ id, type: 'tool', config }, options);
}

export function agentNode(
  id: string,
  config: AgentNode['config'],
  options: NodeOptions = {},
): AgentNode {
  return withNodeOptions({ id, type: 'agent', config }, options);
}

export function approvalNode(
  id: string,
  config: HumanApprovalNode['config'] = {},
  options: NodeOptions = {},
): HumanApprovalNode {
  return withNodeOptions({ id, type: 'human_approval', config }, options);
}

export class WorkflowBuilder {
  readonly #nodes: WorkflowNode[] = [];
  readonly #description: string | undefined;
  readonly #inputs: WorkflowInputDefinition[] | undefined;

  constructor(options: { description?: string; inputs?: WorkflowInputDefinition[] } = {}) {
    this.#description = options.description;
    this.#inputs = options.inputs;
  }

  node(node: WorkflowNode): this {
    this.#nodes.push(node);
    return this;
  }

  transform(id: string, options: NodeOptions & { description?: string } = {}): this {
    return this.node(transformNode(id, options));
  }

  llm(id: string, config: LlmNode['config'], options: NodeOptions = {}): this {
    return this.node(llmNode(id, config, options));
  }

  tool(id: string, config: ToolNode['config'], options: NodeOptions = {}): this {
    return this.node(toolNode(id, config, options));
  }

  agent(id: string, config: AgentNode['config'], options: NodeOptions = {}): this {
    return this.node(agentNode(id, config, options));
  }

  approval(id: string, config: HumanApprovalNode['config'] = {}, options: NodeOptions = {}): this {
    return this.node(approvalNode(id, config, options));
  }

  build(): WorkflowDefinition {
    if (this.#nodes.length === 0) {
      throw new Error('A workflow definition needs at least one node.');
    }
    return {
      schemaVersion: '1',
      ...(this.#description !== undefined ? { description: this.#description } : {}),
      ...(this.#inputs !== undefined ? { inputs: this.#inputs } : {}),
      nodes: this.#nodes.map((node) => structuredClone(node)),
    };
  }
}

export function workflow(
  options: { description?: string; inputs?: WorkflowInputDefinition[] } = {},
): WorkflowBuilder {
  return new WorkflowBuilder(options);
}

/** Identity helper for explicit, statically typed definitions. */
export function defineWorkflow(definition: WorkflowDefinition): WorkflowDefinition {
  return definition;
}
