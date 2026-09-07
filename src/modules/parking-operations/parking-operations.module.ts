import { Module } from '@nestjs/common';

import { ParkingRulesModule } from '../parking-rules/parking-rules.module';
import { ParkingOperationsController } from './parking-operations.controller';
import { ParkingSessionsService } from './parking-sessions.service';
import { ParkingShiftsService } from './parking-shifts.service';

@Module({
  imports: [ParkingRulesModule],
  controllers: [ParkingOperationsController],
  providers: [ParkingShiftsService, ParkingSessionsService],
})
export class ParkingOperationsModule {}
