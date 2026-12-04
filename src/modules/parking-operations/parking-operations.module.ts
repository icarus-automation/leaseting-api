import { Module } from '@nestjs/common';

import { AuditEventsModule } from '../audit-events/audit-events.module';
import { ParkingRulesModule } from '../parking-rules/parking-rules.module';
import { PaymentDestinationsModule } from '../payment-destinations/payment-destinations.module';
import { ParkingSessionsController } from './parking-sessions.controller';
import { ParkingSessionsService } from './parking-sessions.service';
import { ParkingShiftsController } from './parking-shifts.controller';
import { ParkingShiftsService } from './parking-shifts.service';

@Module({
  imports: [AuditEventsModule, ParkingRulesModule, PaymentDestinationsModule],
  controllers: [ParkingShiftsController, ParkingSessionsController],
  providers: [ParkingShiftsService, ParkingSessionsService],
})
export class ParkingOperationsModule {}
