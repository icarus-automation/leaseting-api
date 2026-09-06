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

/**
 * Terminal bootstrap after attendant login (org-scoped via TenantPrisma).
 *
 * Fee inputs the handheld will use later (pay-on-exit, not computed here):
 * 1. `parkingRules.graceMinutes` — stay at or under this is free.
 * 2. billableMinutes = max(0, stayMinutes − graceMinutes).
 * 3. Load `parkingRules.defaultTransientRatePlanId` from `ratePlans`
 *    (typically the shortest live slice, e.g. per-hour). Do not use a
 *    weekly/monthly-style plan as the gate default.
 * 4. Snap billableMinutes onto `plan.incrementMinutes` using
 *    `parkingRules.roundingMode` (CEIL or NEAREST).
 * 5. fee = units × plan.amounts[vehicleTypeId] (blank amount = type not sold).
 * `lostTicketFee` is stored but unused in v1 — plate fallback uses this
 * same duration fee.
 */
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
