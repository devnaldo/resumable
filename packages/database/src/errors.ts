import { databaseEnvironmentSchema } from './config.js';

export interface SafeErrorMetadata {
  errorName: string;
  errorCode?: string;
  statusCode?: number;
}

const SAFE_ERROR_NAMES = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'AggregateError',
  'DatabaseError',
  'DatabaseTimeoutError',
  'ReadinessAdmissionError',
  'AbortError',
  'TimeoutError',
]);

// A namespace or SQLSTATE-shaped value is still arbitrary exception metadata.
const SAFE_ERROR_CODES = new Set([
  'EACCES',
  'EADDRINUSE',
  'EADDRNOTAVAIL',
  'EAI_AGAIN',
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'FST_ERR_BAD_URL',
  'FST_ERR_ASYNC_CONSTRAINT',
  'FST_ERR_CTP_INVALID_JSON_BODY',
  'FST_ERR_CTP_INVALID_MEDIA_TYPE',
  '28P01', // Invalid PostgreSQL password.
  '3D000', // Invalid database name.
  '42501', // Insufficient privilege.
  '57014', // Query canceled.
  '57P01', // Administrative shutdown.
]);

function safeErrorName(name: string): string {
  return SAFE_ERROR_NAMES.has(name) ? name : 'Error';
}

export function safeErrorCode(code: unknown): string | undefined {
  return typeof code === 'string' && SAFE_ERROR_CODES.has(code) ? code : undefined;
}

export function safeErrorMetadata(error: unknown): SafeErrorMetadata {
  if (error instanceof Error) {
    const candidate = error as Error & {
      code?: unknown;
      status?: unknown;
      statusCode?: unknown;
    };
    const status =
      typeof candidate.statusCode === 'number'
        ? candidate.statusCode
        : typeof candidate.status === 'number'
          ? candidate.status
          : undefined;
    const safeCode = safeErrorCode(candidate.code);

    return {
      errorName: safeErrorName(error.name || 'Error'),
      ...(safeCode !== undefined ? { errorCode: safeCode } : {}),
      ...(status ? { statusCode: status } : {}),
    };
  }

  return { errorName: 'UnknownError' };
}

export function safeDatabaseConfigurationMessage(error: unknown): string | undefined {
  const prefix = 'Invalid database configuration:';
  if (!(error instanceof Error) || !error.message.startsWith(prefix)) {
    return undefined;
  }

  const fields = error.message
    .slice(prefix.length)
    .split('; ')
    .map((issue) => issue.trimStart().split(':', 1)[0]);
  const knownFields = Object.keys(databaseEnvironmentSchema.shape).filter((field) =>
    fields.includes(field),
  );

  return knownFields.length > 0 ? `${prefix} ${knownFields.join(', ')}` : undefined;
}

export function formatSafeError(error: unknown): string {
  const configurationMessage = safeDatabaseConfigurationMessage(error);
  if (configurationMessage) {
    return configurationMessage;
  }

  const metadata = safeErrorMetadata(error);
  return metadata.errorCode ? `${metadata.errorName}/${metadata.errorCode}` : metadata.errorName;
}
