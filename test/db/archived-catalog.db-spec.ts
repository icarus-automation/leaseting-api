import { randomUUID } from 'node:crypto';

import { AuditAction, ParkingBillingBasis, PropertyMode } from '@prisma/client';

import { PropertyScopeService } from '../../src/core/auth/property-scope.service';
import { PropertyScope } from '../../src/core/auth/property-scope';
import { PrismaService } from '../../src/core/database/prisma.service';
import { runInTenantTransaction } from '../../src/core/database/tenant-context';
import { TenantPrismaService } from '../../src/core/database/tenant-prisma.service';
import { R2StorageService } from '../../src/core/storage/r2-storage.service';
import { AuditEventsService } from '../../src/modules/audit-events/audit-events.service';
import { PaymentDestinationsService } from '../../src/modules/payment-destinations/payment-destinations.service';
import { ParkingPassesService } from '../../src/modules/parking-passes/parking-passes.service';
import { ParkingTerminalsService } from '../../src/modules/parking-terminals/parking-terminals.service';
import { PropertiesService } from '../../src/modules/properties/properties.service';
import { UnitsService } from '../../src/modules/properties/units.service';
import { RatePlanResponse, RatePlansService } from '../../src/modules/rate-plans/rate-plans.service';
import { VehicleTypesService } from '../../src/modules/vehicle-types/vehicle-types.service';

/** Each price row of a plan, as "Type amount", in the order the API returns them. */
const priced = (plan: RatePlanResponse) => ({
  amounts: plan.amounts.map((row) => `${row.vehicleTypeName} ${row.amount}`),
  tiers: plan.durationTiers.map((tier) => tier.amounts.map((row) => `${row.vehicleTypeName} ${row.amount}`)),
  overtime: plan.overtimeAmounts.map((row) => `${row.vehicleTypeName} ${row.amount}`),
});

/**
 * Archiving a vehicle type, a rate plan, a property, and a unit against a real Postgres,
 * as the app's own database role under row-level security. Mocked specs see only the
 * `where` objects; these writes filter through a relation, and the foreign keys decide
 * what a delete may remove.
 */
