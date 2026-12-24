import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { parseOrThrow } from '../common/validation/zod.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { SessionOnlyGuard } from '../auth/session-only.guard.js';
import type { AuthenticatedRequest, SessionPrincipal } from '../auth/auth.types.js';
import { WorkspaceGuard } from './workspace.guard.js';
import { WorkspaceRoles } from './workspace-roles.decorator.js';
import {
  addMemberSchema,
  createApiKeySchema,
  createWorkspaceSchema,
  updateMemberRoleSchema,
  uuidSchema,
} from './workspace.schemas.js';
import {
  WorkspacesService,
  type ApiKeySummary,
  type CreatedApiKey,
  type WorkspaceDetail,
  type WorkspaceMember,
} from './workspaces.service.js';

function principal(request: AuthenticatedRequest): SessionPrincipal {
  if (request.auth?.type !== 'session') {
    throw new Error('SessionOnlyGuard did not verify a session');
  }
  return request.auth;
}

function workspaceId(request: AuthenticatedRequest): string {
  const value = (request.params as { workspaceId?: string }).workspaceId;
  return parseOrThrow(uuidSchema, value);
}

function role(request: AuthenticatedRequest): 'owner' | 'member' {
  if (!request.workspace) {
    throw new Error('WorkspaceGuard did not attach a workspace context');
  }
  return request.workspace.role;
}

@Controller('workspaces')
@UseGuards(AuthGuard, SessionOnlyGuard)
export class WorkspacesController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<WorkspaceDetail> {
    const input = parseOrThrow(createWorkspaceSchema, body);
    return this.workspaces.createWorkspace(principal(request), input.name);
  }

  @Get()
  async list(@Req() request: AuthenticatedRequest): Promise<WorkspaceDetail[]> {
    return this.workspaces.listWorkspaces(principal(request).user.id);
  }

  @Get(':workspaceId')
  @UseGuards(WorkspaceGuard)
  async detail(@Req() request: AuthenticatedRequest): Promise<WorkspaceDetail> {
    return this.workspaces.getWorkspace(workspaceId(request), role(request));
  }

  @Get(':workspaceId/members')
  @UseGuards(WorkspaceGuard)
  async members(@Req() request: AuthenticatedRequest): Promise<WorkspaceMember[]> {
    return this.workspaces.listMembers(workspaceId(request));
  }

  @Post(':workspaceId/members')
  @UseGuards(WorkspaceGuard)
  @WorkspaceRoles('owner')
  @HttpCode(HttpStatus.CREATED)
  async addMember(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<WorkspaceMember> {
    const input = parseOrThrow(addMemberSchema, body);
    return this.workspaces.addMember(
      workspaceId(request),
      principal(request),
      input.email,
      input.role,
    );
  }

  @Patch(':workspaceId/members/:userId')
  @UseGuards(WorkspaceGuard)
  @WorkspaceRoles('owner')
  async updateMember(
    @Param('userId') userId: string,
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<WorkspaceMember> {
    const parsedUserId = parseOrThrow(uuidSchema, userId);
    const input = parseOrThrow(updateMemberRoleSchema, body);
    return this.workspaces.updateMemberRole(
      workspaceId(request),
      principal(request),
      parsedUserId,
      input.role,
    );
  }

  @Delete(':workspaceId/members/:userId')
  @UseGuards(WorkspaceGuard)
  @WorkspaceRoles('owner')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeMember(
    @Param('userId') userId: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<void> {
    const parsedUserId = parseOrThrow(uuidSchema, userId);
    await this.workspaces.removeMember(workspaceId(request), principal(request), parsedUserId);
  }

  @Post(':workspaceId/api-keys')
  @UseGuards(WorkspaceGuard)
  @WorkspaceRoles('owner')
  @HttpCode(HttpStatus.CREATED)
  @Header('cache-control', 'no-store')
  async createApiKey(
    @Body() body: unknown,
    @Req() request: AuthenticatedRequest,
  ): Promise<CreatedApiKey> {
    const input = parseOrThrow(createApiKeySchema, body);
    return this.workspaces.createApiKey(
      workspaceId(request),
      principal(request),
      input.name,
      input.scopes,
    );
  }

  @Get(':workspaceId/api-keys')
  @UseGuards(WorkspaceGuard)
  @WorkspaceRoles('owner')
  async listApiKeys(@Req() request: AuthenticatedRequest): Promise<ApiKeySummary[]> {
    return this.workspaces.listApiKeys(workspaceId(request));
  }

  @Delete(':workspaceId/api-keys/:apiKeyId')
  @UseGuards(WorkspaceGuard)
  @WorkspaceRoles('owner')
  @HttpCode(HttpStatus.NO_CONTENT)
  async revokeApiKey(
    @Param('apiKeyId') apiKeyId: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<void> {
    const parsedApiKeyId = parseOrThrow(uuidSchema, apiKeyId);
    await this.workspaces.revokeApiKey(workspaceId(request), principal(request), parsedApiKeyId);
  }
}
