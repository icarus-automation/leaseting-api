import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { BillStatus, Prisma, PropertyMode } from '@prisma/client';

import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { resolveUnitDisplay } from '../properties/unit-status.util';
import { OwnershipsService } from './ownerships.service';

describe('OwnershipsService', () => {
  const db = {
    unit: { findFirst: jest.fn() },
    unitOwnership: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
    resident: { findFirst: jest.fn() },
    bill: { findMany: jest.fn() },
    $executeRaw: jest.fn(),
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: typeof db) => Promise<unknown>) => fn(db)),
  };

  const service = new OwnershipsService(
    { client: db, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
    propertyScopeServiceFor(),
  );

  const condoUnit = {
    propertyId: 'prop-1',
    property: {
      mode: PropertyMode.CONDO,
      billsElectricityByDefault: true,
      billsWaterByDefault: false,
    },
  };

  const resident = { id: 'resident-1', firstName: 'Elena', lastName: 'Cruz' };
  const buyer = { id: 'resident-2', firstName: 'Miguel', lastName: 'Santos' };
  const start = new Date('2024-06-01T00:00:00.000Z');
  const transfer = new Date('2026-11-02T00:00:00.000Z');

  function row(overrides: Record<string, unknown> = {}) {
    return {
      id: 'own-1',
      organizationId: 'org-1',
      unitId: 'unit-1',
      residentId: resident.id,
      startDate: start,
      endDate: null as Date | null,
      price: null,
      note: null,
      billsElectricity: true,
      billsWater: false,
      createdAt: start,
      updatedAt: start,
      resident,
      ...overrides,
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    db.resident.findFirst.mockResolvedValue({ id: resident.id });
    db.bill.findMany.mockResolvedValue([]);
  });

  describe('sellUnit', () => {
    const body = { residentId: resident.id, startDate: '2024-06-01' };

    it('rejects a sale on a rental unit', async () => {
      db.unit.findFirst.mockResolvedValue({
        ...condoUnit,
        property: { ...condoUnit.property, mode: PropertyMode.RENTAL },
      });

      await expect(service.sellUnit('unit-1', body)).rejects.toThrow('A rental unit cannot be sold');
      expect(db.unitOwnership.create).not.toHaveBeenCalled();
    });

    it('copies omitted utility flags from the property, and a body flag wins', async () => {
      db.unit.findFirst.mockResolvedValue(condoUnit);
      db.unitOwnership.findFirst.mockResolvedValue(null);
      db.unitOwnership.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(row({ ...data, resident })),
      );

      await service.sellUnit('unit-1', body);
      expect(db.unitOwnership.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ billsElectricity: true, billsWater: false }) as unknown,
        }),
      );

      await service.sellUnit('unit-1', { ...body, billsWater: true });
      expect(db.unitOwnership.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ billsElectricity: true, billsWater: true }) as unknown,
        }),
      );
    });

    it('rejects a second open ownership', async () => {
      db.unit.findFirst.mockResolvedValue(condoUnit);
      db.unitOwnership.findFirst.mockResolvedValue(row({ residentId: 'someone-else' }));

      await expect(service.sellUnit('unit-1', body)).rejects.toThrow('Unit already has an owner');
      expect(db.unitOwnership.create).not.toHaveBeenCalled();
    });

    it('returns the stored row when the same resident and start date are sent again', async () => {
      db.unit.findFirst.mockResolvedValue(condoUnit);
      db.unitOwnership.findFirst.mockResolvedValue(row({ price: new Prisma.Decimal(4200000), note: 'kept' }));

      const result = await service.sellUnit('unit-1', { ...body, price: 1, note: 'ignored' });

      expect(result.id).toBe('own-1');
      expect(result.note).toBe('kept');
      expect(db.unitOwnership.create).not.toHaveBeenCalled();
    });

    it('maps a partial-index collision to the same conflict unless the stored row is the retry', async () => {
      db.unit.findFirst.mockResolvedValue(condoUnit);
      db.unitOwnership.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(row({ residentId: 'someone-else' }));
      db.unitOwnership.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: 'test' }),
      );

      await expect(service.sellUnit('unit-1', body)).rejects.toBeInstanceOf(ConflictException);

      db.unitOwnership.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce(row());
      const stored = await service.sellUnit('unit-1', body);
      expect(stored.id).toBe('own-1');
    });
  });

  describe('resellUnit', () => {
    const body = { residentId: buyer.id, transferDate: '2026-11-02' };

    function readyCondo(): void {
      db.unit.findFirst.mockResolvedValue(condoUnit);
      db.resident.findFirst.mockResolvedValue({ id: buyer.id });
    }

    it('closes the current ownership and opens the next one on the transfer date, and the unit stays sold', async () => {
      readyCondo();
      db.unitOwnership.findFirst.mockResolvedValueOnce(row()).mockResolvedValueOnce(null);
      db.unitOwnership.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(row({ id: 'own-2', residentId: buyer.id, resident: buyer, ...data })),
      );

      const result = await service.resellUnit('unit-1', body);

      expect(db.unitOwnership.update).toHaveBeenCalledWith({
        where: { id: 'own-1' },
        data: { endDate: transfer },
      });
      expect(db.unitOwnership.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            residentId: buyer.id,
            startDate: transfer,
            endDate: null,
          }) as unknown,
        }),
      );
      expect(result.closedOwnershipId).toBe('own-1');
      expect(result.ownership.endDate).toBeNull();
      expect(
        resolveUnitDisplay(PropertyMode.CONDO, [{ bills: [{ id: 'lease-bill' }] }], { id: result.ownership.id }),
      ).toEqual({ status: 'SOLD', hasOverdueBills: false });
    });

    it('warns about unpaid bills and still inserts the resale', async () => {
      readyCondo();
      db.unitOwnership.findFirst.mockResolvedValueOnce(row()).mockResolvedValueOnce(null);
      db.bill.findMany.mockResolvedValue([
        { amount: new Prisma.Decimal('1500.50'), payments: [] },
        { amount: new Prisma.Decimal(20), payments: [] },
      ]);
      db.unitOwnership.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(row({ id: 'own-2', residentId: buyer.id, resident: buyer, ...data })),
      );

      const result = await service.resellUnit('unit-1', body);

      expect(db.bill.findMany).toHaveBeenCalledWith({
        where: { residentId: resident.id, status: BillStatus.UNPAID },
        select: { amount: true, payments: { where: { voidedAt: null }, select: { amount: true } } },
      });
      expect(result.warning).toEqual({
        residentId: resident.id,
        unpaidBillCount: 2,
        outstandingBalance: '1520.50',
      });
      expect(db.unitOwnership.create).toHaveBeenCalledTimes(1);
    });

    it('warns about what is still owed after partial payments, not the full bill amounts', async () => {
      readyCondo();
      db.unitOwnership.findFirst.mockResolvedValueOnce(row()).mockResolvedValueOnce(null);
      db.bill.findMany.mockResolvedValue([
        { amount: new Prisma.Decimal('10000.00'), payments: [{ amount: new Prisma.Decimal('6000.00') }] },
      ]);
      db.unitOwnership.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(row({ id: 'own-2', residentId: buyer.id, resident: buyer, ...data })),
      );

      const result = await service.resellUnit('unit-1', body);

      expect(result.warning).toEqual({
        residentId: resident.id,
        unpaidBillCount: 1,
        outstandingBalance: '4000.00',
      });
    });

    it('returns the stored pair when the same resident and transfer date are sent again', async () => {
      readyCondo();
      db.unitOwnership.findFirst
        .mockResolvedValueOnce(row({ id: 'own-2', residentId: buyer.id, startDate: transfer, resident: buyer }))
        .mockResolvedValueOnce(row({ id: 'own-1', endDate: transfer, residentId: resident.id }));

      const result = await service.resellUnit('unit-1', body);

      expect(result.ownership.id).toBe('own-2');
      expect(result.closedOwnershipId).toBe('own-1');
      expect(db.unitOwnership.create).not.toHaveBeenCalled();
      expect(db.unitOwnership.update).not.toHaveBeenCalled();
    });

    it('rejects a transfer before the open ownership started', async () => {
      readyCondo();
      db.unitOwnership.findFirst.mockResolvedValueOnce(row({ startDate: transfer })).mockResolvedValueOnce(null);

      await expect(service.resellUnit('unit-1', { ...body, transferDate: '2024-06-01' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(db.unitOwnership.update).not.toHaveBeenCalled();
    });

    it('rejects a resale when the unit has no owner', async () => {
      readyCondo();
      db.unitOwnership.findFirst.mockResolvedValue(null);

      await expect(service.resellUnit('unit-1', body)).rejects.toThrow('Unit has no owner to resell');
      expect(db.unitOwnership.create).not.toHaveBeenCalled();
    });

    it('rejects a resale on a rental unit', async () => {
      db.unit.findFirst.mockResolvedValue({
        ...condoUnit,
        property: { ...condoUnit.property, mode: PropertyMode.RENTAL },
      });

      await expect(service.resellUnit('unit-1', body)).rejects.toThrow('A rental unit cannot be sold');
    });
  });

  describe('updateUnitOwnership', () => {
    it('edits price, note, and the utility flags only', async () => {
      db.unitOwnership.findFirst.mockResolvedValue({ ...row(), unit: { propertyId: 'prop-1' } });
      db.unitOwnership.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
        Promise.resolve(row({ ...data, resident })),
      );

      await service.updateUnitOwnership('own-1', { price: 100, note: 'cash', billsWater: true });

      const update = (db.unitOwnership.update.mock.calls as [[{ data: Record<string, unknown> }]])[0][0];
      expect(update.data.price).toEqual(new Prisma.Decimal(100));
      expect(update.data.note).toBe('cash');
      expect(update.data.billsWater).toBe(true);
      expect(update.data.billsElectricity).toBeUndefined();
      expect(update.data).not.toHaveProperty('startDate');
      expect(update.data).not.toHaveProperty('residentId');
    });

    it('404s when the ownership is missing', async () => {
      db.unitOwnership.findFirst.mockResolvedValue(null);

      await expect(service.updateUnitOwnership('missing', { note: 'x' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
