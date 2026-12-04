import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { ParkingOverviewController } from './parking-overview.controller';
import { ParkingOverviewService } from './parking-overview.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [ParkingOverviewController],
  providers: [ParkingOverviewService],
})
export class ParkingOverviewModule {}
