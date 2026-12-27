import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { MaintenanceRequestCommentsController } from './maintenance-request-comments.controller';
import { MaintenanceRequestCommentsService } from './maintenance-request-comments.service';
import { MaintenanceRequestsController } from './maintenance-requests.controller';
import { MaintenanceRequestsService } from './maintenance-requests.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [MaintenanceRequestsController, MaintenanceRequestCommentsController],
  providers: [MaintenanceRequestsService, MaintenanceRequestCommentsService],
  exports: [MaintenanceRequestsService, MaintenanceRequestCommentsService],
})
export class MaintenanceRequestsModule {}
