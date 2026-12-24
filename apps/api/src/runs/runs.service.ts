import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ExecutionConflictError,
  ExecutionNotFoundError,
  ExecutionStore,
  IdempotencyConflictError,
  InvalidRunInputError,
  ProviderConnectionUnavailableError,
  createRecordedReplay,
  getRecordedReplay,
  getRunHistory,
  listRecordedReplays,
  type AttemptSummary,
  type BudgetReservationSummary,
  type CreateRunResult,
  type ExecutionEventSummary,
  type RecordedReplay,
  type ReplaySummary,
  type OperatorResolutionSummary,
  type RunBudgetSummary,
  type RunHistory,
  type RunSummary,
  type TaskDetail,
  type TaskSummary,
} from '@resumable/execution';
import { DATABASE_CLIENT } from '../database/database.constants.js';
import type { DatabaseClient } from '@resumable/database';
import type { AuthPrincipal } from '../auth/auth.types.js';
import { authorizeWorkspaceScope } from '../auth/workspace-authorization.js';
import { canonicalJson } from '../workflows/canonical-json.js';
import { sha256Hex } from '../auth/token.js';
import { MAX_RUN_INPUT_BYTES, runtimeJsonObjectSize } from '@resumable/engine';
import {
  budgetPaginationSchema,
  eventPaginationSchema,
  historyQuerySchema,
  paginationSchema,
  runResolutionSchema,
  replayPaginationSchema,
} from './run.schemas.js';
import type { z } from 'zod';
import type { StartRunInput } from './runs.types.js';

function mapExecutionError(error: unknown): never {
  if (error instanceof ExecutionNotFoundError) throw new NotFoundException(error.message);
  if (error instanceof InvalidRunInputError) {
    const paths = [...new Set(error.issues.map((issue) => issue.path || 'input'))].slice(0, 20);
    throw new BadRequestException(`Invalid run input: ${paths.join(', ')}`);
  }
  if (error instanceof IdempotencyConflictError) throw new ConflictException(error.message);
  if (error instanceof ProviderConnectionUnavailableError) {
    throw new ConflictException({ code: error.code, message: error.message });
  }
  if (error instanceof ExecutionConflictError) throw new ConflictException(error.message);
  throw error;
}

@Injectable()
export class RunsService {
  readonly #store: ExecutionStore;
  readonly #database: DatabaseClient;

  constructor(@Inject(DATABASE_CLIENT) database: DatabaseClient) {
    this.#database = database;
    this.#store = new ExecutionStore(database);
  }

