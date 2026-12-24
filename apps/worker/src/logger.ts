import type { WorkerEvent } from '@resumable/execution';

export interface WorkerLoggerOptions {
  workerId: string;
  level: string;
}

const LEVEL_ORDER: Record<string, number> = {
  fatal: 0,
  error: 1,
  warn: 2,
  info: 3,
  debug: 4,
  trace: 5,
  silent: -1,
};

export function createWorkerLogger(options: WorkerLoggerOptions): (event: WorkerEvent) => void {
  const threshold = LEVEL_ORDER[options.level] ?? LEVEL_ORDER['info']!;
  return (event) => {
    const level = event.type === 'error' ? 'error' : event.type === 'idle' ? 'debug' : 'info';
    if ((LEVEL_ORDER[level] ?? 3) > threshold) return;
    console.log(
      JSON.stringify({
        level,
        workerId: event.workerId,
        event: event.type,
        ...(event.type === 'claimed' || event.type === 'completed'
          ? {
              runId: event.runId,
              taskId: event.taskId,
              attemptId: event.attemptId,
              ...(event.type === 'completed' ? { outcome: event.outcome } : {}),
            }
          : {}),
        ...(event.type === 'idle' ? { delayMs: event.delayMs } : {}),
        ...(event.type === 'recovery'
          ? {
              expired: event.expired,
              reconciled: event.reconciled,
              orphaned: event.orphaned,
              approvalsExpired: event.approvalsExpired,
            }
          : {}),
        ...(event.type === 'error'
          ? { errorName: event.errorName, ...(event.code ? { code: event.code } : {}) }
          : {}),
        ...(event.type === 'started' ? { concurrency: event.concurrency } : {}),
      }),
    );
  };
}
