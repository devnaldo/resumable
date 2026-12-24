import { LlmProviderError } from './errors.js';
import {
  DEFAULT_LLM_LIMITS,
  type JsonObject,
  type LlmCompleteOptions,
  type LlmFinishReason,
  type LlmProvider,
  type LlmProviderLimits,
  type LlmRequest,
  type LlmResponse,
  type LlmToolCall,
  type LlmUsage,
} from './types.js';
import { validateLlmResponse } from './validation.js';

export interface MockLlmResult {
  text?: string | null;
  toolCalls?: LlmToolCall[];
  finishReason?: LlmFinishReason;
  usage?: LlmUsage;
  providerRequestId?: string;
  rawMetadata?: JsonObject;
  latencyMs?: number;
}

export interface MockLlmProviderOptions {
  name?: string;
  handler?: (
    request: LlmRequest,
    options: LlmCompleteOptions,
  ) => MockLlmResult | Promise<MockLlmResult>;
  limits?: LlmProviderLimits;
}

export class MockLlmProvider implements LlmProvider {
  readonly name: string;
  readonly #handler:
    | ((request: LlmRequest, options: LlmCompleteOptions) => MockLlmResult | Promise<MockLlmResult>)
    | undefined;
  readonly #limits: LlmProviderLimits;
  #counter = 0;

  constructor(options: MockLlmProviderOptions = {}) {
    this.name = options.name ?? 'simulated';
    this.#handler = options.handler;
    this.#limits = options.limits ?? DEFAULT_LLM_LIMITS;
  }

  async complete(request: LlmRequest, options: LlmCompleteOptions): Promise<LlmResponse> {
    if (options.signal?.aborted) {
      throw new LlmProviderError({
        kind: 'aborted',
        message: 'The mock provider request was aborted.',
        retryable: false,
        ambiguous: true,
      });
    }
    const result = this.#handler
      ? await this.#handler(request, options)
      : defaultMockResult(request);
    if (options.signal?.aborted) {
      throw new LlmProviderError({
        kind: 'aborted',
        message: 'The mock provider request was aborted.',
        retryable: false,
        ambiguous: true,
      });
    }
    const response: LlmResponse = {
      provider: this.name,
      model: request.model,
      text: result.text !== undefined ? result.text : null,
      toolCalls: result.toolCalls ?? [],
      finishReason: result.finishReason ?? 'stop',
      usage: result.usage ?? {
        inputTokens: 1,
        outputTokens: 1,
        totalTokens: 2,
        reported: true,
      },
      latencyMs: result.latencyMs ?? 0,
      providerRequestId: result.providerRequestId ?? `mock-request-${++this.#counter}`,
      ...(result.rawMetadata !== undefined ? { rawMetadata: result.rawMetadata } : {}),
    };
    validateLlmResponse(response, this.#limits);
    return response;
  }
}

function defaultMockResult(request: LlmRequest): MockLlmResult {
  if (
    request.responseFormat?.type === 'json_object' ||
    request.responseFormat?.type === 'json_schema'
  ) {
    return { text: JSON.stringify({ result: `mock:${request.model}` }) };
  }
  return { text: `Mock response from ${request.model}.` };
}
