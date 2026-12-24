import { LlmProviderError, type LlmProviderErrorKind } from './errors.js';

function parseErrorBody(bodyText: string): { code?: string; status?: string; reason?: string } {
  try {
    const parsed: unknown = JSON.parse(bodyText);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const root = parsed as Record<string, unknown>;
    const nested =
      typeof root['error'] === 'object' && root['error'] !== null
        ? (root['error'] as Record<string, unknown>)
        : root;
    const code =
      typeof nested['code'] === 'string'
        ? nested['code']
        : typeof nested['code'] === 'number'
          ? String(nested['code'])
          : undefined;
    const status = typeof nested['status'] === 'string' ? nested['status'] : undefined;
    const details = Array.isArray(nested['details']) ? nested['details'] : undefined;
    const reason =
      details !== undefined
        ? details
            .map((detail) =>
              typeof detail === 'object' &&
              detail !== null &&
              typeof (detail as Record<string, unknown>)['reason'] === 'string'
                ? ((detail as Record<string, unknown>)['reason'] as string)
                : undefined,
            )
            .find((value): value is string => value !== undefined)
        : undefined;
    return {
      ...(code !== undefined ? { code } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(reason !== undefined ? { reason } : {}),
    };
  } catch {
    return {};
  }
}

function safeHeader(value: string | null): string | undefined {
  if (value === null) return undefined;
  const cleaned = value.replace(/[\0\p{Surrogate}]/gu, '').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 200) : undefined;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(300_000, Math.round(seconds * 1000));
  }
  const date = Date.parse(value);
  if (Number.isNaN(date)) return undefined;
  return Math.min(300_000, Math.max(0, date - Date.now()));
}

export function throwProviderHttpError(
  providerLabel: string,
  status: number,
  headers: Headers,
  bodyText: string,
): never {
  const parsed = parseErrorBody(bodyText);
  const providerCode = parsed.reason ?? parsed.code ?? parsed.status;
  const requestId = safeHeader(
    headers.get('x-request-id') ?? headers.get('request-id') ?? headers.get('x-goog-request-id'),
  );
  const retryAfterMs = parseRetryAfter(headers.get('retry-after'));
  let kind: LlmProviderErrorKind;
  let retryable = false;
  let ambiguous = false;
  if (status === 400 || status === 422) {
    kind = 'invalid_request';
  } else if (status === 401 || status === 403) {
    kind = 'authentication';
  } else if (status === 404) {
    kind = 'not_found';
  } else if (status === 408) {
    kind = 'timeout';
    ambiguous = true;
  } else if (status === 429) {
    kind = 'rate_limit';
    const quotaCode = `${parsed.code ?? ''} ${parsed.reason ?? ''} ${parsed.status ?? ''}`;
    const quotaExhausted =
      /insufficient_quota|credit_balance|spend_limit|usage_limit|quota|billing|RESOURCE_EXHAUSTED/i.test(
        quotaCode,
      );
    const transientRateLimit = /rate.?limit|RATE_LIMIT_EXCEEDED/i.test(quotaCode);
    retryable = transientRateLimit || !quotaExhausted;
  } else if (status >= 500) {
    kind = 'server';
    ambiguous = true;
  } else {
    kind = 'invalid_request';
  }
  throw new LlmProviderError({
    kind,
    message: `${providerLabel} returned HTTP ${status}.`,
    retryable,
    ambiguous,
    statusCode: status,
    ...(providerCode !== undefined ? { providerCode } : {}),
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    ...(requestId !== undefined ? { requestId } : {}),
  });
}
