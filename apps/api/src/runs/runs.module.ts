import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { WorkspacesModule } from '../workspaces/workspaces.module.js';
import { RunsController } from './runs.controller.js';
import { RunsService } from './runs.service.js';
import { RunStreamService } from './run-stream.service.js';

@Module({
  imports: [AuthModule, WorkspacesModule],
  controllers: [RunsController],
  providers: [RunsService, RunStreamService],
})
export class RunsModule {}