  async startRun(
    workspaceId: string,
    workflowId: string,
    principal: AuthPrincipal,
    input: StartRunInput,
  ): Promise<CreateRunResult> {
    const runInput = input.input === undefined ? {} : input.input;
    const size = runtimeJsonObjectSize(runInput);
    if (size === undefined || size > MAX_RUN_INPUT_BYTES) {
      throw new BadRequestException('Invalid run input.');
    }
    const idempotency =
      input.idempotencyKey === undefined
        ? {}
        : {
            idempotencyKey: input.idempotencyKey,
            requestHash: sha256Hex(
              canonicalJson({
                workflowId,
                version: input.version ?? null,
                input: runInput,
                budget: input.budget ?? null,
              }),
            ),
          };

    try {
      return await this.#store.createRun({
        workspaceId,
        workflowId,
        ...(input.version !== undefined ? { workflowVersion: input.version } : {}),
        createdBy: principal.user.id,
        input: runInput,
        ...(input.budget !== undefined ? { budget: input.budget } : {}),
        ...idempotency,
        authorize: (trx) => authorizeWorkspaceScope(trx, workspaceId, principal, 'runs:write'),
      });
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async listRuns(
    workspaceId: string,
    query: z.infer<typeof paginationSchema>,
  ): Promise<Omit<RunSummary, 'input' | 'output' | 'error'>[]> {
    try {
      return await this.#store.listRuns(workspaceId, query.limit, query.offset);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async getRun(workspaceId: string, runId: string): Promise<RunSummary> {
    try {
      return await this.#store.getRun(workspaceId, runId);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async listTasks(workspaceId: string, runId: string): Promise<TaskSummary[]> {
    try {
      return await this.#store.listTasks(workspaceId, runId);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async getTask(workspaceId: string, runId: string, taskId: string): Promise<TaskDetail> {
    try {
      return await this.#store.getTask(workspaceId, runId, taskId);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async listEvents(
    workspaceId: string,
    runId: string,
    query: z.infer<typeof eventPaginationSchema>,
  ): Promise<ExecutionEventSummary[]> {
    try {
      return await this.#store.listEvents(workspaceId, runId, query.after, query.limit);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async resolveRun(
    workspaceId: string,
    runId: string,
    principal: AuthPrincipal,
    input: z.infer<typeof runResolutionSchema>,
  ): Promise<OperatorResolutionSummary> {
    if (input.outputs !== undefined) {
      const size = runtimeJsonObjectSize(input.outputs);
      if (size === undefined || size > 65_536) {
        throw new BadRequestException('Invalid operator-attested outputs.');
      }
    }
    try {
      return await this.#store.resolveRun(
        workspaceId,
        runId,
        principal.user.id,
        {
          action: input.action,
          ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
          ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
          ...(input.outputs !== undefined
            ? { outputs: input.outputs as Record<string, import('@resumable/engine').JsonValue> }
            : {}),
          reason: input.reason,
          ...(input.evidence !== undefined ? { evidence: input.evidence } : {}),
          idempotencyKey: input.idempotencyKey,
        },
        (trx) => authorizeWorkspaceScope(trx, workspaceId, principal, 'runs:resolve', 'owner'),
      );
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async listResolutions(workspaceId: string, runId: string): Promise<OperatorResolutionSummary[]> {
    try {
      return await this.#store.listResolutions(workspaceId, runId);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async getRunBudget(workspaceId: string, runId: string): Promise<RunBudgetSummary> {
    try {
      return await this.#store.getRunBudget(workspaceId, runId);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async listBudgetReservations(
    workspaceId: string,
    runId: string,
    query: z.infer<typeof budgetPaginationSchema>,
  ): Promise<BudgetReservationSummary[]> {
    try {
      return await this.#store.listBudgetReservations(workspaceId, runId, query.limit);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async getHistory(
    workspaceId: string,
    runId: string,
    query: z.infer<typeof historyQuerySchema>,
  ): Promise<RunHistory> {
    try {
      return await getRunHistory(this.#database, workspaceId, runId, query.limit);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async createReplay(
    workspaceId: string,
    runId: string,
    principal: AuthPrincipal,
  ): Promise<ReplaySummary> {
    try {
      return await createRecordedReplay(this.#database, {
        workspaceId,
        runId,
        createdBy: principal.user.id,
        authorize: (trx) => authorizeWorkspaceScope(trx, workspaceId, principal, 'runs:write'),
      });
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async listReplays(
    workspaceId: string,
    runId: string,
    query: z.infer<typeof replayPaginationSchema>,
  ): Promise<ReplaySummary[]> {
    try {
      return await listRecordedReplays(this.#database, workspaceId, runId, query.limit);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async getReplay(workspaceId: string, replayId: string): Promise<RecordedReplay> {
    try {
      return await getRecordedReplay(this.#database, workspaceId, replayId);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async cancelRun(
    workspaceId: string,
    runId: string,
    principal: AuthPrincipal,
  ): Promise<RunSummary> {
    try {
      return await this.#store.requestCancel(workspaceId, runId, (trx) =>
        authorizeWorkspaceScope(trx, workspaceId, principal, 'runs:write'),
      );
    } catch (error) {
      mapExecutionError(error);
    }
  }
}

export type { AttemptSummary };
