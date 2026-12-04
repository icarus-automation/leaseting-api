import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AuditAction, PricingBasis, Prisma, PropertyMode } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { UnitsService } from './units.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('UnitsService', () => {
  const client = {
    floor: { findFirst: jest.fn() },
    unit: { create: jest.fn(), findFirst: jest.fn(), update: jest.fn(), findMany: jest.fn() },
    lease: { findFirst: jest.fn(), update: jest.fn() },
    unitOwnership: { findFirst: jest.fn() },
    bill: { update: jest.fn() },
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new UnitsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
    prisma as unknown as PrismaService,
    audit as never,
  );

  /** The pricing columns of the first unit write a mock received. */
  interface WrittenUnit {
    monthlyRent: number | null;
    pricingBasis: PricingBasis;
    floorAreaSqm: Prisma.Decimal | null;
    ratePerSqmOverride: Prisma.Decimal | null;
  }
  const writtenUnit = (mock: jest.Mock): WrittenUnit => (mock.mock.calls as [[{ data: WrittenUnit }]])[0][0].data;

  const baseUnit = {
    id: 'unit-1',
    unitNo: '103',
    monthlyRent: null,
    mapCoordinates: null,
    notes: null,
    floorId: 'floor-1',
    propertyId: 'prop-1',
    organizationId: 'org-1',
    isArchived: false,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => jest.clearAllMocks());

  describe('getUnit', () => {
    it('returns a vacant panel payload when no lease is active', async () => {
      client.unit.findFirst.mockResolvedValue({
        ...baseUnit,
        property: { mode: PropertyMode.RENTAL, defaultRatePerSqm: null },
        ownerships: [],
        leases: [],
      });

      const unit = await service.getUnit('unit-1');

      expect(unit).toMatchObject({
        status: 'VACANT',
        hasOverdueBills: false,
        activeLease: null,
        currentOwnership: null,
        mode: PropertyMode.RENTAL,
      });
    });

    it('flags overdue bills on the active lease', async () => {
      client.unit.findFirst.mockResolvedValue({
        ...baseUnit,
        property: { mode: PropertyMode.RENTAL, defaultRatePerSqm: null },
        ownerships: [],
        leases: [
          {
            id: 'lease-1',
            startDate: new Date(),
            endDate: new Date(),
            monthlyRent: 3900,
            dueDay: 5,
            resident: { id: 't1', firstName: 'Mark', lastName: 'Bello', email: null, contactNo: '0994' },
            bills: [{ id: 'b1', type: 'RENT', amount: 3900, dueDate: new Date('2000-01-01') }],
          },
        ],
      });

      const unit = await service.getUnit('unit-1');

      expect(unit.status).toBe('OCCUPIED');
      expect(unit.hasOverdueBills).toBe(true);
      expect(unit.activeLease?.outstandingBills).toHaveLength(1);
    });
  });

  describe('createUnit', () => {
    it('throws NotFound when the floor does not exist', async () => {
      client.floor.findFirst.mockResolvedValue(null);

      await expect(service.createUnit('missing', { unitNo: '101' })).rejects.toBeInstanceOf(NotFoundException);
    });

    it('keeps a fixed asking rent and writes a null per-sqm breakdown', async () => {
      client.floor.findFirst.mockResolvedValue({
        id: 'floor-1',
        propertyId: 'prop-1',
        property: { defaultRatePerSqm: new Prisma.Decimal(200) },
      });
      client.unit.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...baseUnit, ...data }),
      );

      const unit = await service.createUnit('floor-1', { unitNo: '101', monthlyRent: 4800 });

      expect(unit.monthlyRent).toBe(4800);
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'UNIT_CREATED',
          propertyId: 'prop-1',
        }),
      );
      expect((audit.record.mock.calls[0] as [unknown, { target: { type: string; label: string } }])[1].target).toMatchObject({
        type: 'UNIT',
        label: '101',
      });
      expect(unit.pricingBasis).toBe(PricingBasis.FIXED);
      expect(unit.floorAreaSqm).toBeNull();
      expect(unit.ratePerSqmOverride).toBeNull();
      expect(unit.computedMonthlyRent).toBeNull();
      expect(unit.effectiveRatePerSqm).toBe(200);
      const data = writtenUnit(client.unit.create);
      expect(data.monthlyRent).toBe(4800);
      expect(data.pricingBasis).toBe(PricingBasis.FIXED);
      expect(data.floorAreaSqm).toBeNull();
      expect(data.ratePerSqmOverride).toBeNull();
    });

    it('prices a per-sqm unit from the property default', async () => {
      client.floor.findFirst.mockResolvedValue({
        id: 'floor-1',
        propertyId: 'prop-1',
        property: { defaultRatePerSqm: new Prisma.Decimal(650) },
      });
      client.unit.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...baseUnit, ...data }),
      );

      const unit = await service.createUnit('floor-1', {
        unitNo: '108',
        monthlyRent: 5000,
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: 45.5,
      });

      expect(unit.monthlyRent).toBe(5000);
      expect(unit.computedMonthlyRent).toBe(29575);
      expect(unit.effectiveRatePerSqm).toBe(650);
      expect(unit.floorAreaSqm).toBe(45.5);
      expect(unit.ratePerSqmOverride).toBeNull();
      const data = writtenUnit(client.unit.create);
      expect(data.floorAreaSqm?.toNumber()).toBe(45.5);
      expect(data.ratePerSqmOverride).toBeNull();
      expect(data.pricingBasis).toBe(PricingBasis.PER_SQM);
    });

    it('stores an override that beats the property default', async () => {
      client.floor.findFirst.mockResolvedValue({
        id: 'floor-1',
        propertyId: 'prop-1',
        property: { defaultRatePerSqm: new Prisma.Decimal(200) },
      });
      client.unit.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...baseUnit, ...data }),
      );

      const unit = await service.createUnit('floor-1', {
        unitNo: '106',
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: 30,
        ratePerSqmOverride: 150,
      });

      expect(unit.computedMonthlyRent).toBe(4500);
      expect(unit.effectiveRatePerSqm).toBe(150);
      expect(writtenUnit(client.unit.create).ratePerSqmOverride?.toNumber()).toBe(150);
    });

    it.each([
      [{ pricingBasis: PricingBasis.PER_SQM, ratePerSqmOverride: 650 }, 'A per-sqm unit needs a floor area.'],
      [
        { pricingBasis: PricingBasis.PER_SQM, floorAreaSqm: 25 },
        'A per-sqm unit needs a rate per sqm. Set the unit override or the property default.',
      ],
      [
        { pricingBasis: PricingBasis.PER_SQM },
        'A per-sqm unit needs a floor area. A per-sqm unit needs a rate per sqm. Set the unit override or the property default.',
      ],
    ])('rejects an incomplete per-sqm save (%j)', async (body, message) => {
      client.floor.findFirst.mockResolvedValue({
        id: 'floor-1',
        propertyId: 'prop-1',
        property: { defaultRatePerSqm: null },
      });

      await expect(service.createUnit('floor-1', { unitNo: '108', ...body })).rejects.toThrow(message);
      expect(client.unit.create).not.toHaveBeenCalled();
    });
  });

  describe('updateUnit', () => {
    it('changes area and rate without writing the lease or its bills', async () => {
      client.unit.findFirst.mockResolvedValue({
        ...baseUnit,
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: new Prisma.Decimal('45.5'),
        ratePerSqmOverride: new Prisma.Decimal(650),
        property: { defaultRatePerSqm: new Prisma.Decimal(200) },
      });
      client.unit.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve({ ...baseUnit, pricingBasis: PricingBasis.PER_SQM, ...data }),
      );

      const unit = await service.updateUnit('unit-1', { floorAreaSqm: 50 });

      expect(unit.computedMonthlyRent).toBe(32500);
      expect(unit.floorAreaSqm).toBe(50);
      expect(writtenUnit(client.unit.update).floorAreaSqm?.toNumber()).toBe(50);
      expect(writtenUnit(client.unit.update).ratePerSqmOverride?.toNumber()).toBe(650);
      expect(client.lease.update).not.toHaveBeenCalled();
      expect(client.bill.update).not.toHaveBeenCalled();
    });

    it('rejects a per-sqm basis that has no area', async () => {
      client.unit.findFirst.mockResolvedValue({
        ...baseUnit,
        pricingBasis: PricingBasis.FIXED,
        floorAreaSqm: null,
        ratePerSqmOverride: null,
        property: { defaultRatePerSqm: new Prisma.Decimal(650) },
      });

      await expect(service.updateUnit('unit-1', { pricingBasis: PricingBasis.PER_SQM })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(client.unit.update).not.toHaveBeenCalled();
    });
  });

  describe('archiveUnit', () => {
    it('rejects when the unit has an active lease', async () => {
      client.unit.findFirst.mockResolvedValue({
        ...baseUnit,
        property: { mode: PropertyMode.RENTAL, defaultRatePerSqm: null },
      });
      client.lease.findFirst.mockResolvedValue({ id: 'lease-1' });

      await expect(service.archiveUnit('unit-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.unit.update).not.toHaveBeenCalled();
    });
  });

  describe('archived units', () => {
    const archivedUnit = (propertyIsArchived = false) => ({
      ...baseUnit,
      isArchived: true,
      property: { name: 'Mabini Residences', isArchived: propertyIsArchived, defaultRatePerSqm: null },
    });

    it("lists one property's archived units on request, and current units by default", async () => {
      client.unit.findMany.mockResolvedValue([]);

      await service.getAllUnits({ scope: 'archived', propertyId: 'prop-1' });
      await service.getAllUnits({});

      const wheres = client.unit.findMany.mock.calls.map(([args]: [{ where: unknown }]) => args.where);
      expect(wheres).toEqual([{ isArchived: true, propertyId: 'prop-1' }, { isArchived: false }]);
    });

    it('restores an archived unit and records who did it', async () => {
      client.unit.findFirst.mockResolvedValue(archivedUnit());
      client.unit.update.mockResolvedValue({ ...baseUnit, isArchived: false });

      const unit = await service.restoreUnit('unit-1');

      expect(client.unit.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'unit-1', isArchived: true } }));
      expect(client.unit.update).toHaveBeenCalledWith({ where: { id: 'unit-1' }, data: { isArchived: false } });
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: AuditAction.UNIT_RESTORED,
          before: { status: 'Archived' },
          after: { status: 'Active' },
        }),
      );
      expect(unit.id).toBe('unit-1');
    });

    it('asks to restore the property first while it is archived', async () => {
      client.unit.findFirst.mockResolvedValue(archivedUnit(true));

      await expect(service.restoreUnit('unit-1')).rejects.toThrow(
        'Mabini Residences is archived. Restore the property first.',
      );
      expect(client.unit.update).not.toHaveBeenCalled();
    });

    it('finds nothing to restore for a current unit', async () => {
      client.unit.findFirst.mockResolvedValue(null);

      await expect(service.restoreUnit('unit-1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
