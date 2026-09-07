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
 * Fee formula (pay-on-exit, not computed here — see parking-fee.util.ts):
 * 1. Floor elapsed stay to whole minutes. Stay ≤ `parkingRules.graceMinutes`
 *    is free. Billable time starts after grace.
 * 2. Load `parkingRules.defaultTransientRatePlanId` from `ratePlans`
 *    (typically the shortest live slice). Do not use a weekly/monthly-style
 *    plan as the gate default.
 * 3. If the plan has `windowStartMinute`/`windowEndMinute` (Manila
 *    wall-clock; start > end spans midnight), split billable minutes into
 *    in-window vs outside.
 * 4. In-window (or the whole stay if no window): snap onto
 *    `plan.incrementMinutes` with `parkingRules.roundingMode`. Consume
 *    `durationTiers` in order — each band is a flat amount per vehicle type
 *    for any occupancy of that band (first 3 hours ₱50 even at 1 hour).
 *    Leftover units × `amounts[vehicleTypeId]` (succeeding rate). Blank
 *    succeeding amount = type not sold.
 * 5. Outside the window: snap onto 60 minutes with the same rounding;
 *    units × `overtimeAmounts[vehicleTypeId]` (always ₱/hour).
 * 6. fee = in-window duration + overtime.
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
