import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { ConnectionsController } from './connections.controller.js';
import { ConnectionsService } from './connections.service.js';
import { WorkspaceGuard } from './workspace.guard.js';
import { WorkspacesController } from './workspaces.controller.js';
import { WorkspacesService } from './workspaces.service.js';

@Module({
  imports: [AuthModule],
  controllers: [WorkspacesController, ConnectionsController],
  providers: [WorkspacesService, WorkspaceGuard, ConnectionsService],
  exports: [WorkspacesService, WorkspaceGuard],
})
export class WorkspacesModule {}
