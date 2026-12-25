import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, PricingBasis, Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { closeNameQueries } from '../../core/database/close-names.fixture';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { BillsService } from './bills.service';
import { CancelBillDTO } from './dto/cancel-bill.dto';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('BillsService', () => {
  const closeCandidates: { id: string; name: string; email: string | null }[] = [];
  const client = {
    ...closeNameQueries(() => closeCandidates),
    resident: { findFirst: jest.fn() },
    lease: { findFirst: jest.fn() },
    unitOwnership: { findFirst: jest.fn() },
    bill: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findUniqueOrThrow: jest.fn(),
      findFirstOrThrow: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      groupBy: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    payment: { count: jest.fn(), aggregate: jest.fn() },
    paymentSubmission: { count: jest.fn() },
    parkingPass: { findFirst: jest.fn() },
    auditEvent: { create: jest.fn() },
    kitEvent: { updateMany: jest.fn() },
    chargeItem: { findFirst: jest.fn() },
  };
  const storage = { publicUrl: jest.fn((key: string) => `/media/${key}`) };

  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new BillsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
    prisma as unknown as PrismaService,
    audit as never,
  );

  const amount = new Prisma.Decimal(100);

  it('narrows a calendar deep link to its exact bill for both rows and the count', async () => {
    client.bill.findMany.mockResolvedValue([]);
    client.bill.count.mockResolvedValue(0);
    await service.getAllBills({ page: 1, limit: 10, billId: 'bill-1' });
    expect(client.bill.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'bill-1' } }));
    expect(client.bill.count).toHaveBeenCalledWith({ where: { id: 'bill-1' } });
  });
  describe('search', () => {
    const labelTerm = (word: string, types: BillType[]) => [
      { chargeName: { contains: word, mode: 'insensitive' } },
      ...(types.length ? [{ chargeName: null, type: { in: types } }] : []),
    ];

    beforeEach(() => {
      client.bill.findMany.mockResolvedValue([]);
      client.bill.count.mockResolvedValue(0);
    });

    it('finds "Late fee" bills by charge name, not by lateness', async () => {
      await service.getAllBills({ page: 1, limit: 10, q: 'Late fees' });

      const where = (client.bill.findMany.mock.lastCall as [{ where: Prisma.BillWhereInput }])[0].where;
      expect(where).not.toHaveProperty('dueDate');
      // Only the default that leaves cancelled bills out, never UNPAID.
      expect(where.status).toEqual({ not: BillStatus.CANCELLED });
      const [late, fees] = ((where.AND as Prisma.BillWhereInput[])[0].AND as { OR: object[] }[]).map((term) => term.OR);
      expect(late).toEqual(expect.arrayContaining(labelTerm('late', [])));
      expect(fees).toEqual(expect.arrayContaining(labelTerm('fee', [])));
      expect(late).toEqual(expect.arrayContaining([{ notes: { contains: 'late', mode: 'insensitive' } }]));
    });

    it('matches a type label for bills with no charge name', async () => {
      await service.getAllBills({ page: 1, limit: 10, charge: 'parking pass' });

      const where = (client.bill.findMany.mock.lastCall as [{ where: Prisma.BillWhereInput }])[0].where;
      expect(where.AND).toEqual([
        { AND: [{ OR: labelTerm('parking', [BillType.PARKING_PASS]) }, { OR: labelTerm('pas', [BillType.PARKING_PASS]) }] },
      ]);
    });

    it('keeps the search beside the property filter instead of replacing its OR', async () => {
      await service.getAllBills({ page: 1, limit: 10, q: 'santos', propertyId: 'property-1' });

      const where = (client.bill.findMany.mock.lastCall as [{ where: Prisma.BillWhereInput }])[0].where;
      expect(where.OR).toEqual([
        { lease: { unit: { propertyId: 'property-1' } } },
        { ownership: { unit: { propertyId: 'property-1' } } },
      ]);
      expect(JSON.stringify(where.AND)).toContain('santos');
    });

    describe('with a misspelled word', () => {
      /** The clause that only the close tier has, or null when the search ran one tier. */
      const closeClause = async (q: string) => {
        client.bill.findMany.mockClear();
        client.bill.count.mockResolvedValue(1);
        await service.getAllBills({ page: 1, limit: 10, q });
        const [, close] = client.bill.findMany.mock.calls as [{ where: Prisma.BillWhereInput }][];
        return close ? JSON.stringify(close[0].where.AND) : null;
      };

      afterEach(() => {
        closeCandidates.length = 0;
        client.bill.groupBy.mockResolvedValue([]);
        client.resident.findFirst.mockReset();
      });

      it('adds the bills of tenants a likely typo away', async () => {
        closeCandidates.push({ id: 'resident-1', name: 'Maria Pasiliao', email: null });

        expect(await closeClause('pasilao')).toContain('{"residentId":{"in":["resident-1"]}}');
      });

      it('tries the word as a label only when no tenant has a name like it', async () => {
        client.bill.groupBy.mockResolvedValue([{ chargeName: 'Aircon cleaning' }, { chargeName: 'Late fee' }]);
        expect(await closeClause('claening')).toContain('{"chargeName":{"in":["Aircon cleaning"]}}');
        expect(await closeClause('watr')).toContain('{"chargeName":null,"type":{"in":["WATER"]}}');

        client.resident.findFirst.mockResolvedValue({ id: 'resident-walter' });
        expect(await closeClause('walter')).toBeNull();
      });

      it("does not take a bill type's name for a misspelled tenant", async () => {
        closeCandidates.push({ id: 'resident-renz', name: 'Renz Lim', email: null });

        expect(await closeClause('rent')).toBeNull();
      });
    });
  });

  /** Where a bill sits: the property checks read it through its lease. */
  const billLease = { unit: { propertyId: 'property-1', property: { id: 'property-1', name: 'Brickstone' } } };
  const paidBill = { id: 'bill-1', status: BillStatus.PAID, amount, payments: [], lease: billLease };
  const partiallyPaidBill = {
    id: 'bill-1',
    status: BillStatus.UNPAID,
    amount,
    payments: [{ amount: new Prisma.Decimal(40) }],
    lease: billLease,
  };
  const paymentRow = {
    id: 'pay-1',
    amount: new Prisma.Decimal(40),
    paidOn: new Date('2026-07-01'),
    method: 'CASH',
    referenceNo: null,
    notes: 'Office collection',
    receiptKey: null,
    source: 'STAFF',
    voidedAt: null,
    voidReason: null,
    createdByUserId: 'user-1',
    billId: 'bill-1',
    submissionId: null,
    createdAt: new Date(),
  };

  beforeEach(() => jest.clearAllMocks());

  /** A bill row as the database returns it now, with the resident column bills gained. */
  const listRow = {
    id: 'bill-1',
    type: 'RENT',
    amount,
    dueDate: new Date('2026-11-05'),
    status: BillStatus.UNPAID,
    paidAt: null,
    notes: null,
    utilityDetail: null,
    billingPeriod: new Date('2026-11-01'),
    chargeName: null,
    sourceRentBillId: null,
    cancelledAt: null,
    cancellationReason: null,
    cancelledByUserId: null,
    cancelledByName: null,
    organizationId: 'org-1',
    residentId: 'resident-1',
    leaseId: 'lease-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    payments: [],
    lease: {
      id: 'lease-1',
      resident: { id: 'resident-1', firstName: 'Maria', lastName: 'Santos' },
      unit: { id: 'unit-1', unitNo: '102', property: { id: 'property-1', name: 'Brickstone' } },
    },
  };
  const STAFF_BILL_KEYS = [
    'amount', 'balance', 'billingPeriod', 'cancellationReason', 'cancelledAt', 'cancelledByName', 'chargeName', 'createdAt', 'dueDate', 'id', 'label', 'lease', 'leaseId',
    'notes', 'organizationId', 'paidAmount', 'paidAt', 'sourceRentBillId', 'status', 'type', 'updatedAt', 'utilityDetail',
  ];

  describe('staff bill response shape', () => {
    it('keeps GET /bills rows to the billing fields, without the resident or who cancelled it by id', async () => {
      client.bill.findMany.mockResolvedValue([listRow]);
      client.bill.count.mockResolvedValue(1);

      const page = await service.getAllBills({ page: 1, limit: 10 });

      expect(Object.keys(page.data[0]).sort()).toEqual(STAFF_BILL_KEYS);
    });

    it('keeps GET /bills/:id to the fields it had before', async () => {
      client.bill.findFirst.mockResolvedValue({
        ...listRow,
        lease: { ...listRow.lease, monthlyRent: amount, rentPricingBasis: PricingBasis.FIXED, rentFloorAreaSqm: null, rentRatePerSqm: null },
      });

      const detail = await service.getBill('bill-1');

      expect(Object.keys(detail).sort()).toEqual([...STAFF_BILL_KEYS, 'payments'].sort());
    });
  });

  describe('createBill', () => {
    const leaseWith = (billing: { billsElectricity: boolean; billsWater: boolean }) => ({
      id: 'lease-1',
      residentId: 'resident-1',
      unit: { propertyId: 'property-1' },
      ...billing,
    });

    it("refuses an electricity bill on a lease where Leaseting doesn't bill electricity", async () => {
      client.lease.findFirst.mockResolvedValue(leaseWith({ billsElectricity: false, billsWater: true }));

      await expect(
        service.createBill('lease-1', { type: BillType.ELECTRICITY, amount: 900, dueDate: '2026-11-05' }),
      ).rejects.toThrow("Leaseting doesn't bill electricity on this lease. Turn it on under the lease's utility billing first.");
      expect(client.bill.create).not.toHaveBeenCalled();
    });

    it('still raises the utilities the lease bills, and every other charge', async () => {
      client.lease.findFirst.mockResolvedValue(leaseWith({ billsElectricity: false, billsWater: true }));
      client.bill.create.mockResolvedValue(listRow);

      await service.createBill('lease-1', { type: BillType.WATER, amount: 245, dueDate: '2026-11-05' });
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'BILL_CREATED',
          propertyId: 'property-1',
        }),
      );
      expect((audit.record.mock.calls[0] as [unknown, { target: { type: string } }])[1].target.type).toBe('BILL');
      await service.createBill('lease-1', { type: BillType.INTERNET, amount: 1200, dueDate: '2026-11-05' });

      expect(client.bill.create).toHaveBeenCalledTimes(2);
      expect(client.bill.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ residentId: 'resident-1', leaseId: 'lease-1' }) as object }),
      );
    });

    it("names a bill picked from a charge item after it and takes the item's type", async () => {
      client.lease.findFirst.mockResolvedValue(leaseWith({ billsElectricity: true, billsWater: true }));
      client.chargeItem.findFirst.mockResolvedValue({ name: 'Key Deposit', billType: BillType.OTHER, isArchived: false, systemKey: null });
      client.bill.create.mockResolvedValue(listRow);

      await service.createBill('lease-1', {
        type: BillType.INTERNET,
        chargeItemId: 'item-1',
        amount: 1000,
        dueDate: '2026-11-05',
      });

      expect(client.bill.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ type: BillType.OTHER, chargeName: 'Key Deposit' }) as object }),
      );
    });

    it('refuses a system charge item on a bill raised by hand', async () => {
      client.lease.findFirst.mockResolvedValue(leaseWith({ billsElectricity: true, billsWater: true }));
      client.chargeItem.findFirst.mockResolvedValue({
        name: 'Late fee',
        billType: BillType.OTHER,
        isArchived: false,
        systemKey: 'LATE_FEE',
      });

      await expect(
        service.createBill('lease-1', { type: BillType.OTHER, chargeItemId: 'item-1', amount: 500, dueDate: '2026-11-05' }),
      ).rejects.toThrow('Late fee is added by late fees when rent is overdue. Pick another charge.');
      expect(client.bill.create).not.toHaveBeenCalled();
    });
  });

  describe('createOwnershipBill', () => {
    const ownershipWith = (billing: { billsElectricity: boolean; billsWater: boolean }) => ({
      id: 'ownership-1',
      residentId: 'owner-1',
      unit: { propertyId: 'property-1' },
      ...billing,
    });
    const ownerRow = {
      ...listRow,
      type: BillType.ASSOCIATION_DUES,
      residentId: 'owner-1',
      leaseId: null,
      ownershipId: 'ownership-1',
      lease: null,
      ownership: {
        id: 'ownership-1',
        resident: { id: 'owner-1', firstName: 'Elena', lastName: 'Cruz' },
        unit: { id: 'unit-301', unitNo: '301', property: { id: 'property-1', name: 'Mariposa' } },
      },
    };

    it('writes the owner as the sole billing source', async () => {
      client.unitOwnership.findFirst.mockResolvedValue(
        ownershipWith({ billsElectricity: true, billsWater: true }),
      );
      client.bill.create.mockResolvedValue(ownerRow);

      const created = await service.createOwnershipBill('ownership-1', {
        type: BillType.ASSOCIATION_DUES,
        amount: 2500,
        dueDate: '2026-11-10',
      });

      expect(client.bill.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            residentId: 'owner-1',
            leaseId: null,
            ownershipId: 'ownership-1',
          }) as object,
        }),
      );
      expect(created).toMatchObject({
        lease: null,
        ownershipId: 'ownership-1',
        ownership: { id: 'ownership-1' },
      });
    });

    it('refuses a utility disabled on the ownership', async () => {
      client.unitOwnership.findFirst.mockResolvedValue(
        ownershipWith({ billsElectricity: false, billsWater: true }),
      );

      await expect(
        service.createOwnershipBill('ownership-1', {
          type: BillType.ELECTRICITY,
          amount: 900,
          dueDate: '2026-11-10',
        }),
      ).rejects.toThrow("Leaseting doesn't bill electricity on this ownership");
      expect(client.bill.create).not.toHaveBeenCalled();
    });
  });

  describe('updateBill', () => {
    it('rejects edits to paid bills', async () => {
      client.bill.findFirst.mockResolvedValue(paidBill);

      await expect(service.updateBill('bill-1', { amount: 100 })).rejects.toBeInstanceOf(ConflictException);
    });

    const unpaidOn = (type: BillType) => ({
      ...listRow,
      type,
      lease: { billsElectricity: false, billsWater: true, unit: { propertyId: 'property-1' } },
    });

    it("refuses turning a bill into electricity on a lease where Leaseting doesn't bill it", async () => {
      client.bill.findFirst.mockResolvedValue(unpaidOn(BillType.OTHER));

      await expect(service.updateBill('bill-1', { type: BillType.ELECTRICITY })).rejects.toBeInstanceOf(ConflictException);
      expect(client.bill.update).not.toHaveBeenCalled();
    });

    it('keeps an electricity bill raised before the setting was turned off editable', async () => {
      client.bill.findFirst.mockResolvedValue(unpaidOn(BillType.ELECTRICITY));
      client.bill.update.mockResolvedValue({ ...listRow, type: BillType.ELECTRICITY });

      await service.updateBill('bill-1', { notes: 'Reading confirmed' });

      expect(client.bill.update).toHaveBeenCalled();
    });

    it('re-stores the breakdown for an edited reading, keeping the tax basis the bill was billed with', async () => {
      client.bill.findFirst.mockResolvedValue({
        ...unpaidOn(BillType.WATER),
        utilityDetail: { taxBasis: 'ADMIN_FEE', vatRate: '0.12' },
      });
      client.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(0) } });
      client.bill.findFirstOrThrow.mockResolvedValue({
        ...listRow,
        type: BillType.WATER,
        amount: new Prisma.Decimal('1010.10'),
        residentId: 'resident-1',
      });
      client.bill.update.mockResolvedValue({ ...listRow, type: BillType.WATER });

      await service.updateBill('bill-1', {
        utilityDetail: {
          periodFrom: '2026-10-01',
          periodTo: '2026-10-31',
          previousReading: 520,
          presentReading: 590,
          multiplier: 13,
          adminFeeRate: 0.1,
          vatRate: 0.12,
          whtRate: 0.02,
        },
      });

      const [[{ data }]] = client.bill.update.mock.calls as [[{ data: { amount: Prisma.Decimal; utilityDetail: Record<string, string> } }]];
      expect(data.amount.toFixed(2)).toBe('1010.10');
      expect(data.utilityDetail).toMatchObject({ taxBasis: 'ADMIN_FEE', subtotal: '910.00', adminFee: '91.00', vat: '10.92', wht: '1.82' });
    });

    it('refuses an amount below what has already been paid', async () => {
      client.bill.findFirst.mockResolvedValue(listRow);
      client.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(60) } });

      await expect(service.updateBill('bill-1', { amount: 50 })).rejects.toThrow('60.00');
      expect(client.bill.update).not.toHaveBeenCalled();
    });

    it('settles the bill when the new amount equals what has been paid', async () => {
      client.bill.findFirst.mockResolvedValue(listRow);
      client.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(40) } });
      client.bill.update.mockImplementation(({ data }: { data: { amount?: Prisma.Decimal | number; status?: BillStatus } }) =>
        Promise.resolve({
          ...listRow,
          ...data,
          amount: data.amount === undefined ? listRow.amount : new Prisma.Decimal(data.amount),
          payments: listRow.payments,
        }),
      );
      client.bill.findFirstOrThrow.mockResolvedValue({
        ...listRow,
        amount: new Prisma.Decimal(40),
        type: BillType.RENT,
        residentId: 'resident-1',
      });
      client.bill.count.mockResolvedValue(0);

      await service.updateBill('bill-1', { amount: 40 });

      expect(client.bill.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: BillStatus.PAID }) as object,
        }),
      );
    });
  });

  describe('cancelBill', () => {
    const actor = { id: 'user-1', name: 'Ada Admin', email: 'ada@example.com' };
    const cancelRow = {
      id: 'bill-1',
      organizationId: 'org-1',
      type: BillType.RENT,
      chargeName: null,
      amount,
      dueDate: new Date('2026-11-05'),
      status: BillStatus.UNPAID,
      sourceRentBillId: null,
      lateFeeBill: null,
      parkingPassId: null,
      billingPeriod: new Date('2026-11-01'),
      resident: { firstName: 'Maria', lastName: 'Santos' },
      lease: { unit: { unitNo: '102', propertyId: 'property-1' } },
      ownership: null,
      _count: { payments: 0 },
    };
    const cancel = (row: Record<string, unknown> = {}, pendingProofs = 0) => {
      client.bill.findFirst.mockResolvedValue({ id: 'bill-1', lease: billLease });
      client.bill.findUniqueOrThrow.mockResolvedValue({ ...cancelRow, ...row });
      client.paymentSubmission.count.mockResolvedValue(pendingProofs);
      client.bill.updateMany.mockResolvedValue({ count: 1 });
      client.bill.findFirstOrThrow.mockResolvedValue({
        ...listRow,
        status: BillStatus.CANCELLED,
        cancelledAt: new Date('2026-11-02T02:00:00Z'),
        cancellationReason: 'Billed the wrong unit',
        cancelledByUserId: 'user-1',
        cancelledByName: 'Ada Admin',
      });
      return service.cancelBill('bill-1', { reason: '  Billed the wrong unit ' }, actor);
    };

    it('keeps the bill on record as cancelled, with the reason, who, and when', async () => {
      const cancelled = await cancel();

      const [[update]] = client.bill.updateMany.mock.calls as [[{ where: object; data: Record<string, unknown> }]];
      expect(update.where).toEqual({ id: 'bill-1', status: BillStatus.UNPAID });
      expect(update.data).toMatchObject({
        status: BillStatus.CANCELLED,
        cancellationReason: 'Billed the wrong unit',
        cancelledByUserId: 'user-1',
        cancelledByName: 'Ada Admin',
      });
      expect(update.data.cancelledAt).toBeInstanceOf(Date);
      expect(cancelled).toMatchObject({
        status: BillStatus.CANCELLED,
        cancellationReason: 'Billed the wrong unit',
        cancelledByName: 'Ada Admin',
      });
      expect(cancelled.balance.toFixed(2)).toBe('0.00');
      expect(cancelled).not.toHaveProperty('cancelledByUserId');
    });

    it('names parking pass billing on a bill it cancelled itself, and nobody on an unpaid one', async () => {
      client.bill.findMany.mockResolvedValue([
        { ...listRow, status: BillStatus.CANCELLED, cancelledAt: new Date(), cancellationReason: 'This month was paid at the counter.' },
        listRow,
      ]);
      client.bill.count.mockResolvedValue(2);

      const { data } = await service.getAllBills({ page: 1, limit: 10 });

      expect(data.map((bill) => bill.cancelledByName)).toEqual(['Parking pass billing', null]);
    });

    it('records the tenant, unit, due date, and reason in the audit log', async () => {
      await cancel();

      const [[{ data }]] = client.auditEvent.create.mock.calls as [[{ data: Record<string, unknown> }]];
      expect(data).toMatchObject({
        action: 'BILL_CANCELLED',
        actorUserId: 'user-1',
        propertyId: 'property-1',
        after: {
          status: 'Cancelled',
          tenant: 'Maria Santos',
          unit: '102',
          dueDate: '2026-11-05',
          reason: 'Billed the wrong unit',
        },
      });
    });

    it.each([
      ['a paid bill', { status: BillStatus.PAID }, 'Cannot cancel a paid bill'],
      ['a bill already cancelled', { status: BillStatus.CANCELLED }, 'already cancelled'],
      ['a bill with payment history', { _count: { payments: 1 } }, 'payment history'],
      ['a posted late fee', { sourceRentBillId: 'rent-1' }, 'This late fee bill cannot be cancelled'],
      ['rent that has a late fee', { lateFeeBill: { id: 'fee-1' } }, 'This rent bill has a late fee'],
    ])('refuses %s', async (_name, row, message) => {
      const refusal = cancel(row);
      await expect(refusal).rejects.toBeInstanceOf(ConflictException);
      await expect(refusal).rejects.toThrow(message);
      expect(client.bill.updateMany).not.toHaveBeenCalled();
    });

    it('refuses a bill whose Residence Care proof awaits review', async () => {
      await expect(cancel({}, 1)).rejects.toThrow('awaiting review');
      expect(client.bill.updateMany).not.toHaveBeenCalled();
    });

    it('requires a reason', async () => {
      const errorsFor = async (body: object) =>
        (await validate(plainToInstance(CancelBillDTO, body))).map((error) => error.property);

      expect(await errorsFor({})).toEqual(['reason']);
      expect(await errorsFor({ reason: '   ' })).toEqual(['reason']);
      expect(await errorsFor({ reason: 'Billed twice' })).toEqual([]);
      await expect(service.cancelBill('bill-1', { reason: '  ' }, actor)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses any edit to a cancelled bill', async () => {
      client.bill.findFirst.mockResolvedValue({ ...listRow, status: BillStatus.CANCELLED });

      await expect(service.updateBill('bill-1', { notes: 'x' })).rejects.toBeInstanceOf(ConflictException);
      expect(client.bill.update).not.toHaveBeenCalled();
    });

    it('lists cancelled bills only when asked for them or opened by id', async () => {
      client.bill.findMany.mockResolvedValue([]);
      client.bill.count.mockResolvedValue(0);
      const whereFor = async (query: object) => {
        await service.getAllBills({ page: 1, limit: 10, ...query });
        return (client.bill.findMany.mock.lastCall as [{ where: Prisma.BillWhereInput }])[0].where.status;
      };

      expect(await whereFor({})).toEqual({ not: BillStatus.CANCELLED });
      expect(await whereFor({ status: BillStatus.CANCELLED })).toBe(BillStatus.CANCELLED);
      expect(await whereFor({ billId: 'bill-1' })).toBeUndefined();
    });
  });

  describe('createBill', () => {
    it('throws NotFound when the lease does not exist', async () => {
      client.lease.findFirst.mockResolvedValue(null);

      await expect(
        service.createBill('missing', { type: 'RENT', amount: 100, dueDate: '2026-08-01' } as never),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('payment totals', () => {
    it('exposes paidAmount and balance on list items', async () => {
      client.bill.findFirst.mockResolvedValue({ ...partiallyPaidBill, lease: billLease, payments: [paymentRow] });

      const detail = await service.getBill('bill-1');

      expect(detail.paidAmount.toNumber()).toBe(40);
      expect(detail.balance.toNumber()).toBe(60);
    });

    it('treats legacy paid bills without payments as settled', async () => {
      client.bill.findFirst.mockResolvedValue({ ...paidBill, lease: billLease, payments: [] });

      const detail = await service.getBill('bill-1');

      expect(detail.paidAmount.toNumber()).toBe(0);
      expect(detail.balance.toNumber()).toBe(0);
    });

    it('returns the signed rent snapshot and does not reprice the bill', async () => {
      client.bill.findFirst.mockResolvedValue({
        id: 'bill-1',
        status: BillStatus.UNPAID,
        amount: new Prisma.Decimal(5000),
        payments: [],
        lease: {
          id: 'lease-1',
          monthlyRent: new Prisma.Decimal(5000),
          rentPricingBasis: PricingBasis.PER_SQM,
          rentFloorAreaSqm: new Prisma.Decimal(25),
          rentRatePerSqm: new Prisma.Decimal(200),
          resident: { id: 'resident-1', firstName: 'Ana', lastName: 'Reyes' },
          unit: { id: 'unit-1', unitNo: '104', property: { id: 'property-1', name: 'Brickstone' } },
        },
      });

      const detail = await service.getBill('bill-1');

      expect(detail.amount.toNumber()).toBe(5000);
      expect(detail.lease?.monthlyRent.toNumber()).toBe(5000);
      expect(detail.lease?.rentPricingBasis).toBe(PricingBasis.PER_SQM);
      expect(detail.lease?.rentFloorAreaSqm).toBe(25);
      expect(detail.lease?.rentRatePerSqm).toBe(200);
    });
  });
});
