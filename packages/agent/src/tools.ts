import type { AgentTool, AgentToolContext, AgentToolResult, JsonObject } from './types.js';

const MAX_EXPRESSION_LENGTH = 200;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.-]{1,100}$/;

class CalculatorError extends Error {}

function evaluateExpression(expression: string): number {
  if (expression.length === 0 || expression.length > MAX_EXPRESSION_LENGTH) {
    throw new CalculatorError('Expression length is outside the supported range.');
  }
  let index = 0;
  const peek = (): string | undefined => expression[index];
  const skipWhitespace = (): void => {
    while (/\s/.test(peek() ?? '')) index += 1;
  };
  const parseNumber = (): number => {
    skipWhitespace();
    const start = index;
    if (peek() === '+' || peek() === '-') index += 1;
    while (/[0-9]/.test(peek() ?? '')) index += 1;
    if (peek() === '.') {
      index += 1;
      while (/[0-9]/.test(peek() ?? '')) index += 1;
    }
    const text = expression.slice(start, index);
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text)) {
      throw new CalculatorError('Expression is not a valid decimal number.');
    }
    const value = Number(text);
    if (!Number.isFinite(value)) throw new CalculatorError('Expression number is not finite.');
    return value;
  };
  const parseFactor = (): number => {
    skipWhitespace();
    if (peek() === '-') {
      index += 1;
      return -parseFactor();
    }
    if (peek() === '+') {
      index += 1;
      return parseFactor();
    }
    if (peek() === '(') {
      index += 1;
      const value = parseExpression();
      skipWhitespace();
      if (peek() !== ')') throw new CalculatorError('Expression has an unclosed parenthesis.');
      index += 1;
      return value;
    }
    return parseNumber();
  };
  const parseTerm = (): number => {
    let value = parseFactor();
    for (;;) {
      skipWhitespace();
      const operator = peek();
      if (operator !== '*' && operator !== '/') return value;
      index += 1;
      const right = parseFactor();
      if (operator === '/') {
        if (right === 0) throw new CalculatorError('Division by zero is not allowed.');
        value /= right;
      } else {
        value *= right;
      }
      if (!Number.isFinite(value)) throw new CalculatorError('Expression result is not finite.');
    }
  };
  const parseExpression = (): number => {
    let value = parseTerm();
    for (;;) {
      skipWhitespace();
      const operator = peek();
      if (operator !== '+' && operator !== '-') return value;
      index += 1;
      const right = parseTerm();
      value = operator === '+' ? value + right : value - right;
      if (!Number.isFinite(value)) throw new CalculatorError('Expression result is not finite.');
    }
  };

  const result = parseExpression();
  skipWhitespace();
  if (index !== expression.length) throw new CalculatorError('Expression has trailing input.');
  return result;
}

function failure(
  code: string,
  message: string,
  retryable = false,
  ambiguous = false,
): AgentToolResult {
  return { kind: 'failure', retryable, code, message, ambiguous };
}

