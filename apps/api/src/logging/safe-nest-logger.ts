import type { LoggerService } from '@nestjs/common';
import {
  redactSensitiveText,
  safeErrorMetadata,
  type SafeErrorMetadata,
} from '../common/errors/safe-error.js';

function contextSuffix(context?: string): string {
  return context ? ` [${redactSensitiveText(context)}]` : '';
}

function errorLine(error: unknown, context?: string): string {
  const metadata: SafeErrorMetadata = safeErrorMetadata(error);
  return JSON.stringify({
    level: 'error',
    errorName: metadata.errorName,
    ...(metadata.errorCode ? { errorCode: metadata.errorCode } : {}),
    ...(metadata.statusCode ? { statusCode: metadata.statusCode } : {}),
    ...(context ? { context: redactSensitiveText(context) } : {}),
  });
}

/**
 * Nest lifecycle logger. Error objects are reduced to stable metadata; message,
 * cause, and stack are deliberately never serialized. Plain lifecycle strings
 * are redacted for common connection-string and credential patterns.
 */
export class SafeNestLogger implements LoggerService {
  log(message: unknown, context?: string): void {
    this.write('log', message, context);
  }

  error(message: unknown, _stack?: string, context?: string): void {
    // Nest's startup exception handler also forwards primitive rejections here.
    if (message instanceof Error || context === 'ExceptionHandler') {
      console.error(errorLine(message, context));
      return;
    }

    if (typeof message === 'string') {
      console.error(redactSensitiveText(message) + contextSuffix(context));
      return;
    }

    console.error(JSON.stringify({ level: 'error', message: 'Internal error' }));
  }

  warn(message: unknown, context?: string): void {
    this.write('warn', message, context);
  }

  debug(message: unknown, context?: string): void {
    this.write('debug', message, context);
  }

  verbose(message: unknown, context?: string): void {
    this.write('log', message, context);
  }

  private write(level: 'log' | 'warn' | 'debug', message: unknown, context?: string): void {
    if (message instanceof Error) {
      const line = errorLine(message, context);
      if (level === 'warn') {
        console.warn(line);
      } else {
        console.log(line);
      }
      return;
    }

    const text =
      typeof message === 'string' ? redactSensitiveText(message) : '[non-string log payload]';
    const output = `${text}${contextSuffix(context)}`;

    if (level === 'warn') {
      console.warn(output);
    } else {
      console.log(output);
    }
  }
}
