import { ParkingCatalogService } from './parking-catalog.service';
import { ParkingRulesService } from '../parking-rules/parking-rules.service';
import { ParkingTerminalsService } from '../parking-terminals/parking-terminals.service';
import { RatePlansService } from '../rate-plans/rate-plans.service';
import { VehicleTypesService } from '../vehicle-types/vehicle-types.service';

describe('ParkingCatalogService', () => {
  const vehicleTypes = { getAllVehicleTypes: jest.fn() };
  const ratePlans = { getAllRatePlans: jest.fn() };
  const parkingRules = { getParkingRules: jest.fn() };
  const terminals = { getAllParkingTerminals: jest.fn() };
  const service = new ParkingCatalogService(
    vehicleTypes as unknown as VehicleTypesService,
    ratePlans as unknown as RatePlansService,
    parkingRules as unknown as ParkingRulesService,
    terminals as unknown as ParkingTerminalsService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('returns types, plans, rules, and terminals for the scoped org', async () => {
    vehicleTypes.getAllVehicleTypes.mockResolvedValue([{ id: 'car' }]);
    ratePlans.getAllRatePlans.mockResolvedValue([
      {
        id: 'hourly',
        incrementMinutes: 60,
        durationTiers: [],
        windowStartMinute: null,
        overtimeAmounts: [],
      },
    ]);
    parkingRules.getParkingRules.mockResolvedValue({
      defaultTransientRatePlanId: 'hourly',
      graceMinutes: 15,
    });
    terminals.getAllParkingTerminals.mockResolvedValue([{ id: 'basement' }]);

    const result = await service.getParkingCatalog();

    expect(terminals.getAllParkingTerminals).toHaveBeenCalledWith({});
    expect(result.vehicleTypes).toEqual([{ id: 'car' }]);
    expect(result.ratePlans[0].incrementMinutes).toBe(60);
    expect(result.parkingRules.defaultTransientRatePlanId).toBe('hourly');
    expect(result.terminals).toEqual([{ id: 'basement' }]);
  });
});
