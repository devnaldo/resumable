import { setMaxListeners } from 'node:events';
import { safeErrorMetadata } from '@resumable/database';
import { ExecutorRegistry } from '@resumable/engine';
import type { ExecutionStore } from './store.js';
import { NonCooperativeExecutorError, TaskRunner } from './runtime.js';
import type { OperationalMetrics } from './metrics.js';
import type { ClaimedTask } from './types.js';

export type WorkerEvent =
  | { type: 'started'; workerId: string; concurrency: number }
  | { type: 'claimed'; workerId: string; runId: string; taskId: string; attemptId: string }
  | {
      type: 'completed';
      workerId: string;
      runId: string;
      taskId: string;
      attemptId: string;
      outcome: 'succeeded' | 'failed' | 'rejected' | 'waiting_approval';
    }
  | { type: 'idle'; workerId: string; delayMs: number }
  | {
      type: 'recovery';
      workerId: string;
      expired: number;
      reconciled: number;
      orphaned: number;
      approvalsExpired: number;
    }
  | { type: 'error'; workerId: string; errorName: string; code?: string }
  | { type: 'stopped'; workerId: string };

export type WorkerLogger = (event: WorkerEvent) => void;

export interface WorkerRuntimeOptions {
  workerId: string;
  concurrency: number;
  leaseMs: number;
  pollIntervalMs: number;
  pollMaxIntervalMs: number;
  recoveryIntervalMs?: number;
  recoveryBatchSize?: number;
  defaultTimeoutMs?: number;
  registry?: ExecutorRegistry;
  logger?: WorkerLogger;
  metrics?: OperationalMetrics;
}

function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function pollDelay(baseMs: number, maxMs: number, attempt: number): number {
  const exponential = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 10));
  return Math.min(maxMs, Math.max(1, Math.round(exponential * (0.5 + Math.random()))));
}

export class WorkerRuntime {
  readonly #store: ExecutionStore;
  readonly #runner: TaskRunner;
  readonly #options: WorkerRuntimeOptions;
  #stopping = false;
  #stopRequested = false;
  #abort = new AbortController();
  #slots: Array<Promise<void>> = [];
  #recovery: Promise<void> | undefined;
  #run: Promise<void> | undefined;

