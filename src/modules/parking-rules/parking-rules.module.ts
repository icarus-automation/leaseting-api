import { Module } from '@nestjs/common';

import { ParkingRulesController } from './parking-rules.controller';
import { ParkingRulesService } from './parking-rules.service';

@Module({
  controllers: [ParkingRulesController],
  providers: [ParkingRulesService],
  exports: [ParkingRulesService],
})
export class ParkingRulesModule {}
