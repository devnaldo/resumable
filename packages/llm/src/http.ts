import { LlmProviderError } from './errors.js';

export interface JsonHttpResponse {
  status: number;
  headers: Headers;
  bodyText: string;
}

export interface JsonHttpOptions {
  headers: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs: number;
  maxResponseBytes: number;
}

async function readBodyWithLimit(
  response: Response,
  maxBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null) {
    const parsed = Number(contentLength);
    if (Number.isFinite(parsed) && parsed > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new LlmProviderError({
        kind: 'response_too_large',
        message: 'The provider response exceeded the configured size limit.',
        retryable: false,
        ambiguous: true,
      });
    }
  }
  if (response.body === null) return '';

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new LlmProviderError({
          kind: 'response_too_large',
          message: 'The provider response exceeded the configured size limit.',
          retryable: false,
          ambiguous: true,
        });
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } catch (error) {
    if (error instanceof LlmProviderError) throw error;
    if (signal.aborted) {
      throw new LlmProviderError({
        kind: 'aborted',
        message: 'The provider response read was aborted.',
        retryable: false,
        ambiguous: true,
      });
    }
    throw new LlmProviderError({
      kind: 'network',
      message: 'The provider response body could not be read.',
      retryable: false,
      ambiguous: true,
    });
  } finally {
    reader.releaseLock();
  }
}

/** POST a JSON body with bounded response reading and no credential logging. */
export async function postJson(
  url: string,
  body: string,
  options: JsonHttpOptions,
): Promise<JsonHttpResponse> {
  const controller = new AbortController();
  let timedOut = false;
  let externallyAborted = false;
  const onExternalAbort = (): void => {
    externallyAborted = true;
    controller.abort();
  };
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });
  if (options.signal?.aborted) onExternalAbort();
  const timer = setTimeout(
    () => {
      timedOut = true;
      controller.abort();
    },
    Math.max(1, options.timeoutMs),
  );

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: options.headers,
      body,
      signal: controller.signal,
      // Never forward provider credentials across a redirect.
      redirect: 'error',
    });
    const bodyText = await readBodyWithLimit(response, options.maxResponseBytes, controller.signal);
    return { status: response.status, headers: response.headers, bodyText };
  } catch (error) {
    if (error instanceof LlmProviderError) throw error;
    if (externallyAborted) {
      throw new LlmProviderError({
        kind: 'aborted',
        message: 'The provider request was aborted.',
        retryable: false,
        ambiguous: true,
      });
    }
    if (timedOut) {
      throw new LlmProviderError({
        kind: 'timeout',
        message: 'The provider request timed out.',
        retryable: false,
        ambiguous: true,
      });
    }
    throw new LlmProviderError({
      kind: 'network',
      message: 'The provider request failed before a definitive response.',
      retryable: false,
      ambiguous: true,
    });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
