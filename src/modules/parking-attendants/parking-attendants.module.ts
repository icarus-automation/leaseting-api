import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { ParkingAttendantsController } from './parking-attendants.controller';
import { ParkingAttendantsService } from './parking-attendants.service';

@Module({
  imports: [AuditEventsModule],
  controllers: [ParkingAttendantsController],
  providers: [ParkingAttendantsService],
})
export class ParkingAttendantsModule {}
