import { STATUS_CODES } from 'node:http';
import { safeDatabaseConfigurationMessage, safeErrorCode } from '@resumable/database';
import { environmentSchema } from '../../config/environment.js';

export interface SafeErrorMetadata {
  errorName: string;
  errorCode?: string;
  statusCode?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const SAFE_ERROR_NAMES = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'AggregateError',
  'FastifyError',
  'HttpException',
  'BadRequestException',
  'ConflictException',
  'ForbiddenException',
  'NotFoundException',
  'TooManyRequestsException',
  'UnauthorizedException',
  'UnprocessableEntityException',
  'WorkflowValidationError',
  'InternalServerErrorException',
  'ServiceUnavailableException',
  'DatabaseError',
  'DatabaseTimeoutError',
  'ReadinessAdmissionError',
  'AbortError',
  'TimeoutError',
]);

function safeErrorName(name: string): string {
  return SAFE_ERROR_NAMES.has(name) ? name : 'Error';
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
      ...(status !== undefined && STATUS_CODES[status] ? { statusCode: status } : {}),
    };
  }

  if (isRecord(error)) {
    const name = error['name'];
    return {
      errorName: typeof name === 'string' ? safeErrorName(name) : 'UnknownError',
    };
  }

  return { errorName: 'UnknownError' };
}

/**
 * Keep the known fields from configuration validation. Neither the original
 * issue text nor a prefix-matching exception message is safe to emit.
 */
export function safeConfigurationMessage(error: unknown): string | undefined {
  const prefix = 'Config validation error:';
  if (!(error instanceof Error) || !error.message.startsWith(prefix)) {
    return safeDatabaseConfigurationMessage(error);
  }

  const fields = error.message
    .slice(prefix.length)
    .split(/\n|; /)
    .map((issue) => issue.trimStart().split(':', 1)[0]);
  const knownFields = Object.keys(environmentSchema.shape).filter((field) =>
    fields.includes(field),
  );

  return knownFields.length > 0 ? `${prefix} ${knownFields.join(', ')}` : undefined;
}

export function statusTitle(statusCode: number, fallback = 'Error'): string {
  return STATUS_CODES[statusCode] ?? fallback;
}

export function errorCodeForStatus(statusCode: number): string {
  return statusCode >= 500 ? 'INTERNAL_ERROR' : `HTTP_${statusCode}`;
}

export function safeStatusMessage(statusCode: number): string {
  switch (statusCode) {
    case 400:
      return 'Malformed request.';
    case 401:
      return 'Unauthorized.';
    case 403:
      return 'Forbidden.';
    case 404:
      return 'Not Found.';
    case 408:
      return 'Request timeout.';
    case 409:
      return 'Conflict.';
    case 413:
      return 'Payload too large.';
    case 415:
      return 'Unsupported Media Type.';
    case 422:
      return 'Unprocessable Entity.';
    case 429:
      return 'Too Many Requests.';
    default:
      return statusCode >= 500 ? 'An unexpected error occurred.' : 'Request rejected.';
  }
}

/**
 * Best-effort redaction for human-readable lifecycle logs. Error objects are
 * never serialized; this covers accidental strings passed to the logger.
 */
export function redactSensitiveText(value: string): string {
  return value
    .replace(/\bpostgres(?:ql)?:\/\/[^\s"'`]+/gi, 'postgresql://[redacted]')
    .replace(
      /(["']?(?:PGPASSWORD|DATABASE_URL|password|secret|token|credential)["']?\s*[:=]\s*["']?)[^"'\s,;}]+/gi,
      '$1[redacted]',
    )
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]');
}
