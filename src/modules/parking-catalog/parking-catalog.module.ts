import { Module } from '@nestjs/common';

import { ParkingRulesModule } from '../parking-rules/parking-rules.module';
import { ParkingTerminalsModule } from '../parking-terminals/parking-terminals.module';
import { RatePlansModule } from '../rate-plans/rate-plans.module';
import { VehicleTypesModule } from '../vehicle-types/vehicle-types.module';
import { ParkingCatalogController } from './parking-catalog.controller';
import { ParkingCatalogService } from './parking-catalog.service';

@Module({
  imports: [VehicleTypesModule, RatePlansModule, ParkingRulesModule, ParkingTerminalsModule],
  controllers: [ParkingCatalogController],
  providers: [ParkingCatalogService],
})
export class ParkingCatalogModule {}
