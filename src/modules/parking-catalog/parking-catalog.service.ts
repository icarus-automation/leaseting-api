import { Injectable } from '@nestjs/common';

import { ParkingRulesResponse, ParkingRulesService } from '../parking-rules/parking-rules.service';
import {
  ParkingTerminalResponse,
  ParkingTerminalsService,
} from '../parking-terminals/parking-terminals.service';
import { RatePlanResponse, RatePlansService } from '../rate-plans/rate-plans.service';
import { VehicleTypeResponse, VehicleTypesService } from '../vehicle-types/vehicle-types.service';

export interface ParkingCatalogResponse {
  vehicleTypes: VehicleTypeResponse[];
  ratePlans: RatePlanResponse[];
  parkingRules: ParkingRulesResponse;
  terminals: ParkingTerminalResponse[];
}

@Injectable()
export class ParkingCatalogService {
  constructor(
    private readonly vehicleTypes: VehicleTypesService,
    private readonly ratePlans: RatePlansService,
    private readonly parkingRules: ParkingRulesService,
    private readonly terminals: ParkingTerminalsService,
  ) {}

  async getParkingCatalog(): Promise<ParkingCatalogResponse> {
    const [vehicleTypes, ratePlans, parkingRules, terminals] = await Promise.all([
      this.vehicleTypes.getAllVehicleTypes(),
      this.ratePlans.getAllRatePlans(),
      this.parkingRules.getParkingRules(),
      this.terminals.getAllParkingTerminals({}),
    ]);
    return { vehicleTypes, ratePlans, parkingRules, terminals };
  }
}
