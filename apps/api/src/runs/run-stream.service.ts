import {
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  UnauthorizedException,
  type OnModuleDestroy,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import type { DatabaseClient } from '@resumable/database';
import { ExecutionStore, type ExecutionEventSummary } from '@resumable/execution';
import type { AuthPrincipal } from '../auth/auth.types.js';
import { authorizeWorkspaceScope } from '../auth/workspace-authorization.js';
import { DATABASE_CLIENT } from '../database/database.constants.js';

const MAX_CONNECTIONS = 100;
const MAX_WORKSPACE_CONNECTIONS = 20;
const POLL_INTERVAL_MS = 500;
const HEARTBEAT_INTERVAL_MS = 15_000;
const AUTH_RECHECK_INTERVAL_MS = 5_000;
const MAX_EVENT_BATCH = 200;
const MAX_WRITABLE_BYTES = 1_000_000;

interface OpenStream {
  workspaceId: string;
  close: () => void;
}

type StreamEnd = 'peer' | 'error' | 'shutdown' | 'backpressure' | 'revoked' | 'admission_failed';

@Injectable()
export class RunStreamService implements OnModuleDestroy {
  readonly #store: ExecutionStore;
  readonly #database: DatabaseClient;
  readonly #connections = new Map<string, OpenStream>();
  #sequence = 0;
  #stopping = false;

  constructor(@Inject(DATABASE_CLIENT) database: DatabaseClient) {
    this.#database = database;
    this.#store = new ExecutionStore(database);
  }

  onModuleDestroy(): void {
    this.#stopping = true;
    for (const stream of this.#connections.values()) stream.close();
  }

  async stream(args: {
    workspaceId: string;
    runId: string;
    after: string;
    principal: AuthPrincipal;
    reply: FastifyReply;
  }): Promise<void> {
    const metrics = args.reply.server.operationalMetrics;
    if (this.#stopping) {
      metrics?.count('streamRejected');
      throw new HttpException('Execution streams are shutting down.', 503);
    }
    const workspaceConnections = [...this.#connections.values()].filter(
      (connection) => connection.workspaceId === args.workspaceId,
    ).length;
    if (
      this.#connections.size >= MAX_CONNECTIONS ||
      workspaceConnections >= MAX_WORKSPACE_CONNECTIONS
    ) {
      metrics?.count('streamRejected');
      throw new HttpException('Too many active execution streams.', 429);
    }
    const response = args.reply.raw;
    let cursor = args.after;

    const key = String(++this.#sequence);
    let closed = false;
    let started = false;
    let polling = false;
    const timers: ReturnType<typeof setInterval>[] = [];
    const release = (reason: StreamEnd): void => {
      if (closed) return;
      closed = true;
      for (const timer of timers) clearInterval(timer);
      this.#connections.delete(key);
      response.off('close', onClose);
      response.off('error', onError);
      metrics?.add('activeStreams', -1);
      if (started) metrics?.count('streamClosed');
      if (reason === 'error') metrics?.count('streamErrors');
      if (reason === 'revoked') metrics?.count('streamRevoked');
      if (reason === 'backpressure') metrics?.count('streamBackpressure');
    };
    const close = (reason: StreamEnd): void => {
      release(reason);
      if (response.writableEnded || response.destroyed) return;
      if (!started || response.writableNeedDrain) response.destroy();
      else response.end();
    };
    const onClose = (): void => close('peer');
    const onError = (): void => close('error');
    this.#connections.set(key, { workspaceId: args.workspaceId, close: () => close('shutdown') });
    metrics?.add('activeStreams', 1);
    response.on('close', onClose);
    response.on('error', onError);

    const snapshot = async () =>
      this.#snapshot(
        args.workspaceId,
        args.runId,
        args.principal.type === 'session' || args.principal.scopes.includes('approvals:read'),
      );
    let initial: Awaited<ReturnType<typeof snapshot>>;
    try {
      initial = await snapshot();
    } catch (error) {
      release('admission_failed');
      throw error;
    }
    if (closed || response.destroyed || response.writableEnded) {
      release('peer');
      return;
    }
    args.reply.hijack();
    started = true;
    metrics?.count('streamOpened');
    for (const [name, value] of Object.entries(args.reply.getHeaders())) {
      if (value !== undefined) response.setHeader(name, value);
    }
    response.setHeader('content-type', 'text/event-stream; charset=utf-8');
    response.setHeader('cache-control', 'no-store, no-transform');
    response.setHeader('x-accel-buffering', 'no');
    response.writeHead(200);
    response.write(`retry: 3000\n\n${this.#writeEventString('snapshot', initial)}`);

    const write = (chunk: string): boolean => {
      if (closed) return false;
      if (response.writableLength > MAX_WRITABLE_BYTES) {
        close('backpressure');
        return false;
      }
      const accepted = response.write(chunk);
      if (!accepted && response.writableLength > MAX_WRITABLE_BYTES) close('backpressure');
      return !closed;
    };

    const poll = async (): Promise<void> => {
      if (polling || closed || response.writableNeedDrain) return;
      polling = true;
      try {
        const events = await this.#store.listEvents(
          args.workspaceId,
          args.runId,
          cursor,
          MAX_EVENT_BATCH,
        );
        for (const event of events) {
          if (!write(this.#eventChunk(event))) return;
          cursor = event.id;
        }
        if (events.length > 0) {
          const updated = await snapshot();
          if (!write(this.#writeEventString('snapshot', updated))) return;
        }
      } catch {
        write('event: error\ndata: {"code":"stream_unavailable"}\n\n');
        close('error');
      } finally {
        polling = false;
      }
    };

    const pollTimer = setInterval(() => {
      void poll();
    }, POLL_INTERVAL_MS);
    let revalidating = false;
    const authTimer = setInterval(() => {
      if (closed || revalidating) return;
      revalidating = true;
      void this.#database.db
        .transaction()
        .execute((trx) =>
          authorizeWorkspaceScope(trx, args.workspaceId, args.principal, 'runs:read'),
        )
        .catch((error: unknown) => {
          const code =
            error instanceof UnauthorizedException
              ? 'authentication_revoked'
              : error instanceof ForbiddenException
                ? 'authorization_revoked'
                : 'stream_unavailable';
          write(`event: error\ndata: {"code":"${code}"}\n\n`);
          close(code === 'stream_unavailable' ? 'error' : 'revoked');
        })
        .finally(() => {
          revalidating = false;
        });
    }, AUTH_RECHECK_INTERVAL_MS);
    const heartbeatTimer = setInterval(() => {
      if (closed) return;
      write(': heartbeat\n\n');
    }, HEARTBEAT_INTERVAL_MS);
    timers.push(pollTimer, authTimer, heartbeatTimer);
    void poll();
  }

  async #snapshot(
    workspaceId: string,
    runId: string,
    includeApprovals: boolean,
  ): Promise<{
    run: unknown;
    tasks: unknown[];
    budget: unknown;
    approvals: unknown[];
    lastEventId: string;
    generatedAt: string;
  }> {
    const [run, tasks, budget, approvals, maxEvent] = await Promise.all([
      this.#store.getRun(workspaceId, runId),
      this.#store.listTasks(workspaceId, runId),
      this.#store.getRunBudget(workspaceId, runId),
      includeApprovals
        ? this.#database.db
            .selectFrom('human_approvals')
            .select([
              'id',
              'status',
              'instructions',
              'reason',
              'expires_at',
              'decided_by',
              'decision_reason',
              'decided_at',
              'created_at',
            ])
            .where('workspace_id', '=', workspaceId)
            .where('run_id', '=', runId)
            .orderBy('created_at', 'desc')
            .limit(20)
            .execute()
        : [],
      this.#database.db
        .selectFrom('execution_events')
        .select((eb) => eb.fn.max('id').as('max_id'))
        .where('workspace_id', '=', workspaceId)
        .where('run_id', '=', runId)
        .executeTakeFirst(),
    ]);
    return {
      run,
      tasks,
      budget,
      approvals: approvals.map((approval) => ({
        id: approval.id,
        status: approval.status,
        instructions: approval.instructions,
        reason: approval.reason,
        expiresAt: approval.expires_at,
        decidedBy: approval.decided_by,
        decisionReason: approval.decision_reason,
        decidedAt: approval.decided_at,
        createdAt: approval.created_at,
      })),
      lastEventId:
        maxEvent?.max_id === null || maxEvent?.max_id === undefined ? '0' : String(maxEvent.max_id),
      generatedAt: new Date().toISOString(),
    };
  }

  #writeEventString(event: string, data: unknown, id?: string): string {
    const idLine = id === undefined ? '' : `id: ${id}\n`;
    return `${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  }

  #eventChunk(event: ExecutionEventSummary): string {
    return this.#writeEventString('execution', event, event.id);
  }
}
