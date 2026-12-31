import {
  ExecutorRegistry,
  resolveNodeInputs,
  validateTaskOutputs,
  type NodeExecutionResult,
} from '@resumable/engine';
import type { ExecutionStore } from './store.js';
import { StoreAgentJournal, StoreModelCallJournal } from './journal.js';
import type {
  ClaimedTask,
  CompleteTaskResult,
  TaskExecutionOutcome,
  TaskFailure,
} from './types.js';

export interface TaskExecutionOptions {
  signal?: AbortSignal;
}

export interface TaskExecutionRecord {
  claim: ClaimedTask;
  outcome: TaskExecutionOutcome | { kind: 'input_failure'; failure: TaskFailure };
  completion: CompleteTaskResult;
}

export interface TaskRunnerOptions {
  registry?: ExecutorRegistry;
  defaultTimeoutMs?: number;
}

const EXECUTOR_ABORT_GRACE_MS = 250;

export class NonCooperativeExecutorError extends Error {
  constructor() {
    super('Executor did not settle after cancellation.');
    this.name = 'TimeoutError';
  }
}

async function executeWithAbortGrace<T>(
  signal: AbortSignal,
  execute: () => Promise<T>,
): Promise<T> {
  let grace: NodeJS.Timeout | undefined;
  let abortHandled = false;
  let onAbort: (() => void) | undefined;
  const abortDeadline = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      if (abortHandled) return;
      abortHandled = true;
      grace = setTimeout(() => reject(new NonCooperativeExecutorError()), EXECUTOR_ABORT_GRACE_MS);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    // The signal may have aborted between the caller's guard and listener
    // registration. Do not start a non-cooperative operation in that window.
    if (signal.aborted) onAbort();
  });
  try {
    // A late rejection is consumed by the race and cannot change the result.
    return await Promise.race([abortDeadline, execute()]);
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
    clearTimeout(grace);
  }
}

export class TaskRunner {
  readonly #registry: ExecutorRegistry;
  readonly #defaultTimeoutMs: number;

  constructor(
    private readonly store: ExecutionStore,
    options: TaskRunnerOptions = {},
  ) {
    this.#registry = options.registry ?? new ExecutorRegistry();
    this.#defaultTimeoutMs = options.defaultTimeoutMs ?? 300_000;
  }

