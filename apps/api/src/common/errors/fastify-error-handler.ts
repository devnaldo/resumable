import { HttpException } from '@nestjs/common';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import {
  errorCodeForStatus,
  safeErrorMetadata,
  safeStatusMessage,
  statusTitle,
} from './safe-error.js';

function statusCodeFrom(error: unknown): number {
  if (error instanceof HttpException) {
    return error.getStatus();
  }

  if (typeof error === 'object' && error !== null) {
    const candidate = (error as { statusCode?: unknown }).statusCode;
    if (
      typeof candidate === 'number' &&
      Number.isInteger(candidate) &&
      candidate >= 400 &&
      candidate <= 599
    ) {
      return candidate;
    }
  }

  return 500;
}

/**
 * Shared normalizer for Fastify's `frameworkErrors` hook. Node HTTP parser-level
 * failures may occur before Fastify assigns a request ID; those cannot be
 * correlated by application code.
 */
export function handleFrameworkError(
  error: FastifyError,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  if (reply.sent || reply.raw.headersSent) {
    return;
  }

  const statusCode = statusCodeFrom(error);
  const pathname = (request.url ?? '/').split('?')[0] || '/';
  const requestId = request.id;

  if (statusCode >= 500) {
    const metadata = safeErrorMetadata(error);
    request.log.error(
      {
        errorName: metadata.errorName,
        ...(metadata.errorCode ? { errorCode: metadata.errorCode } : {}),
        statusCode,
        method: request.method,
        url: pathname,
        requestId,
      },
      'Unhandled framework error',
    );
  }

  reply.header('x-request-id', requestId);
  reply
    .status(statusCode)
    .type('application/json; charset=utf-8')
    .send({
      statusCode,
      code: errorCodeForStatus(statusCode),
      error: statusTitle(statusCode),
      message: safeStatusMessage(statusCode),
      path: pathname,
      method: request.method,
      requestId,
      timestamp: new Date().toISOString(),
    });
}
