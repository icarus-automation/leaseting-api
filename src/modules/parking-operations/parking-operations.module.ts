import { Module } from '@nestjs/common';

import { ParkingRulesModule } from '../parking-rules/parking-rules.module';
import { ParkingSessionsController } from './parking-sessions.controller';
import { ParkingSessionsService } from './parking-sessions.service';
import { ParkingShiftsController } from './parking-shifts.controller';
import { ParkingShiftsService } from './parking-shifts.service';

@Module({
  imports: [ParkingRulesModule],
  controllers: [ParkingShiftsController, ParkingSessionsController],
  providers: [ParkingShiftsService, ParkingSessionsService],
})
export class ParkingOperationsModule {}
