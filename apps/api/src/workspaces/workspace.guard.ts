import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { DatabaseClient, WorkspaceRole } from '@resumable/database';
import { DATABASE_CLIENT } from '../database/database.constants.js';
import type { AuthenticatedRequest, WorkspaceContext } from '../auth/auth.types.js';
import { uuidSchema } from './workspace.schemas.js';
import { WORKSPACE_ROLES_KEY } from './workspace-roles.decorator.js';

@Injectable()
export class WorkspaceGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(DATABASE_CLIENT) private readonly database: DatabaseClient,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const params = request.params as { workspaceId?: string };
    const workspaceId = params.workspaceId;

    if (!workspaceId) {
      throw new ForbiddenException('Workspace access denied.');
    }

    if (!uuidSchema.safeParse(workspaceId).success) {
      throw new ForbiddenException('Workspace access denied.');
    }

    const principal = request.auth;
    if (!principal) {
      throw new UnauthorizedException('Authentication required.');
    }

    let role: WorkspaceRole | undefined;

    if (principal.type === 'apiKey') {
      if (principal.workspaceId !== workspaceId) {
        throw new ForbiddenException('Workspace access denied.');
      }
      role = principal.workspaceRole;
    } else {
      const membership = await this.database.db
        .selectFrom('workspace_memberships')
        .select('role')
        .where('workspace_id', '=', workspaceId)
        .where('user_id', '=', principal.user.id)
        .executeTakeFirst();
      role = membership?.role as WorkspaceRole | undefined;
    }

    if (!role) {
      throw new ForbiddenException('Workspace access denied.');
    }

    const workspace: WorkspaceContext = { id: workspaceId, role };
    request.workspace = workspace;

    const requiredRoles =
      this.reflector.getAllAndOverride<WorkspaceRole[]>(WORKSPACE_ROLES_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];

    if (requiredRoles.length > 0 && !requiredRoles.includes(role)) {
      throw new ForbiddenException('Workspace role does not permit this operation.');
    }

    return true;
  }
}
