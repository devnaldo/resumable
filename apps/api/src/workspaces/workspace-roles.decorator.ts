import { SetMetadata } from '@nestjs/common';
import type { WorkspaceRole } from '@resumable/database';

export const WORKSPACE_ROLES_KEY = 'resumable:workspace-roles';

export const WorkspaceRoles = (...roles: WorkspaceRole[]): MethodDecorator =>
  SetMetadata(WORKSPACE_ROLES_KEY, roles);