const calculatorTool: AgentTool = {
  name: 'calculator',
  description: 'Evaluate a bounded arithmetic expression using +, -, *, /, and parentheses.',
  effectSafety: 'pure',
  parameters: {
    type: 'object',
    properties: { expression: { type: 'string' } },
    required: ['expression'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: { value: { type: 'number' } },
    required: ['value'],
    additionalProperties: false,
  },
  async execute(arguments_) {
    const expression = arguments_['expression'];
    if (typeof expression !== 'string') {
      return failure('CALCULATOR_INVALID_ARGUMENT', 'Expression must be a string.');
    }
    try {
      return { kind: 'success', result: { value: evaluateExpression(expression) } };
    } catch (error) {
      return failure(
        'CALCULATOR_INVALID_EXPRESSION',
        error instanceof CalculatorError ? error.message : 'Expression could not be evaluated.',
      );
    }
  },
};

const transformTool: AgentTool = {
  name: 'transform_data',
  description: 'Select and rename top-level fields in a JSON object.',
  effectSafety: 'pure',
  parameters: {
    type: 'object',
    properties: {
      data: {},
      pick: { type: 'array', items: { type: 'string' } },
      rename: { type: 'object', additionalProperties: { type: 'string' } },
    },
    required: ['data'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: { result: { type: 'object' } },
    required: ['result'],
    additionalProperties: false,
  },
  async execute(arguments_) {
    const data = arguments_['data'];
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return failure('TRANSFORM_INVALID_DATA', 'Data must be a JSON object.');
    }
    const pick = arguments_['pick'];
    const rename = arguments_['rename'];
    const selected = new Set<string>(
      Array.isArray(pick) && pick.every((entry) => typeof entry === 'string')
        ? (pick as string[])
        : Object.keys(data),
    );
    const result: JsonObject = {};
    for (const [key, value] of Object.entries(data)) {
      if (!selected.has(key)) continue;
      const target =
        typeof rename === 'object' &&
        rename !== null &&
        !Array.isArray(rename) &&
        Object.hasOwn(rename, key) &&
        typeof (rename as Record<string, unknown>)[key] === 'string'
          ? ((rename as Record<string, unknown>)[key] as string)
          : key;
      if (target === '__proto__') {
        return failure('TRANSFORM_INVALID_TARGET', 'The requested output field name is reserved.');
      }
      result[target] = value;
    }
    return { kind: 'success', result: { result } };
  },
};

const lookupTool: AgentTool = {
  name: 'mock_lookup',
  description: 'Look up a deterministic mock value by key.',
  effectSafety: 'pure',
  parameters: {
    type: 'object',
    properties: { key: { type: 'string' } },
    required: ['key'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      key: { type: 'string' },
      value: { type: 'string' },
      source: { type: 'string' },
    },
    required: ['key', 'value', 'source'],
    additionalProperties: false,
  },
  async execute(arguments_) {
    const key = arguments_['key'];
    if (typeof key !== 'string' || key.length > 200) {
      return failure('LOOKUP_INVALID_KEY', 'Lookup key must be a bounded string.');
    }
    return { kind: 'success', result: { key, value: `mock:${key}`, source: 'mock' } };
  },
};

const sideEffectTool: AgentTool = {
  name: 'simulated_side_effect',
  description: 'Simulate a non-idempotent external side effect without touching external systems.',
  effectSafety: 'non_idempotent',
  parameters: {
    type: 'object',
    properties: {
      operationId: { type: 'string' },
      mode: { type: 'string', enum: ['success', 'failure', 'unknown'] },
    },
    required: ['operationId'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      operationId: { type: 'string' },
      applied: { type: 'boolean' },
    },
    required: ['operationId', 'applied'],
    additionalProperties: false,
  },
  async execute(arguments_) {
    const operationId = arguments_['operationId'];
    const mode = arguments_['mode'] ?? 'success';
    if (typeof operationId !== 'string' || operationId.length === 0) {
      return failure('SIDE_EFFECT_INVALID_OPERATION', 'Operation identity is required.');
    }
    if (mode === 'failure') {
      return failure('SIMULATED_SIDE_EFFECT_FAILED', 'Simulated side effect failed.');
    }
    if (mode === 'unknown') {
      return {
        kind: 'unknown_outcome',
        code: 'SIMULATED_SIDE_EFFECT_UNKNOWN',
        message: 'Simulated side effect outcome is unknown.',
      };
    }
    if (mode !== 'success') {
      return failure('SIDE_EFFECT_INVALID_MODE', 'Side effect mode is invalid.');
    }
    return { kind: 'success', result: { operationId, applied: true } };
  },
};

type ReadTool = Omit<AgentTool, 'execute'> & {
  execute(args: JsonObject, context: Pick<AgentToolContext, 'signal'>): Promise<AgentToolResult>;
};
export const textStats: ReadTool = {
  name: 'text_stats',
  description: 'Count whitespace-separated words and Unicode code points.',
  effectSafety: 'pure',
  parameters: {
    type: 'object',
    properties: { text: { type: 'string' } },
    required: ['text'],
    additionalProperties: false,
  },
  async execute(args) {
    const text = args['text'];
    if (typeof text !== 'string' || text.length > 32000)
      return failure('INVALID_TEXT', 'Supply up to 32000 UTF-16 units.');
    return {
      kind: 'success',
      result: { words: text.match(/\S+/gu)?.length ?? 0, characters: Array.from(text).length },
    };
  },
};

// A fixed HTTP adapter keeps model-controlled URLs, credentials and redirects out of the worker.
export const httpGet: ReadTool = {
  name: 'http_get',
  description:
    'GET public GitHub repository statistics. Supply repository as owner/name. The name is sent to GitHub.',
  effectSafety: 'idempotent',
  parameters: {
    type: 'object',
    properties: { repository: { type: 'string' } },
    required: ['repository'],
    additionalProperties: false,
  },
  async execute(args, ctx) {
    const repo = args['repository'];
    if (
      typeof repo !== 'string' ||
      !/^[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/.test(repo) ||
      /\/\.{1,2}$/.test(repo)
    )
      return failure('INVALID_REPOSITORY', 'Expected owner/name.');
    const timeout = AbortSignal.timeout(5000);
    try {
      const response = await fetch('https://api.github.com/repos/' + repo, {
        redirect: 'error',
        signal: ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout,
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Resumable' },
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return failure('HTTP_STATUS', 'GitHub returned ' + response.status, response.status >= 500);
      }
      const reader = response.body.getReader();
      let body = '',
        size = 0;
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 65536) return failure('HTTP_LIMIT', 'GitHub response exceeded 64 KiB.');
          body += decoder.decode(value, { stream: true });
        }
      } finally {
        await reader.cancel();
      }
      const data = JSON.parse(body + decoder.decode()) as Record<string, unknown>;
      const stars = data['stargazers_count'],
        forks = data['forks_count'];
      if (
        typeof stars !== 'number' ||
        typeof forks !== 'number' ||
        !Number.isSafeInteger(stars) ||
        !Number.isSafeInteger(forks)
      )
        return failure('HTTP_FORMAT', 'Invalid repository statistics.');
      return { kind: 'success', result: { repository: repo, stars, forks } };
    } catch (error) {
      return failure(
        'HTTP_READ',
        'Could not read GitHub statistics.',
        !ctx.signal?.aborted && !(error instanceof SyntaxError),
      );
    }
  },
};
export const defaultAgentTools: readonly AgentTool[] = [
  httpGet,
  textStats,
  calculatorTool,
  transformTool,
  lookupTool,
  sideEffectTool,
];

export class AgentToolRegistry {
  readonly #tools = new Map<string, AgentTool>();

  constructor(tools: readonly AgentTool[] = defaultAgentTools) {
    for (const tool of tools) this.register(tool);
  }

  register(tool: AgentTool): void {
    if (!TOOL_NAME_PATTERN.test(tool.name)) {
      throw new TypeError('Agent tool names must be safe identifiers.');
    }
    if (this.#tools.has(tool.name)) {
      throw new TypeError(`Duplicate agent tool: ${tool.name}`);
    }
    this.#tools.set(tool.name, Object.freeze({ ...tool }));
  }

  get(name: string): AgentTool | undefined {
    return this.#tools.get(name);
  }

  allowlist(names: readonly string[]): { tools: AgentTool[] } | { missing: string } {
    const tools: AgentTool[] = [];
    for (const name of names) {
      const tool = this.get(name);
      if (!tool) return { missing: name };
      tools.push(tool);
    }
    return { tools };
  }

  names(): string[] {
    return [...this.#tools.keys()].sort();
  }
}

export type { AgentToolContext };
