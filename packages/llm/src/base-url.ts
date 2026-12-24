import { LlmProviderError } from './errors.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function providerBaseUrlIssue(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'must be a valid absolute URL';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return 'must use http or https';
  }
  if (url.username !== '' || url.password !== '') {
    return 'must not embed credentials';
  }
  if (url.search !== '' || url.hash !== '') {
    return 'must not include a query or fragment';
  }
  if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname)) {
    return 'must use https except for loopback development URLs';
  }
  return undefined;
}

export function isSafeProviderBaseUrl(value: string): boolean {
  return providerBaseUrlIssue(value) === undefined;
}

export function assertSafeProviderBaseUrl(value: string): void {
  const issue = providerBaseUrlIssue(value);
  if (issue !== undefined) {
    throw new LlmProviderError({
      kind: 'provider_not_configured',
      message: `The provider base URL ${issue}.`,
      retryable: false,
      ambiguous: false,
    });
  }
}
