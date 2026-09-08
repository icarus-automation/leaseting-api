import { Module } from '@nestjs/common';

import { ParkingOverviewController } from './parking-overview.controller';
import { ParkingOverviewService } from './parking-overview.service';

@Module({
  controllers: [ParkingOverviewController],
  providers: [ParkingOverviewService],
})
export class ParkingOverviewModule {}
