// Test-only preload. Reject every outbound HTTP request outside this deterministic fixture.
const prefix = 'https://generativelanguage.googleapis.com/v1beta/models';
const model = 'op03-calculator';
const fixtureKeys = new Set(['fixture-operation-03-original', 'fixture-operation-03-rotated']);

globalThis.fetch = async (input, options) => {
  const url = new URL(String(input));
  const bytes = new Headers(options?.headers);
  if (options?.signal?.aborted) throw options.signal.reason;
  if (!url.href.startsWith(prefix)) throw new Error('Unexpected fixture destination.');
  if (options?.redirect !== 'error') throw new Error('Fixture requires redirects to be blocked.');
  if (!fixtureKeys.has(bytes.get('x-goog-api-key'))) {
    return Response.json({ error: { code: 401 } }, { status: 401 });
  }
  if (url.href === prefix && (options?.method === undefined || options.method === 'GET')) {
    return Response.json({
      models: [{ name: `models/${model}`, supportedGenerationMethods: ['generateContent'] }],
    });
  }
  if (url.href !== `${prefix}/${model}:generateContent` || options?.method !== 'POST') {
    return Response.json({ error: { code: 404 } }, { status: 404 });
  }

  const request = JSON.parse(String(options.body));
  const calculator = request.tools?.some(({ functionDeclarations }) =>
    functionDeclarations.some(({ name }) => name === 'calculator'),
  );
  if (!calculator) return Response.json({ error: { code: 400 } }, { status: 400 });
  const calculation = request.contents
    .flatMap(({ parts }) => parts)
    .find(({ functionResponse }) => functionResponse?.name === 'calculator')?.functionResponse;
  const part = calculation
    ? { text: JSON.stringify({ result: calculation.response.result.value }) }
    : {
        functionCall: {
          name: 'calculator',
          id: 'operation-03-calculation',
          args: { expression: '2+3' },
        },
      };
  return Response.json({
    candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 6, totalTokenCount: 18 },
  });
};
