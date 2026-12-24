import { setTimeout as delay } from 'node:timers/promises';
import { MockLlmProvider, type LlmRequest, type MockLlmResult } from '@resumable/llm';

export const businessModel = 'operation-02c-business';
export const delayedModels = ['operation-02c-summary', 'operation-02c-quality'] as const;
export const businessInputs = {
  currentRevenue: 150_000,
  previousRevenue: 120_000,
  expenses: 90_000,
};
export const businessReport = { growth: 25, netProfit: 60_000, margin: 40 };
export const businessInstructions =
  'Use the calculator and return a JSON object with growth, netProfit, and margin.';

function respondToBusiness(request: LlmRequest): MockLlmResult {
  const inputMessage = request.messages.find((message) => message.role === 'user');
  if (!inputMessage?.content?.startsWith('Inputs:\n')) {
    throw new Error('Business fixture requires mapped workflow inputs.');
  }
  const { currentRevenue, previousRevenue, expenses } = JSON.parse(
    inputMessage.content.slice('Inputs:\n'.length),
  ) as typeof businessInputs;
  if (
    ![currentRevenue, previousRevenue, expenses].every(Number.isFinite) ||
    currentRevenue <= 0 ||
    previousRevenue <= 0 ||
    !request.tools?.some((tool) => tool.name === 'calculator')
  ) {
    throw new Error('Business fixture requires finite revenue and expenses and the calculator.');
  }

  const toolMessages = request.messages.filter((message) => message.role === 'tool');
  const expectedIds = ['growth', 'profit', 'margin'];
  const values = toolMessages.map((message, index) => {
    const content = JSON.parse(message.content ?? 'null') as {
      ok?: boolean;
      result?: { value?: number };
    } | null;
    const value = content?.result?.value;
    if (
      message.toolCallId !== expectedIds[index] ||
      content?.ok !== true ||
      !Number.isFinite(value)
    ) {
      throw new Error('Business fixture received a missing or out-of-order calculator result.');
    }
    return value!;
  });

  const expressions = [
    `((${currentRevenue}-${previousRevenue})/${previousRevenue})*100`,
    `${currentRevenue}-${expenses}`,
    `(${values[1]}/${currentRevenue})*100`,
  ];
  const nextId = expectedIds[values.length];
  if (nextId !== undefined) {
    return {
      finishReason: 'tool_calls',
      toolCalls: [
        { id: nextId, name: 'calculator', arguments: { expression: expressions[values.length]! } },
      ],
    };
  }
  return { text: JSON.stringify({ growth: values[0], netProfit: values[1], margin: values[2] }) };
}

export function operation02cProvider(onRequest?: (request: LlmRequest) => void): MockLlmProvider {
  const fallback = new MockLlmProvider();
  return new MockLlmProvider({
    async handler(request, options) {
      onRequest?.(request);
      if (request.model === businessModel) return respondToBusiness(request);
      if (delayedModels.some((model) => model === request.model)) {
        await delay(1000, undefined, { signal: options.signal });
        return { text: `Completed ${request.model}`, latencyMs: 1000 };
      }
      return fallback.complete(request, options);
    },
  });
}
