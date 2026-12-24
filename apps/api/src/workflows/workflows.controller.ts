import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard.js';
import { RequireScopes } from '../auth/require-scopes.decorator.js';
import { SessionOnlyGuard } from '../auth/session-only.guard.js';
import { ScopesGuard } from '../auth/scopes.guard.js';
import type { AuthPrincipal, AuthenticatedRequest } from '../auth/auth.types.js';
import { parseOrThrow } from '../common/validation/zod.js';
import { WorkspaceGuard } from '../workspaces/workspace.guard.js';
import { uuidSchema } from '../workspaces/workspace.schemas.js';
import {
  createWorkflowSchema,
  saveDraftSchema,
  publishDraftSchema,
  versionSchema,
  workflowDefinitionBodySchema,
} from './workflow.schemas.js';
import {
  WorkflowsService,
  type CreatedWorkflowVersion,
  type ValidationResponse,
  type WorkflowSummary,
  type WorkflowVersionDetail,
  type WorkflowVersionSummary,
} from './workflows.service.js';

function principal(request: AuthenticatedRequest): AuthPrincipal {
  if (!request.auth) {
    throw new Error('AuthGuard did not attach a principal');
  }
  return request.auth;
}

function workspaceId(request: AuthenticatedRequest): string {
  if (!request.workspace) {
    throw new Error('WorkspaceGuard did not attach a workspace context');
  }
  return request.workspace.id;
}

@Controller('workspaces/:workspaceId/workflows')
@UseGuards(AuthGuard, WorkspaceGuard, ScopesGuard)
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowsService) {}

  @Post()
  @RequireScopes('workflows:write')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<WorkflowSummary> {
    const input = parseOrThrow(createWorkflowSchema, body);
    return this.workflows.createWorkflow(
      workspaceId(request),
      principal(request),
      input.name,
      input.description,
    );
  }

  @Get()
  @RequireScopes('workflows:read')
  async list(@Req() request: AuthenticatedRequest): Promise<WorkflowSummary[]> {
    return this.workflows.listWorkflows(workspaceId(request));
  }

  @Post('definitions/validate')
  @RequireScopes('workflows:read')
  @HttpCode(HttpStatus.OK)
  async validateDefinition(@Body() body: unknown): Promise<ValidationResponse> {
    const input = parseOrThrow(workflowDefinitionBodySchema, body);
    return this.workflows.validateOnly(input.definition);
  }

  @Get(':workflowId')
  @RequireScopes('workflows:read')
  async detail(
    @Param('workflowId') workflowId: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<WorkflowSummary> {
    return this.workflows.getWorkflow(workspaceId(request), parseOrThrow(uuidSchema, workflowId));
  }

  @Get(':workflowId/draft')
  @UseGuards(SessionOnlyGuard)
  async getDraft(@Param('workflowId') id: string, @Req() request: AuthenticatedRequest) {
    return this.workflows.getDraft(
      workspaceId(request),
      parseOrThrow(uuidSchema, id),
      principal(request),
    );
  }

  @Put(':workflowId/draft')
  @UseGuards(SessionOnlyGuard)
  async saveDraft(
    @Param('workflowId') id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.workflows.saveDraft(
      workspaceId(request),
      parseOrThrow(uuidSchema, id),
      principal(request),
      parseOrThrow(saveDraftSchema, body),
    );
  }

  @Post(':workflowId/draft/publish')
  @UseGuards(SessionOnlyGuard)
  @HttpCode(HttpStatus.CREATED)
  async publishDraft(
    @Param('workflowId') id: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.workflows.publishDraft(
      workspaceId(request),
      parseOrThrow(uuidSchema, id),
      principal(request),
      parseOrThrow(publishDraftSchema, body),
    );
  }

  @Post(':workflowId/versions')
  @RequireScopes('workflows:write')
  @HttpCode(HttpStatus.CREATED)
  async createVersion(
    @Param('workflowId') workflowId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<CreatedWorkflowVersion> {
    const input = parseOrThrow(workflowDefinitionBodySchema, body);
    return this.workflows.createVersion(
      workspaceId(request),
      parseOrThrow(uuidSchema, workflowId),
      principal(request),
      input.definition,
    );
  }

  @Get(':workflowId/versions')
  @RequireScopes('workflows:read')
  async listVersions(
    @Param('workflowId') workflowId: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<WorkflowVersionSummary[]> {
    return this.workflows.listVersions(workspaceId(request), parseOrThrow(uuidSchema, workflowId));
  }

  @Get(':workflowId/versions/:version')
  @RequireScopes('workflows:read')
  async getVersion(
    @Param('workflowId') workflowId: string,
    @Param('version') version: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<WorkflowVersionDetail> {
    return this.workflows.getVersion(
      workspaceId(request),
      parseOrThrow(uuidSchema, workflowId),
      parseOrThrow(versionSchema, version),
    );
  }
}
