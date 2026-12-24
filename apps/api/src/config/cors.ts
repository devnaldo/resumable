function validateOrigin(origin: string): string {
  const parsed = new URL(origin);

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('CORS origins must use http or https');
  }

  if (parsed.origin !== origin) {
    throw new Error('CORS origins must be exact origins without paths');
  }

  return origin;
}

export function normalizeCorsOrigins(value: string | undefined): string[] {
  if (!value) {
    return [];
  }

  const origins = value
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  return origins.map(validateOrigin);
}

export function assertCorsOrigins(origins: readonly string[]): void {
  for (const origin of origins) {
    validateOrigin(origin);
  }
}