  constructor(store: ExecutionStore, options: WorkerRuntimeOptions) {
    this.#store = store;
    this.#options = options;
    this.#runner = new TaskRunner(store, {
      ...(options.registry !== undefined ? { registry: options.registry } : {}),
      ...(options.defaultTimeoutMs !== undefined
        ? { defaultTimeoutMs: options.defaultTimeoutMs }
        : {}),
    });
  }

  run(): Promise<void> {
    this.#run ??= this.#runLoop();
    return this.#run;
  }

  async #runLoop(): Promise<void> {
    if (this.#stopRequested) return;
    // Each active slot and the recovery loop can subscribe to shutdown.
    setMaxListeners(this.#options.concurrency + 1, this.#abort.signal);
    this.#options.logger?.({
      type: 'started',
      workerId: this.#options.workerId,
      concurrency: this.#options.concurrency,
    });
    this.#options.metrics?.set('activeWorkers', 1);
    this.#options.metrics?.set('executionSlots', this.#options.concurrency);
    this.#options.metrics?.set('busyExecutionSlots', 0);
    this.#slots = Array.from({ length: this.#options.concurrency }, (_, index) =>
      this.#slot(`${this.#options.workerId}:${index}`),
    );
    this.#recovery = this.#recoveryLoop();
    try {
      await Promise.all([...this.#slots, this.#recovery]);
      this.#options.logger?.({ type: 'stopped', workerId: this.#options.workerId });
    } finally {
      this.#options.metrics?.set('activeWorkers', 0);
      this.#options.metrics?.set('executionSlots', 0);
      this.#requestStop();
    }
  }

  async stop(deadlineMs = 15_000): Promise<void> {
    this.#requestStop();
    const work = [...this.#slots, ...(this.#recovery ? [this.#recovery] : [])];
    if (work.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(work),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, deadlineMs);
        timer.unref();
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
  }

  #requestStop(): void {
    this.#stopRequested = true;
    this.#stopping = true;
    this.#abort.abort();
  }

  #reportError(error: unknown, workerId: string): void {
    this.#options.metrics?.count('workerErrors');
    const { errorName, errorCode } = safeErrorMetadata(error);
    this.#options.logger?.({
      type: 'error',
      workerId,
      errorName,
      ...(errorCode !== undefined ? { code: errorCode } : {}),
    });
  }

  async #recoveryLoop(): Promise<void> {
    const interval = this.#options.recoveryIntervalMs ?? 5_000;
    const batchSize = this.#options.recoveryBatchSize ?? 20;
    while (!this.#stopping) {
      try {
        const onRecoveryError = (error: unknown): void =>
          this.#reportError(error, this.#options.workerId);
        const expired = await this.#store.recoverExpiredAttempts(batchSize, onRecoveryError);
        const reconciled = this.#stopping
          ? 0
          : await this.#store.reconcileRuns(batchSize, onRecoveryError);
        const orphaned = this.#stopping
          ? 0
          : await this.#store.reconcileOrphanedNodeToolReservations(batchSize);
        const approvalsExpired = this.#stopping ? 0 : await this.#store.expireApprovals(batchSize);
        if (reconciled > 0) this.#options.metrics?.count('runsReconciled', reconciled);
        if (expired > 0 || reconciled > 0 || orphaned > 0 || approvalsExpired > 0) {
          this.#options.logger?.({
            type: 'recovery',
            workerId: this.#options.workerId,
            expired,
            reconciled,
            orphaned,
            approvalsExpired,
          });
        }
      } catch (error) {
        this.#reportError(error, this.#options.workerId);
      }
      await sleep(interval, this.#abort.signal);
    }
  }

  async #slot(workerId: string): Promise<void> {
    let idleAttempt = 0;
    while (!this.#stopping) {
      try {
        const claim = await this.#claim(workerId);
        if (claim) {
          idleAttempt = 0;
          this.#options.logger?.({
            type: 'claimed',
            workerId,
            runId: claim.runId,
            taskId: claim.taskId,
            attemptId: claim.attemptId,
          });
          if (this.#stopping || this.#abort.signal.aborted) {
            // Leave the claimed attempt for lease recovery; do not start an
            // external effect after shutdown began.
            break;
          }
          const record = await this.#execute(claim);
          this.#options.logger?.({
            type: 'completed',
            workerId,
            runId: claim.runId,
            taskId: claim.taskId,
            attemptId: claim.attemptId,
            outcome: !record.completion.accepted
              ? 'rejected'
              : record.outcome.kind === 'success'
                ? 'succeeded'
                : record.outcome.kind === 'waiting_approval'
                  ? 'waiting_approval'
                  : 'failed',
          });
          continue;
        }

        const delay = pollDelay(
          this.#options.pollIntervalMs,
          this.#options.pollMaxIntervalMs,
          idleAttempt,
        );
        idleAttempt += 1;
        this.#options.logger?.({ type: 'idle', workerId, delayMs: delay });
        await sleep(delay, this.#abort.signal);
      } catch (error) {
        this.#reportError(error, workerId);
        // Reusing this slot would allow abandoned executors to accumulate.
        // Stop the worker and leave the fenced attempt to lease recovery.
        if (error instanceof NonCooperativeExecutorError) throw error;
        idleAttempt += 1;
        await sleep(
          pollDelay(this.#options.pollIntervalMs, this.#options.pollMaxIntervalMs, idleAttempt),
          this.#abort.signal,
        );
      }
    }
  }

  async #claim(workerId: string): Promise<ClaimedTask | undefined> {
    const metrics = this.#options.metrics;
    if (metrics === undefined) return this.#store.claimTask(workerId, this.#options.leaseMs);
    const startedAt = performance.now();
    try {
      const claimed = await this.#store.claimTask(workerId, this.#options.leaseMs);
      metrics.count(claimed === undefined ? 'emptyTaskClaims' : 'taskClaims');
      return claimed;
    } catch (error) {
      metrics.count('taskClaimErrors');
      throw error;
    } finally {
      metrics.observe('taskClaim', performance.now() - startedAt);
    }
  }

  async #execute(claim: ClaimedTask) {
    const options = { signal: this.#abort.signal };
    const metrics = this.#options.metrics;
    if (metrics === undefined) return this.#runner.executeClaim(claim, options);
    const startedAt = performance.now();
    metrics.add('busyExecutionSlots', 1);
    try {
      return await this.#runner.executeClaim(claim, options);
    } finally {
      metrics.add('busyExecutionSlots', -1);
      metrics.observe('taskExecution', performance.now() - startedAt);
    }
  }
}
