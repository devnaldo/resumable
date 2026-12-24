import { sql } from 'kysely';
import type { DatabaseClient } from '@resumable/database';

const LATENCY_BOUNDS_MS = [1, 5, 10, 25, 50, 100, 250, 500, 1_000, 5_000, 30_000];

type Counter =
  | 'httpResponses'
  | 'httpClientErrors'
  | 'httpServerErrors'
  | 'queueSampleErrors'
  | 'streamOpened'
  | 'streamClosed'
  | 'streamErrors'
  | 'streamRejected'
  | 'streamRevoked'
  | 'streamBackpressure'
  | 'taskClaims'
  | 'emptyTaskClaims'
  | 'taskClaimErrors'
  | 'workerErrors'
  | 'retriesScheduled'
  | 'leasesExpired'
  | 'runsReconciled'
  | 'unknownTaskOutcomes'
  | 'modelCallsSucceeded'
  | 'modelCallsFailed'
  | 'modelCallsUnknown'
  | 'providerTokens'
  | 'estimatedTokens'
  | 'budgetSaturations';

type Duration = 'httpRequest' | 'taskClaim' | 'taskExecution' | 'modelCall';
type Gauge = 'activeWorkers' | 'executionSlots' | 'busyExecutionSlots' | 'activeStreams';

const MODEL_FAILURES = new Set([
  'authentication',
  'invalid_request',
  'not_found',
  'rate_limit',
  'server',
  'timeout',
  'aborted',
  'network',
  'malformed_response',
  'response_too_large',
  'request_too_large',
  'provider_not_configured',
  'unknown',
]);

interface Histogram {
  count: number;
  sumMs: number;
  counts: number[];
}

export interface QueueMetrics {
  claimableTasks: number;
  oldestClaimableTaskAgeMs: number | null;
  pendingApprovals: number;
  unknownTasks: number;
}

/** Process-local counters and fixed millisecond histograms. No caller-supplied labels. */
export class OperationalMetrics {
  readonly #counters: Partial<Record<Counter, number>> = {};
  readonly #gauges: Partial<Record<Gauge, number>> = {};
  readonly #latencies: Partial<Record<Duration, Histogram>> = {};
  readonly #modelFailures: Record<string, number> = {};
  #estimatedCostMicros = 0n;

  count(name: Counter, amount = 1): void {
    this.#counters[name] = (this.#counters[name] ?? 0) + amount;
  }

  set(name: Gauge, value: number): void {
    this.#gauges[name] = value;
  }

  add(name: Gauge, amount: number): void {
    this.set(name, (this.#gauges[name] ?? 0) + amount);
  }

  observe(name: Duration, ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    const histogram = (this.#latencies[name] ??= {
      count: 0,
      sumMs: 0,
      counts: Array<number>(LATENCY_BOUNDS_MS.length + 1).fill(0),
    });
    const bucket = LATENCY_BOUNDS_MS.findIndex((upperBound) => ms <= upperBound);
    const index = bucket === -1 ? LATENCY_BOUNDS_MS.length : bucket;
    histogram.count += 1;
    histogram.sumMs += ms;
    histogram.counts[index] = (histogram.counts[index] ?? 0) + 1;
  }

  /** Consume committed durable outcomes. Only selected numeric fields leave this method. */
  recordExecutionEvent(type: string, payload: unknown): void {
    if (type === 'task_retry_scheduled') this.count('retriesScheduled');
    if (type === 'attempt_expired') this.count('leasesExpired');
    if (type === 'task_unknown_outcome') this.count('unknownTaskOutcomes');
    if (typeof payload !== 'object' || payload === null) return;
    const fields = payload as Record<string, unknown>;
    if (type === 'model_call_finished') {
      if (fields['status'] === 'succeeded') this.count('modelCallsSucceeded');
      if (fields['status'] === 'failed') this.count('modelCallsFailed');
      if (fields['status'] === 'unknown') this.count('modelCallsUnknown');
      if (fields['status'] === 'failed' || fields['status'] === 'unknown') {
        const kind = fields['errorKind'];
        const classification =
          typeof kind === 'string' && MODEL_FAILURES.has(kind) ? kind : 'other';
        this.#modelFailures[classification] = (this.#modelFailures[classification] ?? 0) + 1;
      }
      if (typeof fields['latencyMs'] === 'number') this.observe('modelCall', fields['latencyMs']);
    }
    if (type === 'budget_reconciled' && fields['kind'] === 'model') {
      if (typeof fields['actualTokens'] === 'number') {
        if (fields['usageSource'] === 'provider')
          this.count('providerTokens', fields['actualTokens']);
        if (fields['usageSource'] === 'estimate')
          this.count('estimatedTokens', fields['actualTokens']);
      }
      if (
        typeof fields['actualCostMicros'] === 'string' &&
        /^\d{1,19}$/.test(fields['actualCostMicros'])
      ) {
        this.#estimatedCostMicros += BigInt(fields['actualCostMicros']);
      }
      if (fields['accountingSaturated'] === true) this.count('budgetSaturations');
    }
  }

  snapshot(database: DatabaseClient, poolMax: number, queue: QueueMetrics | null = null) {
    const { totalCount, idleCount, waitingCount } = database.pool;
    return {
      counters: this.#counters,
      gauges: this.#gauges,
      latencyBoundsMs: LATENCY_BOUNDS_MS,
      latency: this.#latencies,
      modelFailures: this.#modelFailures,
      estimatedCostMicros: this.#estimatedCostMicros.toString(),
      postgresPool: {
        max: poolMax,
        total: totalCount,
        active: totalCount - idleCount,
        idle: idleCount,
        waiting: waitingCount,
      },
      queue,
    };
  }
}

export async function readQueueMetrics(database: DatabaseClient): Promise<QueueMetrics> {
  return database.db.transaction().execute(async (trx) => {
    // Metrics run out of band and must leave room for serving API requests.
    await sql`SET LOCAL statement_timeout = '500ms'`.execute(trx);
    const sample = await sql<QueueMetrics>`
      SELECT
        COUNT(*)::double precision AS "claimableTasks",
        EXTRACT(EPOCH FROM statement_timestamp() - MIN(next_attempt_at))::double precision * 1000 AS "oldestClaimableTaskAgeMs",
        (SELECT COUNT(*)::double precision FROM human_approvals WHERE status = 'pending') AS "pendingApprovals",
        (SELECT COUNT(*)::double precision FROM tasks WHERE status = 'unknown_outcome') AS "unknownTasks"
      FROM tasks
      WHERE status IN ('ready', 'retry_wait') AND next_attempt_at <= statement_timestamp()
    `.execute(trx);
    const [result] = sample.rows;
    if (result === undefined) throw new Error('Queue metrics query returned no row.');
    return result;
  });
}
