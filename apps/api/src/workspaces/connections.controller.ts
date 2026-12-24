import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.js';
import { SessionOnlyGuard } from '../auth/session-only.guard.js';
import type { AuthenticatedRequest } from '../auth/auth.types.js';
import { isPostgresText, parseOrThrow } from '../common/validation/zod.js';
import { ConnectionsService } from './connections.service.js';
import { WorkspaceGuard } from './workspace.guard.js';
import { WorkspaceRoles } from './workspace-roles.decorator.js';
import { uuidSchema } from './workspace.schemas.js';

const name = z.string().trim().min(1).max(100).refine(isPostgresText);
const apiKey = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[!-~]+$/);
const revision = { expectedRevision: z.number().int().positive().max(2147483646) };
const create = z.object({ name, apiKey, provider: z.enum(['openai', 'gemini']) }).strict();
const actions = z.enum(['rotate', 'enable', 'disable', 'revoke']);

function session(request: AuthenticatedRequest) {
  if (request.auth?.type !== 'session') throw new Error('Missing authenticated session');
  return request.auth;
}

@Controller('workspaces/:workspaceId/connections')
@UseGuards(AuthGuard, SessionOnlyGuard, WorkspaceGuard)
export class ConnectionsController {
  constructor(private readonly connections: ConnectionsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@Param('workspaceId') workspaceId: string) {
    return this.connections.list(parseOrThrow(uuidSchema, workspaceId));
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  detail(@Param('workspaceId') workspaceId: string, @Param('id') id: string) {
    return this.connections.detail(
      parseOrThrow(uuidSchema, workspaceId),
      parseOrThrow(uuidSchema, id),
    );
  }

  @Post()
  @WorkspaceRoles('owner')
  @Header('Cache-Control', 'no-store')
  create(
    @Param('workspaceId') workspaceId: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    return this.connections.create(
      parseOrThrow(uuidSchema, workspaceId),
      session(request),
      parseOrThrow(create, body),
    );
  }

  @Patch(':id')
  @WorkspaceRoles('owner')
  @Header('Cache-Control', 'no-store')
  rename(
    @Param('workspaceId') workspaceId: string,
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    return this.connections.change(
      parseOrThrow(uuidSchema, workspaceId),
      parseOrThrow(uuidSchema, id),
      session(request),
      'rename',
      parseOrThrow(z.object({ ...revision, name }).strict(), body),
    );
  }

  @Post(':id/checks')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  @WorkspaceRoles('owner')
  queueCheck(
    @Param('workspaceId') workspaceId: string,
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
  ) {
    return this.connections.queueCheck(
      parseOrThrow(uuidSchema, workspaceId),
      parseOrThrow(uuidSchema, id),
      session(request),
    );
  }

  @Post(':id/:action')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @WorkspaceRoles('owner')
  change(
    @Param('workspaceId') workspaceId: string,
    @Param('id') id: string,
    @Param('action') rawAction: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    const action = parseOrThrow(actions, rawAction);
    const payload =
      action === 'rotate'
        ? parseOrThrow(z.object({ ...revision, apiKey }).strict(), body)
        : parseOrThrow(z.object(revision).strict(), body);
    return this.connections.change(
      parseOrThrow(uuidSchema, workspaceId),
      parseOrThrow(uuidSchema, id),
      session(request),
      action,
      payload,
    );
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  @WorkspaceRoles('owner')
  delete(
    @Param('workspaceId') workspaceId: string,
    @Param('id') id: string,
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    return this.connections.change(
      parseOrThrow(uuidSchema, workspaceId),
      parseOrThrow(uuidSchema, id),
      session(request),
      'delete',
      parseOrThrow(z.object(revision).strict(), body),
    );
  }

  @Get(':id/models')
  @Header('Cache-Control', 'no-store')
  models(@Param('workspaceId') workspaceId: string, @Param('id') id: string) {
    return this.connections.models(
      parseOrThrow(uuidSchema, workspaceId),
      parseOrThrow(uuidSchema, id),
    );
  }

  @Get(':id/checks/:checkId')
  @WorkspaceRoles('owner')
  @Header('Cache-Control', 'no-store')
  check(
    @Param('workspaceId') workspaceId: string,
    @Param('id') id: string,
    @Param('checkId') checkId: string,
  ) {
    return this.connections.check(
      parseOrThrow(uuidSchema, workspaceId),
      parseOrThrow(uuidSchema, id),
      parseOrThrow(uuidSchema, checkId),
    );
  }

  @Get(':id/audit')
  @WorkspaceRoles('owner')
  @Header('Cache-Control', 'no-store')
  audit(
    @Param('workspaceId') workspaceId: string,
    @Param('id') id: string,
    @Query('offset') offset: unknown,
  ) {
    return this.connections.auditHistory(
      parseOrThrow(uuidSchema, workspaceId),
      parseOrThrow(uuidSchema, id),
      parseOrThrow(z.coerce.number().int().min(0).max(100000).default(0), offset),
    );
  }
}
