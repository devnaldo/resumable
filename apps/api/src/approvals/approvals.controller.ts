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
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { RequireScopes } from '../auth/require-scopes.decorator.js';
import { ScopesGuard } from '../auth/scopes.guard.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { parseOrThrow } from '../common/validation/zod.js';
import { WorkspaceGuard } from '../workspaces/workspace.guard.js';
import { uuidSchema } from '../workspaces/workspace.schemas.js';
import { approvalDecisionSchema, approvalListSchema } from './approval.schemas.js';
import { ApprovalsService } from './approvals.service.js';

function workspaceId(request: AuthenticatedRequest): string {
  if (!request.workspace) throw new Error('WorkspaceGuard did not attach a workspace');
  return request.workspace.id;
}

@Controller('workspaces/:workspaceId/approvals')
@UseGuards(AuthGuard, WorkspaceGuard, ScopesGuard)
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  @RequireScopes('approvals:read')
  async list(@Query() query: unknown, @Req() request: AuthenticatedRequest) {
    return this.approvals.list(workspaceId(request), parseOrThrow(approvalListSchema, query));
  }

  @Get(':approvalId')
  @RequireScopes('approvals:read')
  async get(@Param('approvalId') approvalId: string, @Req() request: AuthenticatedRequest) {
    return this.approvals.get(workspaceId(request), parseOrThrow(uuidSchema, approvalId));
  }

  @Post(':approvalId/decision')
  @RequireScopes('approvals:write')
  @HttpCode(HttpStatus.OK)
  async decide(
    @Param('approvalId') approvalId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    if (!request.auth) throw new Error('AuthGuard did not attach a principal');
    return this.approvals.decide(
      workspaceId(request),
      parseOrThrow(uuidSchema, approvalId),
      request.auth,
      parseOrThrow(approvalDecisionSchema, body),
    );
  }
}
