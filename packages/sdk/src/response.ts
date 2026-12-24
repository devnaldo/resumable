import { ResumableProtocolError } from './errors.js';
import type { ApiErrorEnvelope } from './types.js';

export async function readBoundedBody(response: Response, maxBytes: number): Promise<string> {
  const declared = response.headers.get('content-length');
  if (declared !== null) {
    const length = Number(declared);
    if (Number.isFinite(length) && length > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new ResumableProtocolError(`Resumable response exceeded ${maxBytes} bytes.`);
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
        throw new ResumableProtocolError(`Resumable response exceeded ${maxBytes} bytes.`);
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join('');
  } finally {
    reader.releaseLock();
  }
}

export function parseErrorBody(text: string): ApiErrorEnvelope {
  if (text.length === 0) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as ApiErrorEnvelope;
    }
  } catch {
    // Fall through to a bounded plain-text message.
  }
  return { message: text.slice(0, 500) };
}