  async executeClaim(
    claim: ClaimedTask,
    options: TaskExecutionOptions = {},
  ): Promise<TaskExecutionRecord> {
    const resolved = resolveNodeInputs(claim.node, claim.runInput, claim.upstreamOutputs);
    if (!resolved.valid) {
      const failure: TaskFailure = {
        retryable: false,
        code: 'INPUT_RESOLUTION_FAILED',
        message: 'Task input could not be resolved.',
      };
      return {
        claim,
        outcome: { kind: 'input_failure', failure },
        completion: await this.store.completeFailure(claim, failure),
      };
    }

    const executor = this.#registry.get(claim.node.type);
    if (!executor) {
      const failure: TaskFailure = {
        retryable: false,
        code: 'EXECUTOR_NOT_FOUND',
        message: 'No executor is registered for this task type.',
      };
      return {
        claim,
        outcome: { kind: 'input_failure', failure },
        completion: await this.store.completeFailure(claim, failure),
      };
    }

    if (options.signal?.aborted) {
      return {
        claim,
        outcome: {
          kind: 'failure',
          retryable: true,
          code: 'WORKER_SHUTDOWN',
          message: 'Worker shut down before effect admission.',
        },
        completion: { accepted: false, reason: 'worker_shutdown' },
      };
    }

    const effectSafety = executor.effectSafetyFor?.(claim.node) ?? executor.effectSafety;
    let leaseRequestStartedAt = performance.now();
    if (
      !(await this.store.recordEffectSafety(claim, effectSafety, executor.requiresModelJournal))
    ) {
      return {
        claim,
        outcome: {
          kind: 'failure',
          retryable: false,
          code: 'LEASE_LOST',
          message: 'Task attempt is no longer eligible to execute.',
        },
        completion: { accepted: false, reason: 'lease_lost' },
      };
    }

    const ambiguousEffect = effectSafety === 'non_idempotent' || effectSafety === 'unknown';
    if (claim.node.type === 'human_approval') {
      try {
        const approval = await this.store.requestApprovalAndWait(claim, {
          ...(claim.node.config.instructions !== undefined
            ? { instructions: claim.node.config.instructions }
            : {}),
          ...(claim.node.config.reason !== undefined ? { reason: claim.node.config.reason } : {}),
          ...(claim.node.config.expiresInSeconds !== undefined
            ? { expiresInSeconds: claim.node.config.expiresInSeconds }
            : {}),
          context: resolved.inputs,
        });
        if (approval.status === 'pending') {
          return {
            claim,
            outcome: { kind: 'waiting_approval', approvalId: approval.approvalId },
            completion: { accepted: true, reason: 'waiting_approval' },
          };
        }
        if (approval.status === 'cancelled' && approval.approvalId === '') {
          const failure: TaskFailure = {
            code: 'APPROVAL_CANCELLED',
            retryable: false,
            message: 'Run cancellation was requested before approval.',
            ambiguous: false,
          };
          return {
            claim,
            outcome: {
              kind: 'failure',
              retryable: false,
              code: failure.code,
              message: failure.message,
              ambiguous: false,
            },
            completion: await this.store.completeFailure(claim, failure),
          };
        }
        if (approval.status === 'approved') {
          return {
            claim,
            outcome: {
              kind: 'success',
              outputs: {
                approvalId: approval.approvalId,
                decision: 'approved',
                decidedBy: approval.decidedBy,
                decidedAt: approval.decidedAt,
                reason: approval.decisionReason,
              },
            },
            completion: { accepted: true, reason: 'approval_already_decided' },
          };
        }
        const code =
          approval.status === 'expired'
            ? 'APPROVAL_EXPIRED'
            : approval.status === 'cancelled'
              ? 'APPROVAL_CANCELLED'
              : 'APPROVAL_REJECTED';
        return {
          claim,
          outcome: {
            kind: 'failure',
            retryable: false,
            code,
            message:
              approval.decisionReason ??
              (code === 'APPROVAL_EXPIRED'
                ? 'The approval request expired.'
                : code === 'APPROVAL_CANCELLED'
                  ? 'The approval request was cancelled.'
                  : 'The approval request was rejected.'),
            ambiguous: false,
          },
          completion: { accepted: true, reason: 'approval_terminal' },
        };
      } catch (error) {
        if (error instanceof Error && error.name === 'StaleAttemptError') {
          return {
            claim,
            outcome: {
              kind: 'failure',
              retryable: true,
              code: 'LEASE_LOST',
              message: 'Task attempt is no longer eligible to request approval.',
            },
            completion: { accepted: false, reason: 'lease_lost' },
          };
        }
        return {
          claim,
          outcome: {
            kind: 'failure',
            retryable: true,
            code: 'APPROVAL_REQUEST_FAILED',
            message: 'The approval request could not be persisted and will be retried.',
          },
          completion: { accepted: false, reason: 'approval_request_failed' },
        };
      }
    }
    const nodeToolReservationKey =
      claim.node.type === 'tool'
        ? `${claim.runId}:${claim.taskId}:${claim.attemptNumber}:node-tool`
        : undefined;
    if (nodeToolReservationKey !== undefined) {
      const reservation = await this.store.reserveNodeToolCall(claim, nodeToolReservationKey);
      if (!reservation.started) {
        if (reservation.reason === 'stale_attempt') {
          return {
            claim,
            outcome: {
              kind: 'failure',
              retryable: true,
              code: 'LEASE_LOST',
              message: 'Task attempt is no longer eligible to execute.',
            },
            completion: { accepted: false, reason: 'lease_lost' },
          };
        }
        const budgetExhausted = reservation.reason === 'budget_call_limit';
        const failure: TaskFailure = {
          retryable: false,
          code: budgetExhausted ? 'BUDGET_TOOL_CALL_LIMIT' : 'TOOL_BUDGET_RESERVATION_FAILED',
          message:
            reservation.detail ??
            (budgetExhausted
              ? 'The run tool-call budget is exhausted.'
              : 'The tool-call budget reservation could not be established.'),
          ambiguous: false,
        };
        return {
          claim,
          outcome: {
            kind: 'failure',
            retryable: false,
            code: failure.code,
            message: failure.message,
            ambiguous: false,
          },
          completion: await this.store.completeFailure(claim, failure),
        };
      }
    }
    const timeoutMs = claim.node.timeoutSeconds
      ? claim.node.timeoutSeconds * 1000
      : this.#defaultTimeoutMs;
    // Admission samples the new lease after the request starts. If admission
    // or the tool reservation took much of that proven window, recheck and
    // renew ownership before starting the executor.
    let leaseActive = true;
    if (performance.now() - leaseRequestStartedAt >= claim.leaseMs / 2) {
      leaseRequestStartedAt = performance.now();
      leaseActive = await this.store.renewLease(claim, claim.leaseMs);
    }
    const controller = new AbortController();
    const externalSignal = options.signal;
    let shutdownRequested = false;
    let leaseLost = false;
    if (externalSignal?.aborted) {
      shutdownRequested = true;
      controller.abort(externalSignal.reason ?? new Error('Worker is shutting down'));
    }
    const onExternalAbort = (): void => {
      shutdownRequested = true;
      controller.abort(externalSignal?.reason ?? new Error('Worker is shutting down'));
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    if (shutdownRequested || controller.signal.aborted) {
      externalSignal?.removeEventListener('abort', onExternalAbort);
      return {
        claim,
        outcome: {
          kind: 'failure',
          retryable: true,
          code: 'WORKER_SHUTDOWN',
          message: 'Worker shut down before execution began.',
        },
        completion: { accepted: false, reason: 'worker_shutdown' },
      };
    }
    // Measure from before each successful renewal round trip. The database
    // samples its lease clock after that instant, so this is conservative even
    // if a connection hangs or the worker and PostgreSQL clocks disagree.
    let leaseDeadline: NodeJS.Timeout | undefined;
    const watchLease = (requestStartedAt: number): void => {
      clearTimeout(leaseDeadline);
      const remainingMs = claim.leaseMs - (performance.now() - requestStartedAt);
      const markLost = (): void => {
        leaseLost = true;
        controller.abort(new Error('Task lease was lost'));
      };
      if (remainingMs <= 0) markLost();
      else leaseDeadline = setTimeout(markLost, remainingMs);
    };
    if (leaseActive) watchLease(leaseRequestStartedAt);
    if (!leaseActive || controller.signal.aborted) {
      externalSignal?.removeEventListener('abort', onExternalAbort);
      return {
        claim,
        outcome: {
          kind: 'failure',
          retryable: true,
          code: 'LEASE_LOST',
          message: 'Task lease was lost before execution began.',
        },
        completion: { accepted: false, reason: 'lease_lost' },
      };
    }

    let renewalInProgress = false;
    let executionFinished = false;
    const heartbeat = setInterval(
      () => {
        if (controller.signal.aborted || renewalInProgress) return;
        renewalInProgress = true;
        const startedAt = performance.now();
        void this.store
          .renewLease(claim, claim.leaseMs)
          .then((active) => {
            if (controller.signal.aborted || executionFinished) return;
            if (!active) {
              leaseLost = true;
              controller.abort(new Error('Task lease was lost'));
            } else {
              watchLease(startedAt);
            }
          })
          // A transient failure leaves the last proven deadline unchanged.
          .catch(() => undefined)
          .finally(() => {
            renewalInProgress = false;
          });
      },
      Math.max(1, Math.floor(claim.leaseMs / 3)),
    );
    const executionDeadline = performance.now() + timeoutMs;
    const timer = setTimeout(() => {
      controller.abort(new Error('Task execution timed out'));
      clearInterval(heartbeat);
    }, timeoutMs);

    let outcome: NodeExecutionResult;
    try {
      outcome = await executeWithAbortGrace(controller.signal, () =>
        executor.execute(claim.node, resolved.inputs, {
          attemptNumber: claim.attemptNumber,
          signal: controller.signal,
          idempotencyKey: `${claim.runId}:${claim.taskId}`,
          attemptIdempotencyKey: `${claim.runId}:${claim.taskId}:${claim.attemptNumber}`,
          fenceToken: claim.fenceToken,
          effectSafety,
          workspaceId: claim.workspaceId,
          runId: claim.runId,
          taskId: claim.taskId,
          attemptId: claim.attemptId,
          journal: new StoreModelCallJournal(this.store, claim),
          agentJournal: new StoreAgentJournal(this.store, claim),
        }),
      );
    } catch (error) {
      if (error instanceof NonCooperativeExecutorError) throw error;
      outcome = ambiguousEffect
        ? {
            kind: 'unknown_outcome',
            code: controller.signal.aborted
              ? 'EXECUTION_TIMEOUT_UNKNOWN_OUTCOME'
              : 'EXECUTOR_ERROR_UNKNOWN_OUTCOME',
            message:
              'A non-idempotent or unknown external effect ended ambiguously and requires reconciliation.',
          }
        : {
            kind: 'failure',
            retryable: true,
            code: controller.signal.aborted ? 'EXECUTION_TIMEOUT' : 'EXECUTOR_ERROR',
            message: controller.signal.aborted
              ? 'Task execution timed out.'
              : 'Executor threw while running the task.',
          };
    } finally {
      executionFinished = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      clearTimeout(leaseDeadline);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }

    // Shutdown/lease loss must leave the attempt recoverable. Do not commit a
    // task failure merely because the worker is stopping.
    if (shutdownRequested || leaseLost) {
      return {
        claim,
        outcome: {
          kind: 'failure',
          retryable: true,
          code: shutdownRequested ? 'WORKER_SHUTDOWN' : 'LEASE_LOST',
          message: shutdownRequested
            ? 'Worker shut down during execution.'
            : 'Task lease was lost during execution.',
        },
        completion: {
          accepted: false,
          reason: shutdownRequested ? 'worker_shutdown' : 'lease_lost',
        },
      };
    }

    // A non-cooperative executor may return after the deadline. Do not commit
    // success after the execution contract has timed out.
    if (controller.signal.aborted || performance.now() >= executionDeadline) {
      outcome = ambiguousEffect
        ? {
            kind: 'unknown_outcome',
            code: 'EXECUTION_TIMEOUT_UNKNOWN_OUTCOME',
            message:
              'A non-idempotent or unknown external effect ended ambiguously and requires reconciliation.',
          }
        : {
            kind: 'failure',
            retryable: true,
            code: 'EXECUTION_TIMEOUT',
            message: 'Task execution timed out.',
          };
    }

    if (nodeToolReservationKey !== undefined) {
      const status =
        outcome.kind === 'success'
          ? 'succeeded'
          : outcome.kind === 'unknown_outcome'
            ? 'unknown'
            : 'failed';
      // A failed reconciliation is repaired by orphaned-reservation recovery
      // once the attempt reaches a terminal state.
      await this.store
        .finishNodeToolCall(claim, nodeToolReservationKey, status)
        .catch(() => undefined);
    }

    if (outcome.kind === 'success') {
      const validation = validateTaskOutputs(claim.node, outcome.outputs);
      if (!validation.valid) {
        const failure: TaskFailure = {
          retryable: false,
          code: 'INVALID_OUTPUT',
          message: 'Task outputs are invalid.',
          ambiguous: ambiguousEffect,
        };
        return {
          claim,
          outcome,
          completion: await this.store.completeFailure(claim, failure),
        };
      }
      return {
        claim,
        outcome,
        completion: await this.store.completeSuccess(claim, validation.outputs),
      };
    }

    if (outcome.kind === 'unknown_outcome') {
      return {
        claim,
        outcome,
        completion: await this.store.completeUnknownOutcome(claim, {
          retryable: false,
          code: outcome.code,
          message: outcome.message,
        }),
      };
    }

    return {
      claim,
      outcome,
      completion: await this.store.completeFailure(claim, {
        retryable: outcome.retryable,
        code: outcome.code,
        message: outcome.message,
        ...(outcome.ambiguous !== undefined ? { ambiguous: outcome.ambiguous } : {}),
      }),
    };
  }

  async claimAndExecute(
    workerId: string,
    leaseMs: number,
    runId?: string,
    signal?: AbortSignal,
  ): Promise<TaskExecutionRecord | undefined> {
    const claim = await this.store.claimTask(workerId, leaseMs, runId);
    if (!claim) return undefined;
    return this.executeClaim(claim, signal ? { signal } : {});
  }
}
