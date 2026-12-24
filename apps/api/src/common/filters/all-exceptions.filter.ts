import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Environment } from '../../config/environment.js';
import {
  errorCodeForStatus,
  safeErrorMetadata,
  safeStatusMessage,
  statusTitle,
} from '../errors/safe-error.js';

interface ErrorResponseBody {
  statusCode: number;
  code: string;
  error: string;
  message: string | string[];
  path: string;
  method: string;
  requestId: string;
  timestamp: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function normalizeMessage(value: unknown, fallback: string): string | string[] {
  if (typeof value === 'string') {
    return value;
  }

  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value;
  }

  return fallback;
}

function fastifyCauseCode(exception: unknown): string | undefined {
  if (!(exception instanceof HttpException)) {
    return undefined;
  }

  const cause = (exception as HttpException & { cause?: unknown }).cause;
  if (typeof cause !== 'object' || cause === null) {
    return undefined;
  }

  const code = (cause as { code?: unknown }).code;
  return typeof code === 'string' && code.startsWith('FST_ERR_') ? code : undefined;
}

function describeHttpException(
  exception: HttpException,
  statusCode: number,
): {
  error: string;
  message: string | string[];
} {
  const response = exception.getResponse();

  if (typeof response === 'string') {
    return {
      error: statusTitle(statusCode, exception.name),
      message: response,
    };
  }

  if (isRecord(response)) {
    const responseError = response['error'];
    const responseMessage = response['message'];

    return {
      error:
        typeof responseError === 'string' ? responseError : statusTitle(statusCode, exception.name),
      message: normalizeMessage(responseMessage, exception.message),
    };
  }

  return {
    error: statusTitle(statusCode, exception.name),
    message: exception.message,
  };
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(
    private readonly httpAdapterHost: HttpAdapterHost,
    private readonly configService: ConfigService,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;
    const context = host.switchToHttp();
    const request = context.getRequest<FastifyRequest>();
    const reply = context.getResponse<FastifyReply>();

    const statusCode =
      exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    const pathname = request.url.split('?')[0] || request.url;
    const nodeEnv = this.configService.get<Environment['NODE_ENV']>('NODE_ENV') ?? 'production';
    const hideInternalDetails = nodeEnv !== 'development';

    let error: string;
    let message: string | string[];

    if (exception instanceof HttpException) {
      ({ error, message } = describeHttpException(exception, statusCode));

      if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR && hideInternalDetails) {
        error = statusTitle(statusCode, 'Internal Server Error');
        message = 'An unexpected error occurred.';
      }
    } else {
      error = statusTitle(statusCode, 'Internal Server Error');
      message = hideInternalDetails
        ? 'An unexpected error occurred.'
        : exception instanceof Error
          ? exception.message
          : 'Unknown error';
    }

    // Fastify parser errors are mapped to HttpExceptions with the FastifyError
    // as their cause. Their messages expose parser details, so use a stable
    // status classification instead of echoing them.
    if (fastifyCauseCode(exception) && statusCode < HttpStatus.INTERNAL_SERVER_ERROR) {
      error = statusTitle(statusCode, 'Request Error');
      message = safeStatusMessage(statusCode);
    }

    if (statusCode >= HttpStatus.INTERNAL_SERVER_ERROR) {
      // Log only stable metadata. Never serialize an exception object, message,
      // cause, or stack: upstream errors may contain credentials or SQL.
      const metadata = safeErrorMetadata(exception);
      request.log.error(
        {
          errorName: metadata.errorName,
          ...(metadata.errorCode ? { errorCode: metadata.errorCode } : {}),
          statusCode,
          method: request.method,
          url: pathname,
          requestId: request.id,
        },
        'Unhandled request error',
      );
    }

    // Never attempt a second response after a response has started.
    if (reply.sent || reply.raw.headersSent) {
      return;
    }

    // Nest's default 404 message includes the full request URL. Replace it with
    // the pathname so query strings cannot be reflected back to clients.
    if (typeof message === 'string' && request.url !== pathname) {
      message = message.split(request.url).join(pathname);
    }

    const body: ErrorResponseBody = {
      statusCode,
      code: errorCodeForStatus(statusCode),
      error,
      message,
      path: pathname,
      method: request.method,
      requestId: request.id,
      timestamp: new Date().toISOString(),
    };

    httpAdapter.reply(reply, body, statusCode);
  }
}
