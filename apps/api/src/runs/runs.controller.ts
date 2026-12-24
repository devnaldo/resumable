import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AuthGuard } from '../auth/auth.guard.js';
import { RequireScopes } from '../auth/require-scopes.decorator.js';
import { ScopesGuard } from '../auth/scopes.guard.js';
import type { AuthPrincipal, AuthenticatedRequest } from '../auth/auth.types.js';
import { parseOrThrow } from '../common/validation/zod.js';
import { WorkspaceGuard } from '../workspaces/workspace.guard.js';
import { WorkspaceRoles } from '../workspaces/workspace-roles.decorator.js';
import { uuidSchema } from '../workspaces/workspace.schemas.js';
import {
  budgetPaginationSchema,
  eventPaginationSchema,
  historyQuerySchema,
  paginationSchema,
  replayPaginationSchema,
  runResolutionSchema,
  startRunSchema,
  streamQuerySchema,
} from './run.schemas.js';
import { ExecutionNotFoundError } from '@resumable/execution';
import { NotFoundException } from '@nestjs/common';
import { RunsService } from './runs.service.js';
import { RunStreamService } from './run-stream.service.js';

function principal(request: AuthenticatedRequest): AuthPrincipal {
  if (!request.auth) throw new Error('AuthGuard did not attach a principal');
  return request.auth;
}

function workspaceId(request: AuthenticatedRequest): string {
  if (!request.workspace) throw new Error('WorkspaceGuard did not attach a workspace');
  return request.workspace.id;
}

@Controller('workspaces/:workspaceId')
@UseGuards(AuthGuard, WorkspaceGuard, ScopesGuard)
export class RunsController {
  constructor(
    private readonly runs: RunsService,
    private readonly streams: RunStreamService,
  ) {}

  @Post('workflows/:workflowId/runs')
  @RequireScopes('runs:write')
  async startRun(
    @Param('workflowId') workflowId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const input = parseOrThrow(startRunSchema, body);
    const result = await this.runs.startRun(
      workspaceId(request),
      parseOrThrow(uuidSchema, workflowId),
      principal(request),
      input,
    );
    reply.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result;
  }

  @Get('runs')
  @RequireScopes('runs:read')
  async listRuns(@Query() query: unknown, @Req() request: AuthenticatedRequest) {
    return this.runs.listRuns(workspaceId(request), parseOrThrow(paginationSchema, query));
  }

  @Get('runs/:runId')
  @RequireScopes('runs:read')
  async getRun(@Param('runId') runId: string, @Req() request: AuthenticatedRequest) {
    return this.runs.getRun(workspaceId(request), parseOrThrow(uuidSchema, runId));
  }

  @Get('runs/:runId/tasks')
  @RequireScopes('runs:read')
  async listTasks(@Param('runId') runId: string, @Req() request: AuthenticatedRequest) {
    return this.runs.listTasks(workspaceId(request), parseOrThrow(uuidSchema, runId));
  }

  @Get('runs/:runId/tasks/:taskId')
  @RequireScopes('runs:read')
  async getTask(
    @Param('runId') runId: string,
    @Param('taskId') taskId: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.runs.getTask(
      workspaceId(request),
      parseOrThrow(uuidSchema, runId),
      parseOrThrow(uuidSchema, taskId),
    );
  }

  @Get('runs/:runId/events')
  @RequireScopes('runs:read')
  async listEvents(
    @Param('runId') runId: string,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    const parsed = parseOrThrow(eventPaginationSchema, query);
    return this.runs.listEvents(workspaceId(request), parseOrThrow(uuidSchema, runId), parsed);
  }

  @Get('runs/:runId/budget')
  @RequireScopes('runs:read')
  async getRunBudget(@Param('runId') runId: string, @Req() request: AuthenticatedRequest) {
    return this.runs.getRunBudget(workspaceId(request), parseOrThrow(uuidSchema, runId));
  }

  @Get('runs/:runId/budget/reservations')
  @RequireScopes('runs:read')
  async listBudgetReservations(
    @Param('runId') runId: string,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.runs.listBudgetReservations(
      workspaceId(request),
      parseOrThrow(uuidSchema, runId),
      parseOrThrow(budgetPaginationSchema, query),
    );
  }

  @Get('runs/:runId/history')
  @RequireScopes('runs:read')
  async getHistory(
    @Param('runId') runId: string,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.runs.getHistory(
      workspaceId(request),
      parseOrThrow(uuidSchema, runId),
      parseOrThrow(historyQuerySchema, query),
    );
  }

  @Post('runs/:runId/replays')
  @RequireScopes('runs:write')
  async createReplay(@Param('runId') runId: string, @Req() request: AuthenticatedRequest) {
    return this.runs.createReplay(
      workspaceId(request),
      parseOrThrow(uuidSchema, runId),
      principal(request),
    );
  }

  @Get('runs/:runId/replays')
  @RequireScopes('runs:read')
  async listReplays(
    @Param('runId') runId: string,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.runs.listReplays(
      workspaceId(request),
      parseOrThrow(uuidSchema, runId),
      parseOrThrow(replayPaginationSchema, query),
    );
  }

  @Get('replays/:replayId')
  @RequireScopes('runs:read')
  async getReplay(@Param('replayId') replayId: string, @Req() request: AuthenticatedRequest) {
    return this.runs.getReplay(workspaceId(request), parseOrThrow(uuidSchema, replayId));
  }

  @Get('runs/:runId/resolutions')
  @WorkspaceRoles('owner')
  @RequireScopes('runs:resolve')
  async listResolutions(@Param('runId') runId: string, @Req() request: AuthenticatedRequest) {
    return this.runs.listResolutions(workspaceId(request), parseOrThrow(uuidSchema, runId));
  }

  @Post('runs/:runId/resolutions')
  @WorkspaceRoles('owner')
  @RequireScopes('runs:resolve')
  async resolveRun(
    @Param('runId') runId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    if (!request.auth) throw new Error('AuthGuard did not attach a principal');
    return this.runs.resolveRun(
      workspaceId(request),
      parseOrThrow(uuidSchema, runId),
      request.auth,
      parseOrThrow(runResolutionSchema, body),
    );
  }

  @Get('runs/:runId/stream')
  @RequireScopes('runs:read')
  async streamRun(
    @Param('runId') runId: string,
    @Query() query: unknown,
    @Req() request: AuthenticatedRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    if (!request.auth) throw new Error('AuthGuard did not attach a principal');
    const parsed = parseOrThrow(streamQuerySchema, query);
    const headerCursor = request.headers['last-event-id'];
    const after =
      typeof headerCursor === 'string' &&
      /^[0-9]{1,19}$/.test(headerCursor) &&
      BigInt(headerCursor) <= 9_223_372_036_854_775_807n
        ? headerCursor
        : parsed.after;
    try {
      await this.streams.stream({
        workspaceId: workspaceId(request),
        runId: parseOrThrow(uuidSchema, runId),
        after,
        principal: request.auth,
        reply,
      });
    } catch (error) {
      if (error instanceof ExecutionNotFoundError) {
        throw new NotFoundException('Run not found.');
      }
      throw error;
    }
  }

  @Post('runs/:runId/cancel')
  @RequireScopes('runs:write')
  @HttpCode(HttpStatus.OK)
  async cancel(@Param('runId') runId: string, @Req() request: AuthenticatedRequest) {
    return this.runs.cancelRun(
      workspaceId(request),
      parseOrThrow(uuidSchema, runId),
      principal(request),
    );
  }
}
