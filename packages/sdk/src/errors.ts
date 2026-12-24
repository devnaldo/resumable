import type { ApiErrorEnvelope } from './types.js';

export class ResumableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

export class ResumableConfigurationError extends ResumableError {}

export class ResumableNetworkError extends ResumableError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
}

export class ResumableTimeoutError extends ResumableError {
  constructor(readonly timeoutMs: number) {
    super(`Resumable request timed out after ${timeoutMs} ms.`);
  }
}

export class ResumableAbortError extends ResumableError {
  constructor(message = 'Resumable request was aborted.') {
    super(message);
  }
}

export class ResumableProtocolError extends ResumableError {}

export class ResumableApiError extends ResumableError {
  readonly status: number;
  readonly code: string | undefined;
  readonly requestId: string | undefined;
  readonly method: string;
  readonly path: string;
  readonly details: ApiErrorEnvelope;

  constructor(input: {
    status: number;
    method: string;
    path: string;
    requestId?: string | undefined;
    body: ApiErrorEnvelope;
  }) {
    super(input.body.message ?? `Resumable API returned HTTP ${input.status}.`);
    this.status = input.status;
    this.code = input.body.code;
    this.requestId = input.requestId ?? input.body.requestId;
    this.method = input.method;
    this.path = input.path;
    this.details = input.body;
  }
}

export class ResumableStreamAuthorizationError extends ResumableError {
  constructor(
    readonly code: 'authentication_revoked' | 'authorization_revoked',
    requestId?: string,
  ) {
    super(
      code === 'authentication_revoked'
        ? 'Stream authentication was revoked.'
        : 'Stream workspace authorization was revoked.',
    );
    this.requestId = requestId;
  }

  readonly requestId: string | undefined;
}

export class ResumableStreamError extends ResumableError {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable: boolean,
    readonly lastEventId: string,
  ) {
    super(message);
  }
}

export function isResumableError(error: unknown): error is ResumableError {
  return error instanceof ResumableError;
}
