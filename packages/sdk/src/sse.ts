import {
  ResumableAbortError,
  ResumableApiError,
  ResumableConfigurationError,
  ResumableProtocolError,
  ResumableStreamAuthorizationError,
  ResumableStreamError,
} from './errors.js';
import type {
  ExecutionEventSummary,
  RunSnapshot,
  RunStreamOptions,
  RunStreamResult,
  RunStatus,
  RunSummary,
} from './types.js';
import { parseErrorBody, readBoundedBody } from './response.js';

const TERMINAL_RUN_STATUSES = new Set<RunStatus>([
  'succeeded',
  'failed',
  'cancelled',
  'needs_attention',
]);

interface StreamArguments {
  baseUrl: string;
  workspaceId: string;
  runId: string;
  apiKey?: string;
  fetch: typeof fetch;
  userAgent: string;
  maxResponseBytes: number;
  options: RunStreamOptions;
  onRequestId: (requestId: string | undefined) => void;
}

interface SseMessage {
  event: string;
  data: string;
  id?: string;
}

async function* parseSse(
  body: ReadableStream<Uint8Array>,
  controller: AbortController,
  maxBytes: number,
  idleTimeoutMs: number,
): AsyncGenerator<SseMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let event = 'message';
  let data: string[] = [];
  let id: string | undefined;
  let frameBytes = 0;

  const dispatch = (): SseMessage | undefined => {
    if (data.length === 0 && event === 'message' && id === undefined) return undefined;
    const message = { event, data: data.join('\n'), ...(id !== undefined ? { id } : {}) };
    event = 'message';
    data = [];
    id = undefined;
    return message;
  };

  try {
    for (;;) {
      const idleTimer = setTimeout(() => controller.abort(), idleTimeoutMs);
      const { done, value } = await reader.read().finally(() => clearTimeout(idleTimer));
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const raw = buffer.slice(0, newline);
        frameBytes += Buffer.byteLength(raw, 'utf8') + 1;
        if (frameBytes > maxBytes) {
          throw new ResumableProtocolError(`Resumable stream frame exceeded ${maxBytes} bytes.`);
        }
        buffer = buffer.slice(newline + 1);
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
        if (line === '') {
          frameBytes = 0;
          const message = dispatch();
          if (message !== undefined) yield message;
        } else if (!line.startsWith(':')) {
          const separator = line.indexOf(':');
          const field = separator < 0 ? line : line.slice(0, separator);
          let value = separator < 0 ? '' : line.slice(separator + 1);
          if (value.startsWith(' ')) value = value.slice(1);
          if (field === 'event') event = value;
          else if (field === 'data') data.push(value);
          else if (field === 'id') id = value;
        }
        newline = buffer.indexOf('\n');
      }
      if (frameBytes + Buffer.byteLength(buffer, 'utf8') > maxBytes) {
        throw new ResumableProtocolError(`Resumable stream frame exceeded ${maxBytes} bytes.`);
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function isCursor(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^(0|[1-9][0-9]{0,18})$/.test(value) &&
    BigInt(value) <= 9_223_372_036_854_775_807n
  );
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ResumableAbortError());
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new ResumableAbortError());
    };
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      Math.max(0, ms),
    );
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function retryDelay(attempt: number, base: number, max: number): number {
  return Math.min(max, base * 2 ** Math.min(attempt, 10));
}

