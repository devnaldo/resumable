import { Inject, Injectable } from '@nestjs/common';
import {
  ExecutionConflictError,
  ExecutionNotFoundError,
  ExecutionStore,
  redactAndBound,
  type ApprovalDetail,
  type ApprovalSummary,
} from '@resumable/execution';
import type { DatabaseClient } from '@resumable/database';
import type { AuthPrincipal } from '../auth/auth.types.js';
import { authorizeWorkspaceScope } from '../auth/workspace-authorization.js';
import { DATABASE_CLIENT } from '../database/database.constants.js';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { z } from 'zod';
import { approvalDecisionSchema, approvalListSchema } from './approval.schemas.js';

function mapExecutionError(error: unknown): never {
  if (error instanceof ExecutionNotFoundError) throw new NotFoundException(error.message);
  if (error instanceof ExecutionConflictError) throw new ConflictException(error.message);
  throw error;
}

function boundedApproval(approval: ApprovalSummary): ApprovalSummary {
  return {
    ...approval,
    context: redactAndBound(approval.context).value,
    instructions: approval.instructions?.slice(0, 2_000) ?? null,
    reason: approval.reason?.slice(0, 2_000) ?? null,
    decisionReason: approval.decisionReason?.slice(0, 2_000) ?? null,
  };
}

@Injectable()
export class ApprovalsService {
  readonly #store: ExecutionStore;

  constructor(@Inject(DATABASE_CLIENT) database: DatabaseClient) {
    this.#store = new ExecutionStore(database);
  }

  async list(
    workspaceId: string,
    query: z.infer<typeof approvalListSchema>,
  ): Promise<ApprovalSummary[]> {
    try {
      const rows = await this.#store.listApprovals(
        workspaceId,
        query.status,
        query.limit,
        query.offset,
      );
      return rows.map(boundedApproval);
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async get(workspaceId: string, approvalId: string): Promise<ApprovalDetail> {
    try {
      const detail = await this.#store.getApproval(workspaceId, approvalId);
      return {
        ...boundedApproval(detail),
        events: detail.events.map((event) => ({
          ...event,
          payload: redactAndBound(event.payload).value,
        })),
      };
    } catch (error) {
      mapExecutionError(error);
    }
  }

  async decide(
    workspaceId: string,
    approvalId: string,
    principal: AuthPrincipal,
    input: z.infer<typeof approvalDecisionSchema>,
  ): Promise<ApprovalSummary> {
    try {
      const approval = await this.#store.decideApproval(
        workspaceId,
        approvalId,
        principal.user.id,
        input,
        (trx) => authorizeWorkspaceScope(trx, workspaceId, principal, 'approvals:write'),
      );
      return boundedApproval(approval);
    } catch (error) {
      mapExecutionError(error);
    }
  }
}
