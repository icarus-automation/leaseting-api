import { Module } from '@nestjs/common';

import { ParkingTerminalsController } from './parking-terminals.controller';
import { ParkingTerminalsService } from './parking-terminals.service';

@Module({
  controllers: [ParkingTerminalsController],
  providers: [ParkingTerminalsService],
  exports: [ParkingTerminalsService],
})
export class ParkingTerminalsModule {}
