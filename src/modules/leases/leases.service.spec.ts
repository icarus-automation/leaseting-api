import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { BillType, PricingBasis, Prisma, PropertyMode } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateLeaseDTO } from './dto/create-lease.dto';
import { LeasesService } from './leases.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('LeasesService', () => {
  const client = {
    unit: { findFirst: jest.fn() },
    resident: { findFirst: jest.fn() },
    lease: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
    property: { findFirst: jest.fn() },
    lateFeeRule: { findFirst: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ ...client, $executeRaw: jest.fn() }),
    ),
  };

  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new LeasesService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
    propertyScopeServiceFor(),
    audit as never,
  );

  /** The rent columns of the first lease write a mock received. */
  interface WrittenLease {
    monthlyRent: Prisma.Decimal;
    rentPricingBasis: PricingBasis;
    rentFloorAreaSqm: Prisma.Decimal | null;
    rentRatePerSqm: Prisma.Decimal | null;
    notes?: string;
    dueDay?: number;
    billsElectricity?: boolean;
    billsWater?: boolean;
  }
  const writtenLease = (mock: jest.Mock): WrittenLease =>
    (mock.mock.calls as [[{ data: WrittenLease }]])[0][0].data;

  const createBody: CreateLeaseDTO = {
    unitId: 'unit-1',
    residentId: 'resident-1',
    startDate: '2026-01-01',
    endDate: '2031-01-01',
    monthlyRent: 3900,
    dueDay: 5,
  };

  beforeEach(() => jest.clearAllMocks());

  describe('createLease', () => {
    it('rejects an inverted date range', async () => {
      await expect(
        service.createLease({ ...createBody, startDate: '2031-01-01', endDate: '2026-01-01' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('throws NotFound when the unit does not exist', async () => {
      client.unit.findFirst.mockResolvedValue(null);
      client.resident.findFirst.mockResolvedValue({ id: 'resident-1' });

      await expect(service.createLease(createBody)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects overlapping leases on the same unit', async () => {
      client.unit.findFirst.mockResolvedValue({
        id: 'unit-1',
        propertyId: 'property-1',
        property: { mode: PropertyMode.RENTAL },
      });
      client.resident.findFirst.mockResolvedValue({ id: 'resident-1' });
      client.lease.findFirst.mockResolvedValue({ id: 'existing-lease' });

      await expect(service.createLease(createBody)).rejects.toBeInstanceOf(ConflictException);
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('rejects a lease on a condo unit', async () => {
      readyUnit({ property: { mode: PropertyMode.CONDO } });
      client.resident.findFirst.mockResolvedValue({ id: 'resident-1' });

      await expect(service.createLease(createBody)).rejects.toThrow('A condo unit cannot have a lease');
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    const dec = (value: number | string) => new Prisma.Decimal(value);

    function readyUnit(unit: Record<string, unknown> = {}): void {
      const { property: propertyOverride, ...rest } = unit;
      client.unit.findFirst.mockResolvedValue({
        id: 'unit-1',
        propertyId: 'property-1',
        pricingBasis: PricingBasis.FIXED,
        floorAreaSqm: null,
        ratePerSqmOverride: null,
        ...rest,
        property: {
          mode: PropertyMode.RENTAL,
          defaultRatePerSqm: null,
          billsElectricityByDefault: true,
          billsWaterByDefault: true,
          ...(propertyOverride as object | undefined),
        },
      });
      client.resident.findFirst.mockResolvedValue({ id: 'resident-1' });
      client.lease.findFirst.mockResolvedValue(null);
      client.lease.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => Promise.resolve({
        id: 'lease-1',
        rentCharges: null,
        terminatedAt: null,
        notes: null,
        unitId: 'unit-1',
        residentId: 'resident-1',
        createdAt: new Date(),
        updatedAt: new Date(),
        resident: { id: 'resident-1', firstName: 'Mina', lastName: 'Santos' },
        unit: { id: 'unit-1', unitNo: '108', property: { id: 'property-1', name: 'Brickstone' } },
        ...data,
      }));
    }

    it("takes the property's utility billing defaults when the body leaves them out", async () => {
      readyUnit({
        property: { defaultRatePerSqm: null, billsElectricityByDefault: false, billsWaterByDefault: true },
      });

      const lease = await service.createLease(createBody);

      const data = writtenLease(client.lease.create);
      expect(data.billsElectricity).toBe(false);
      expect(data.billsWater).toBe(true);
      expect(lease.billsElectricity).toBe(false);
      expect(lease.billsWater).toBe(true);
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'LEASE_CREATED',
          propertyId: 'property-1',
        }),
      );
      expect((audit.record.mock.calls[0] as [unknown, { target: { type: string; label: string } }])[1].target).toEqual({
        type: 'LEASE',
        id: 'lease-1',
        label: 'Mina Santos · 108',
      });
    });

    it("keeps the body's utility billing over the property's defaults", async () => {
      readyUnit({});

      await service.createLease({ ...createBody, billsWater: false });

      const data = writtenLease(client.lease.create);
      expect(data.billsElectricity).toBe(true);
      expect(data.billsWater).toBe(false);
    });

    it('stores the client amount and a null breakdown for a fixed unit', async () => {
      readyUnit({ floorAreaSqm: dec('22.5'), property: { defaultRatePerSqm: dec(200) } });

      const lease = await service.createLease({ ...createBody, monthlyRent: 3900.25 });

      const data = writtenLease(client.lease.create);
      expect(data.monthlyRent.equals(dec('3900.25'))).toBe(true);
      expect(data.rentPricingBasis).toBe(PricingBasis.FIXED);
      expect(data.rentFloorAreaSqm).toBeNull();
      expect(data.rentRatePerSqm).toBeNull();
      expect(lease.monthlyRent.equals(dec('3900.25'))).toBe(true);
      expect(lease.rentPricingBasis).toBe(PricingBasis.FIXED);
      expect(lease.rentFloorAreaSqm).toBeNull();
      expect(lease.rentRatePerSqm).toBeNull();
    });

    it('stores 45.5 sqm at the property default of 650 as 29575 and ignores the body amount', async () => {
      readyUnit({
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: dec('45.5'),
        property: { defaultRatePerSqm: dec(650) },
      });

      const lease = await service.createLease({ ...createBody, monthlyRent: 1 });

      const data = writtenLease(client.lease.create);
      expect(data.monthlyRent.equals(dec(29575))).toBe(true);
      expect(data.rentFloorAreaSqm?.equals(dec('45.5'))).toBe(true);
      expect(data.rentRatePerSqm?.equals(dec(650))).toBe(true);
      expect(lease.monthlyRent.equals(dec(29575))).toBe(true);
      expect(lease.rentFloorAreaSqm).toBe(45.5);
      expect(lease.rentRatePerSqm).toBe(650);
    });

    it('stores the unit override instead of the property default', async () => {
      readyUnit({
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: dec(30),
        ratePerSqmOverride: dec(150),
        property: { defaultRatePerSqm: dec(200) },
      });

      await service.createLease({ ...createBody, monthlyRent: 1 });

      const data = writtenLease(client.lease.create);
      expect(data.monthlyRent.equals(dec(4500))).toBe(true);
      expect(data.rentRatePerSqm?.equals(dec(150))).toBe(true);
    });

    it('rounds 10.25 sqm at 10 half-up to 103', async () => {
      readyUnit({
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: dec('10.25'),
        ratePerSqmOverride: dec(10),
        property: { defaultRatePerSqm: dec(999) },
      });

      await service.createLease({ ...createBody, monthlyRent: 1 });

      expect(writtenLease(client.lease.create).monthlyRent.equals(dec(103))).toBe(true);
    });

    it.each([
      [{ floorAreaSqm: null, ratePerSqmOverride: dec(650) }, 'A per-sqm unit needs a floor area.'],
      [
        { floorAreaSqm: dec(25), ratePerSqmOverride: null },
        'A per-sqm unit needs a rate per sqm. Set the unit override or the property default.',
      ],
      [
        { floorAreaSqm: null, ratePerSqmOverride: null },
        'A per-sqm unit needs a floor area. A per-sqm unit needs a rate per sqm. Set the unit override or the property default.',
      ],
    ])('rejects a per-sqm lease when pricing is incomplete', async (unit, message) => {
      readyUnit({ pricingBasis: PricingBasis.PER_SQM, property: { defaultRatePerSqm: null }, ...unit });

      await expect(service.createLease(createBody)).rejects.toThrow(message);
      expect(client.lease.create).not.toHaveBeenCalled();
    });
  });

  describe('getLease', () => {
    const detail = {
      id: 'lease-1',
      startDate: new Date('2026-01-01'),
      endDate: new Date('2026-12-31'),
      monthlyRent: 8000,
      dueDay: 5,
      terminatedAt: null,
      notes: null,
      unitId: 'unit-1',
      residentId: 'resident-1',
      createdAt: new Date(),
      updatedAt: new Date(),
      resident: { id: 'resident-1', firstName: 'Mina', lastName: 'Santos' },
      unit: { id: 'unit-1', unitNo: 'B2', property: { id: 'property-1', name: 'Sunset Residences' } },
      bills: [],
    };

    it('returns a validated rent charge snapshot', async () => {
      client.lease.findFirst.mockResolvedValue({
        ...detail,
        rentCharges: [
          { name: 'Monthly Rent', billType: BillType.RENT, amount: 6500 },
          { name: 'Parking', billType: BillType.OTHER, description: 'Slot B2', amount: 1500 },
        ],
      });

      const lease = await service.getLease('lease-1');

      expect(lease.rentPricingBasis).toBe(PricingBasis.FIXED);
      expect(lease.rentFloorAreaSqm).toBeNull();
      expect(lease.rentRatePerSqm).toBeNull();
      expect(lease.rentCharges).toEqual([
        { name: 'Monthly Rent', billType: BillType.RENT, amount: 6500 },
        { name: 'Parking', billType: BillType.OTHER, description: 'Slot B2', amount: 1500 },
      ]);
    });

    it('degrades a malformed rent charge snapshot to null', async () => {
      client.lease.findFirst.mockResolvedValue({
        ...detail,
        rentCharges: [{ name: 'Monthly Rent', billType: BillType.RENT, amount: '6500' }],
      });

      await expect(service.getLease('lease-1')).resolves.toMatchObject({ rentCharges: null });
    });

    it('totals the confirmed payments on each bill, without listing them', async () => {
      const bill = { type: BillType.ELECTRICITY, chargeName: null, dueDate: new Date('2026-12-30'), paidAt: null, isDeposit: false };
      client.lease.findFirst.mockResolvedValue({
        ...detail,
        bills: [
          {
            ...bill,
            id: 'partial',
            amount: new Prisma.Decimal(16600),
            status: 'UNPAID',
            payments: [{ amount: new Prisma.Decimal(5000) }, { amount: new Prisma.Decimal('300.50') }],
          },
          { ...bill, id: 'unpaid', amount: new Prisma.Decimal(500), status: 'UNPAID', payments: [] },
        ],
      });

      const lease = await service.getLease('lease-1');

      expect(lease.bills.map((item) => [item.id, item.paidAmount.toFixed(2)])).toEqual([
        ['partial', '5300.50'],
        ['unpaid', '0.00'],
      ]);
      expect(lease.bills[0]).not.toHaveProperty('payments');
      const [query] = client.lease.findFirst.mock.calls.at(-1) as [unknown];
      expect(query).toHaveProperty('include.bills.select.payments', { where: { voidedAt: null }, select: { amount: true } });
    });
  });

  describe('updateLease', () => {
    const signed = {
      id: 'lease-1',
      startDate: new Date('2026-01-01'),
      endDate: new Date('2031-01-01'),
      terminatedAt: null,
      unitId: 'unit-1',
      unit: { propertyId: 'property-1' },
      monthlyRent: new Prisma.Decimal(29575),
      rentPricingBasis: PricingBasis.PER_SQM,
      rentFloorAreaSqm: new Prisma.Decimal('45.5'),
      rentRatePerSqm: new Prisma.Decimal(650),
      rentCharges: null,
      dueDay: 5,
      notes: null,
      residentId: 'resident-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    it('rejects a monthly rent change on a per-sqm lease', async () => {
      client.lease.findFirst.mockResolvedValue(signed);

      await expect(service.updateLease('lease-1', { monthlyRent: 100 })).rejects.toThrow(
        'Per-sqm rent is fixed at signing. Create a new lease to change it.',
      );
      expect(client.lease.update).not.toHaveBeenCalled();
    });

    it('still patches notes and the due day on a per-sqm lease', async () => {
      client.lease.findFirst.mockResolvedValue(signed);
      client.lease.update.mockImplementation(({ data }: { data: { notes?: string; dueDay?: number } }) => Promise.resolve({
        ...signed,
        notes: data.notes,
        dueDay: data.dueDay,
        resident: { id: 'resident-1', firstName: 'Mina', lastName: 'Santos' },
        unit: { id: 'unit-1', unitNo: '108', property: { id: 'property-1', name: 'Brickstone' } },
      }));

      const lease = await service.updateLease('lease-1', { notes: 'keep rent', dueDay: 7 });

      const data = writtenLease(client.lease.update);
      expect(data.notes).toBe('keep rent');
      expect(data.dueDay).toBe(7);
      expect(data.monthlyRent).toBeUndefined();
      expect(data.rentPricingBasis).toBeUndefined();
      expect(data.rentFloorAreaSqm).toBeUndefined();
      expect(data.rentRatePerSqm).toBeUndefined();
      expect(lease.monthlyRent.equals(new Prisma.Decimal(29575))).toBe(true);
      expect(lease.rentRatePerSqm).toBe(650);
    });

    it('still accepts a monthly rent change on a fixed lease', async () => {
      client.lease.findFirst.mockResolvedValue({
        ...signed,
        rentPricingBasis: PricingBasis.FIXED,
        monthlyRent: new Prisma.Decimal(4800),
        rentFloorAreaSqm: null,
        rentRatePerSqm: null,
      });
      client.lease.update.mockImplementation(({ data }: { data: Record<string, unknown> }) => Promise.resolve({
        ...signed,
        rentPricingBasis: PricingBasis.FIXED,
        rentFloorAreaSqm: null,
        rentRatePerSqm: null,
        ...data,
        resident: { id: 'resident-1', firstName: 'Mina', lastName: 'Santos' },
        unit: { id: 'unit-1', unitNo: '101', property: { id: 'property-1', name: 'Brickstone' } },
      }));

      const lease = await service.updateLease('lease-1', { monthlyRent: 5000 });

      expect(writtenLease(client.lease.update).monthlyRent).toBe(5000);
      expect(lease.monthlyRent).toBe(5000);
      expect(lease.rentFloorAreaSqm).toBeNull();
    });

    it('turns one utility off and back on, leaving the other setting alone', async () => {
      client.lease.findFirst.mockResolvedValue({ ...signed, billsElectricity: true, billsWater: true });
      client.lease.update.mockImplementation(({ data }: { data: Record<string, unknown> }) => Promise.resolve({
        ...signed,
        ...data,
        resident: { id: 'resident-1', firstName: 'Mina', lastName: 'Santos' },
        unit: { id: 'unit-1', unitNo: '108', property: { id: 'property-1', name: 'Brickstone' } },
      }));

      await service.updateLease('lease-1', { billsElectricity: false });
      await service.updateLease('lease-1', { billsElectricity: true });

      const [[off], [on]] = client.lease.update.mock.calls as [[{ data: WrittenLease }], [{ data: WrittenLease }]];
      expect(off.data.billsElectricity).toBe(false);
      expect(on.data.billsElectricity).toBe(true);
      expect(off.data.billsWater).toBeUndefined();
      expect(on.data.billsWater).toBeUndefined();
      expect(off.data.monthlyRent).toBeUndefined();
    });
  });

  describe('getAllLeases', () => {
    const listed = {
      ...terminatedLease(),
      depositLedger: { heldBalance: new Prisma.Decimal('15000') },
    };
    const listAs = async (viewer?: { canViewDeposits: boolean }) => {
      client.lease.findMany.mockResolvedValue([listed, { ...listed, depositLedger: null }]);
      client.lease.count.mockResolvedValue(2);
      const { data } = await service.getAllLeases({ page: 1, limit: 10 }, viewer);
      return data;
    };

    it('says what deposit each lease still holds', async () => {
      const rows = await listAs({ canViewDeposits: true });

      expect(rows.map((row) => row.heldDeposit)).toEqual(['15000.00', '0.00']);
      expect(rows[0]).not.toHaveProperty('depositLedger');
    });

    it('leaves the deposit out for a viewer who may not see payments', async () => {
      expect((await listAs({ canViewDeposits: false }))[0].heldDeposit).toBeNull();
      expect((await listAs())[0].heldDeposit).toBeNull();
    });

    it('shows what an ended or terminated lease still holds on the Not active view', async () => {
      const ended = { ...listed, terminatedAt: null, endDate: new Date('2025-06-30'), depositLedger: { heldBalance: new Prisma.Decimal('4500') } };
      client.lease.findMany.mockResolvedValue([listed, ended]);
      client.lease.count.mockResolvedValue(2);

      const { data } = await service.getAllLeases({ page: 1, limit: 10, active: false }, { canViewDeposits: true });

      expect(data.map((row) => [row.terminatedAt !== null, row.heldDeposit])).toEqual([
        [true, '15000.00'],
        [false, '4500.00'],
      ]);
      const [[args]] = client.lease.findMany.mock.calls as [[{ include: Record<string, unknown> }]];
      expect(args.include).toMatchObject({ depositLedger: { select: { heldBalance: true } } });
    });
  });

  describe('getMoveOutSummary', () => {
    it('counts the held deposit and what the unpaid bills still owe', async () => {
      client.lease.findFirst.mockResolvedValue({
        unit: { propertyId: 'property-1' },
        depositLedger: { heldBalance: new Prisma.Decimal('15000') },
        bills: [
          { amount: new Prisma.Decimal('9000'), payments: [{ amount: new Prisma.Decimal('4000') }] },
          { amount: new Prisma.Decimal('500.50'), payments: [] },
        ],
      });

      await expect(service.getMoveOutSummary('lease-1')).resolves.toEqual({
        heldDeposit: '15000.00',
        unpaidBills: { count: 2, balance: '5500.50' },
      });
      const [[{ select }]] = client.lease.findFirst.mock.calls as [[{ select: { bills: { where: unknown } } }]];
      expect(select.bills.where).toEqual({ status: 'UNPAID' });
    });

    it('is empty for a lease with no deposit and nothing owed', async () => {
      client.lease.findFirst.mockResolvedValue({ unit: { propertyId: 'property-1' }, depositLedger: null, bills: [] });

      await expect(service.getMoveOutSummary('lease-1')).resolves.toEqual({
        heldDeposit: '0.00',
        unpaidBills: { count: 0, balance: '0.00' },
      });
    });

    it('answers 404 for an unknown lease', async () => {
      client.lease.findFirst.mockResolvedValue(null);

      await expect(service.getMoveOutSummary('lease-x')).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('terminateLease', () => {
    const baseLease = {
      id: 'lease-1',
      startDate: new Date('2026-01-01'),
      endDate: new Date('2099-01-01'),
      terminatedAt: null,
      unitId: 'unit-1',
      unit: { propertyId: 'property-1' },
    };

    it('rejects a second termination', async () => {
      client.lease.findFirst.mockResolvedValue({ ...baseLease, terminatedAt: new Date() });

      await expect(service.terminateLease('lease-1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects terminating a lease that already ended', async () => {
      client.lease.findFirst.mockResolvedValue({ ...baseLease, endDate: new Date('2000-01-01') });

      await expect(service.terminateLease('lease-1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('still allows terminating a lease that ends today (@db.Date boundary)', async () => {
      client.lease.findFirst.mockResolvedValue({ ...baseLease, endDate: dateOnlyToday() });
      client.lease.update.mockResolvedValue(terminatedLease());

      await expect(service.terminateLease('lease-1')).resolves.toBeDefined();
    });

    it('sets terminatedAt on an active lease', async () => {
      client.lease.findFirst.mockResolvedValue(baseLease);
      client.lease.update.mockResolvedValue(terminatedLease());

      await service.terminateLease('lease-1');

      expect(client.lease.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'lease-1' }, data: { terminatedAt: expect.any(Date) as Date } }),
      );
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'LEASE_TERMINATED',
          propertyId: 'property-1',
        }),
      );
      expect((audit.record.mock.calls[0] as [unknown, { target: { type: string } }])[1].target.type).toBe('LEASE');
    });
  });
});

function terminatedLease(): Record<string, unknown> {
  return {
    id: 'lease-1',
    startDate: new Date('2026-01-01'),
    endDate: new Date('2099-01-01'),
    terminatedAt: new Date(),
    unitId: 'unit-1',
    resident: { firstName: 'Mina', lastName: 'Santos' },
    unit: { unitNo: '108', propertyId: 'property-1', property: { id: 'property-1', name: 'Brickstone' } },
  };
}
