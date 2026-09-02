import { Module } from '@nestjs/common';

import { ParkingAttendantsController } from './parking-attendants.controller';
import { ParkingAttendantsService } from './parking-attendants.service';

@Module({
  controllers: [ParkingAttendantsController],
  providers: [ParkingAttendantsService],
})
export class ParkingAttendantsModule {}