describe('archived catalog (Postgres)', () => {
  const prisma = new PrismaService();
  let organizationId: string;
  let vehicleTypes: VehicleTypesService;
  let ratePlans: RatePlansService;
  let passes: ParkingPassesService;
  let properties: PropertiesService;
  let units: UnitsService;
  let terminals: ParkingTerminalsService;
  const ids = { car: '', truck: '', hourly: '', property: '', floor: '' };

  beforeAll(async () => {
    const organization = await prisma.organization.create({
      data: { name: 'Archived catalog', slug: `archived-catalog-${randomUUID()}` },
    });
    organizationId = organization.id;

    const tenant = new TenantPrismaService(
      { session: { session: { activeOrganizationId: organizationId } } } as never,
      prisma,
    );
    const audit = new AuditEventsService(tenant);
    const scope = {
      resolve: () => Promise.resolve(PropertyScope.ALL),
      assertProperty: () => Promise.resolve(),
    } as unknown as PropertyScopeService;
    vehicleTypes = new VehicleTypesService(tenant);
    ratePlans = new RatePlansService(prisma, tenant, audit);
    passes = new ParkingPassesService(prisma, tenant, scope, {} as PaymentDestinationsService, audit);
    properties = new PropertiesService(tenant, {} as R2StorageService, scope, prisma, audit);
    units = new UnitsService(tenant, scope, prisma, audit);
    terminals = new ParkingTerminalsService(tenant, scope);

    await runInTenantTransaction(prisma, organizationId, async (tx) => {
      ids.car = (await tx.vehicleType.create({ data: { organizationId, name: 'Car' } })).id;
      ids.truck = (await tx.vehicleType.create({ data: { organizationId, name: 'Truck' } })).id;
      const propertyType = await tx.propertyType.create({ data: { organizationId, name: 'Building' } });
      const property = await tx.property.create({
        data: {
          organizationId,
          name: 'Mabini Residences',
          addressLine: '1 Mabini St.',
          city: 'Manila',
          mode: PropertyMode.RENTAL,
          propertyTypeId: propertyType.id,
        },
      });
      ids.property = property.id;
      ids.floor = (await tx.floor.create({ data: { organizationId, propertyId: property.id, level: 1 } })).id;
    });

    const hourly = await ratePlans.createRatePlan({
      name: 'Hourly',
      billingBasis: ParkingBillingBasis.PER_HOUR,
      increment: 1,
      amounts: [
        { vehicleTypeId: ids.car, amount: 20 },
        { vehicleTypeId: ids.truck, amount: 50 },
      ],
      durationTiers: [
        {
          incrementCount: 3,
          amounts: [
            { vehicleTypeId: ids.car, amount: 40 },
            { vehicleTypeId: ids.truck, amount: 120 },
          ],
        },
      ],
      windowStartMinute: 18 * 60,
      windowEndMinute: 6 * 60,
      overtimeAmounts: [
        { vehicleTypeId: ids.car, amount: 10 },
        { vehicleTypeId: ids.truck, amount: 30 },
      ],
    });
    ids.hourly = hourly.id;
    await passes.replaceParkingPassPrices(ids.property, {
      graceDays: 3,
      prices: [
        { vehicleTypeId: ids.car, amount: 1500 },
        { vehicleTypeId: ids.truck, amount: 4000 },
      ],
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("keeps an archived type's stored prices through a save, and brings them back on restore", async () => {
    await vehicleTypes.archiveVehicleType(ids.truck);

    await ratePlans.updateRatePlan(ids.hourly, {
      amounts: [{ vehicleTypeId: ids.car, amount: 25 }],
      durationTiers: [{ incrementCount: 3, amounts: [{ vehicleTypeId: ids.car, amount: 45 }] }],
      overtimeAmounts: [{ vehicleTypeId: ids.car, amount: 15 }],
    });
    await passes.replaceParkingPassPrices(ids.property, {
      graceDays: 3,
      prices: [{ vehicleTypeId: ids.car, amount: 1600 }],
    });

    const whileArchived = (await ratePlans.getAllRatePlans()).find((plan) => plan.id === ids.hourly)!;
    expect(priced(whileArchived)).toEqual({
      amounts: ['Car 25.00', 'Truck 50.00'],
      tiers: [['Car 45.00', 'Truck 120.00']],
      overtime: ['Car 15.00', 'Truck 30.00'],
    });
    expect(whileArchived.amounts.find((row) => row.vehicleTypeName === 'Truck')?.vehicleTypeIsArchived).toBe(true);
    expect((await passes.getParkingPassPrices(ids.property)).prices.map((row) => row.vehicleTypeName)).toEqual(['Car']);

    await vehicleTypes.restoreVehicleType(ids.truck);

    expect(
      (await passes.getParkingPassPrices(ids.property)).prices.map((row) => `${row.vehicleTypeName} ${row.amount}`),
    ).toEqual(['Car 1600.00', 'Truck 4000.00']);
  });

  it('refuses to price an archived type on a plan or a monthly pass', async () => {
    await vehicleTypes.archiveVehicleType(ids.truck);

    await expect(
      ratePlans.updateRatePlan(ids.hourly, { amounts: [{ vehicleTypeId: ids.truck, amount: 60 }] }),
    ).rejects.toThrow('Truck is archived. Restore it in Vehicle types to set a price.');
    await expect(
      passes.replaceParkingPassPrices(ids.property, { graceDays: 3, prices: [{ vehicleTypeId: ids.truck, amount: 1 }] }),
    ).rejects.toThrow('Truck is archived');

    await vehicleTypes.restoreVehicleType(ids.truck);
  });

  it('deletes only a vehicle type or plan nothing has used, and records the plan delete', async () => {
    const van = await vehicleTypes.createVehicleType({ name: 'Van' });
    const spare = await ratePlans.createRatePlan({
      name: 'Spare',
      billingBasis: ParkingBillingBasis.PER_DAY,
      increment: 1,
      amounts: [{ vehicleTypeId: ids.car, amount: 100 }],
    });
    expect([van.deletable, spare.deletable]).toEqual([true, true]);
    expect((await vehicleTypes.getAllVehicleTypes()).find((type) => type.id === ids.truck)?.deletable).toBe(false);

    await expect(vehicleTypes.deleteVehicleType(ids.truck)).rejects.toThrow('so it can only be archived');
    await vehicleTypes.deleteVehicleType(van.id);
    await ratePlans.deleteRatePlan(spare.id);

    const remaining = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`;
      return {
        types: await tx.vehicleType.count({ where: { id: { in: [van.id, ids.truck] } } }),
        plans: await tx.ratePlan.count({ where: { id: spare.id } }),
        deleted: await tx.auditEvent.count({ where: { targetId: spare.id, action: AuditAction.RATE_PLAN_DELETED } }),
      };
    });
    expect(remaining).toEqual({ types: 1, plans: 0, deleted: 1 });
  });

  it('keeps a vehicle type, plan, and terminal that one stay names, and frees the ones none does', async () => {
    const createPlan = (name: string) =>
      ratePlans.createRatePlan({
        name,
        billingBasis: ParkingBillingBasis.PER_DAY,
        increment: 1,
        amounts: [{ vehicleTypeId: ids.car, amount: 100 }],
      });
    const [parkedType, freeType] = [
      await vehicleTypes.createVehicleType({ name: 'Parked type' }),
      await vehicleTypes.createVehicleType({ name: 'Free type' }),
    ];
    const [parkedPlan, freePlan] = [await createPlan('Parked plan'), await createPlan('Free plan')];
    const createTerminal = (name: string) => terminals.createParkingTerminal({ name, propertyId: ids.property });
    const [parkedGate, freeGate] = [await createTerminal('Parked gate'), await createTerminal('Free gate')];
    const attendant = await prisma.user.create({
      data: { name: 'Gate Attendant', email: `archived-catalog-${randomUUID()}@example.test` },
    });
    await runInTenantTransaction(prisma, organizationId, async (tx) => {
      const shift = await tx.parkingShift.create({
        data: { organizationId, terminalId: parkedGate.id, attendantId: attendant.id },
      });
      await tx.parkingSession.create({
        data: {
          organizationId,
          ticketCode: randomUUID().slice(0, 8),
          plateNumber: 'ABC 1234',
          terminalId: parkedGate.id,
          vehicleTypeId: parkedType.id,
          ratePlanId: parkedPlan.id,
          entryShiftId: shift.id,
          entryAttendantId: attendant.id,
        },
      });
    });

    const deletable = (rows: { name: string; deletable: boolean }[]) =>
      Object.fromEntries(rows.filter((row) => /^(Parked|Free) /.test(row.name)).map((row) => [row.name, row.deletable]));
    expect(deletable(await vehicleTypes.getAllVehicleTypes())).toEqual({ 'Parked type': false, 'Free type': true });
    expect(deletable(await ratePlans.getAllRatePlans())).toEqual({ 'Parked plan': false, 'Free plan': true });
    expect(
      Object.fromEntries((await terminals.getAllParkingTerminals({})).map((row) => [row.name, row.hasHistory])),
    ).toEqual({ 'Parked gate': true, 'Free gate': false });

    await expect(vehicleTypes.deleteVehicleType(parkedType.id)).rejects.toThrow('so it can only be archived');
    await expect(ratePlans.deleteRatePlan(parkedPlan.id)).rejects.toThrow('has priced parking stays');
    await expect(vehicleTypes.archiveVehicleType(parkedType.id)).rejects.toThrow('1 vehicle is still parked');
    await vehicleTypes.deleteVehicleType(freeType.id);
    await ratePlans.deleteRatePlan(freePlan.id);
    await terminals.deleteParkingTerminal(freeGate.id);
  });

  it('archives and restores a property and a unit, each listed under its own view', async () => {
    const unit = await units.createUnit(ids.floor, { unitNo: '101' });
    await units.archiveUnit(unit.id);

    const archivedUnits = await units.getAllUnits({ scope: 'archived', propertyId: ids.property });
    expect(archivedUnits.map((row) => row.unitNo)).toEqual(['101']);
    expect((await units.getAllUnits({})).map((row) => row.id)).not.toContain(unit.id);

    await properties.archiveProperty(ids.property);
    await expect(units.restoreUnit(unit.id)).rejects.toThrow('Mabini Residences is archived. Restore the property first.');
    const archivedProperties = await properties.getAllProperties({ page: 1, limit: 10, scope: 'archived' });
    expect(archivedProperties.data.map((row) => row.name)).toEqual(['Mabini Residences']);

    await properties.restoreProperty(ids.property);
    await units.restoreUnit(unit.id);

    expect((await properties.getAllProperties({ page: 1, limit: 10 })).data.map((row) => row.name)).toEqual([
      'Mabini Residences',
    ]);
    expect((await units.getAllUnits({ propertyId: ids.property })).map((row) => row.unitNo)).toEqual(['101']);
  });
});
