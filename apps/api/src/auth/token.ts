import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function safeEqualStrings(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}

export interface GeneratedApiKey {
  token: string;
  prefix: string;
}

/**
 * API keys are high-entropy bearer tokens. The public prefix supports lookup;
 * only a SHA-256 digest of the full token is stored.
 */
export function generateApiKey(): GeneratedApiKey {
  const prefix = `df_${randomToken(9)}`;
  const secret = randomToken(32);
  return {
    token: `${prefix}.${secret}`,
    prefix,
  };
}

export function parseApiKeyToken(token: string): { prefix: string; token: string } | undefined {
  const separator = token.indexOf('.');
  if (separator <= 0 || separator === token.length - 1 || !token.startsWith('df_')) {
    return undefined;
  }

  return {
    prefix: token.slice(0, separator),
    token,
  };
}