function isTerminal(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

export async function streamRun(args: StreamArguments): Promise<RunStreamResult> {
  const { options } = args;
  const signal = options.signal ?? new AbortController().signal;
  let cursor = options.after ?? '0';
  if (!isCursor(cursor)) throw new ResumableConfigurationError('Invalid execution event cursor.');
  const idleTimeoutMs = options.idleTimeoutMs ?? 45_000;
  if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs < 1 || idleTimeoutMs > 2_147_483_647) {
    throw new ResumableConfigurationError('Invalid stream idle timeout.');
  }
  const maxFrameBytes = options.maxFrameBytes ?? 16 * 1024 * 1024;
  if (!Number.isSafeInteger(maxFrameBytes) || maxFrameBytes < 1) {
    throw new ResumableConfigurationError('Invalid stream frame size limit.');
  }
  const maxAttempts = Math.max(0, options.reconnect?.maxAttempts ?? 5);
  const baseDelay = Math.max(0, options.reconnect?.baseDelayMs ?? 500);
  const maxDelay = Math.max(baseDelay, options.reconnect?.maxDelayMs ?? 8_000);
  const stopOnTerminal = options.stopOnTerminal ?? true;
  let lastRun: RunSummary | undefined;
  let attempt = 0;

  for (;;) {
    if (signal.aborted) throw new ResumableAbortError();
    const controller = new AbortController();
    let externalAborted = false;
    let connectTimedOut = false;
    const onAbort = (): void => {
      externalAborted = true;
      controller.abort(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    const connectTimer = setTimeout(() => {
      connectTimedOut = true;
      controller.abort();
    }, options.connectTimeoutMs ?? 15_000);

    let response: Response;
    try {
      const headers: Record<string, string> = {
        accept: 'text/event-stream',
        'cache-control': 'no-cache',
        'user-agent': args.userAgent,
      };
      if (args.apiKey !== undefined) headers['authorization'] = `Bearer ${args.apiKey}`;
      if (cursor !== '0') headers['last-event-id'] = cursor;
      response = await args.fetch(
        `${args.baseUrl}/workspaces/${args.workspaceId}/runs/${args.runId}/stream?after=${encodeURIComponent(cursor)}`,
        {
          headers,
          redirect: 'error',
          signal: controller.signal,
        },
      );
    } catch {
      clearTimeout(connectTimer);
      signal.removeEventListener('abort', onAbort);
      if (externalAborted || signal.aborted) throw new ResumableAbortError();
      if (connectTimedOut) {
        if (attempt >= maxAttempts) {
          throw new ResumableStreamError(
            'Resumable stream connection timed out.',
            'stream_connect_timeout',
            true,
            cursor,
          );
        }
      } else if (attempt >= maxAttempts) {
        throw new ResumableStreamError(
          'Resumable stream connection failed.',
          'stream_connection_failed',
          true,
          cursor,
        );
      }
      attempt += 1;
      options.onReconnect?.(attempt, cursor);
      await sleep(retryDelay(attempt - 1, baseDelay, maxDelay), signal);
      continue;
    }
    const requestId = response.headers.get('x-request-id') ?? undefined;
    args.onRequestId(requestId);

    if (!response.ok) {
      let text = '';
      try {
        text = await readBoundedBody(response, args.maxResponseBytes);
      } catch (error) {
        if (externalAborted || signal.aborted) throw new ResumableAbortError();
        if (error instanceof ResumableProtocolError) throw error;
      } finally {
        clearTimeout(connectTimer);
        signal.removeEventListener('abort', onAbort);
      }
      const body = parseErrorBody(text);
      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < maxAttempts) {
        attempt += 1;
        options.onReconnect?.(attempt, cursor);
        await sleep(retryDelay(attempt - 1, baseDelay, maxDelay), signal);
        continue;
      }
      throw new ResumableApiError({
        status: response.status,
        method: 'GET',
        path: `/workspaces/${args.workspaceId}/runs/${args.runId}/stream`,
        requestId,
        body,
      });
    }
    clearTimeout(connectTimer);
    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/event-stream') || response.body === null) {
      signal.removeEventListener('abort', onAbort);
      controller.abort();
      throw new ResumableProtocolError('Resumable stream did not return text/event-stream.');
    }

    try {
      for await (const message of parseSse(
        response.body,
        controller,
        maxFrameBytes,
        idleTimeoutMs,
      )) {
        if (externalAborted || signal.aborted) throw new ResumableAbortError();
        if (message.event === 'snapshot') {
          let snapshot: RunSnapshot;
          try {
            snapshot = JSON.parse(message.data) as RunSnapshot;
          } catch {
            throw new ResumableProtocolError('Resumable stream sent a malformed snapshot.');
          }
          if (typeof snapshot?.run?.status !== 'string' || !isCursor(snapshot.lastEventId)) {
            throw new ResumableProtocolError('Resumable stream sent a malformed snapshot.');
          }
          lastRun = snapshot.run;
          options.onSnapshot?.(snapshot, requestId);
          if (stopOnTerminal && isTerminal(snapshot.run.status)) {
            controller.abort();
            return { lastEventId: cursor, run: lastRun, reason: 'terminal' };
          }
        } else if (message.event === 'execution') {
          let execution: ExecutionEventSummary;
          try {
            execution = JSON.parse(message.data) as ExecutionEventSummary;
          } catch {
            throw new ResumableProtocolError('Resumable stream sent a malformed execution event.');
          }
          const eventId = execution?.id;
          if (!isCursor(eventId) || (message.id !== undefined && message.id !== eventId)) {
            throw new ResumableProtocolError('Resumable stream sent an invalid event cursor.');
          }
          if (BigInt(eventId) <= BigInt(cursor)) continue;
          cursor = eventId;
          options.onEvent?.(execution, requestId);
        } else if (message.event === 'error') {
          let code = 'stream_error';
          try {
            const payload = JSON.parse(message.data) as { code?: unknown };
            if (typeof payload.code === 'string') code = payload.code;
          } catch {
            // Use the generic code.
          }
          if (code === 'authentication_revoked' || code === 'authorization_revoked') {
            throw new ResumableStreamAuthorizationError(code, requestId);
          }
          throw new ResumableStreamError(
            'Resumable stream became unavailable.',
            code,
            true,
            cursor,
          );
        }
      }
    } catch (error) {
      if (
        error instanceof ResumableStreamAuthorizationError ||
        error instanceof ResumableAbortError ||
        error instanceof ResumableProtocolError
      ) {
        throw error;
      }
      if (externalAborted || signal.aborted) throw new ResumableAbortError();
      if (error instanceof ResumableStreamError && !error.retryable) throw error;
    } finally {
      signal.removeEventListener('abort', onAbort);
      controller.abort();
    }

    if (externalAborted || signal.aborted) throw new ResumableAbortError();
    // A cleanly closed stream that did not reach a terminal snapshot is an
    // interrupted connection, not a successful completion.
    if (attempt >= maxAttempts) {
      throw new ResumableStreamError(
        'Resumable stream reconnect attempts were exhausted.',
        'stream_reconnect_exhausted',
        true,
        cursor,
      );
    }
    attempt += 1;
    options.onReconnect?.(attempt, cursor);
    await sleep(retryDelay(attempt - 1, baseDelay, maxDelay), signal);
  }
}
