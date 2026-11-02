import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { BillStatus, PaymentSource, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { PaymentsService } from './payments.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('PaymentsService', () => {
  const tx = {
    $executeRaw: jest.fn(),
    payment: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn(), aggregate: jest.fn() },
    bill: { update: jest.fn(), findFirstOrThrow: jest.fn(), count: jest.fn() },
    kitEvent: { updateMany: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)) };
  const client = {
    bill: { findFirst: jest.fn() },
    payment: { findFirst: jest.fn(), findMany: jest.fn() },
  };
  const storage = {
    uploadObject: jest.fn(),
    deleteObject: jest.fn(),
  };

  const service = new PaymentsService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
  );

  const bill = () => ({
    id: 'bill-1',
    status: BillStatus.UNPAID,
    amount: new Prisma.Decimal(100),
    residentId: 'resident-1',
    leaseId: 'lease-1',
    lease: { unit: { propertyId: 'property-1' } },
  });
  const payment = {
    id: 'pay-1',
    amount: new Prisma.Decimal(60),
    paidOn: new Date('2026-07-01'),
    method: 'CASH',
    referenceNo: null,
    notes: 'Office collection',
    receiptKey: null,
    source: PaymentSource.STAFF,
    voidedAt: null,
    voidReason: null,
    createdByUserId: 'user-1',
    billId: 'bill-1',
    submissionId: null,
    createdAt: new Date(),
    bill: { lease: { unit: { propertyId: 'property-1' } } },
  };

  const sumOf = (value: number) => ({ _sum: { amount: new Prisma.Decimal(value) } });

  beforeEach(() => jest.clearAllMocks());

  it('locks bills by text id, not uuid', () => {
    const source = readFileSync(join(__dirname, 'payments.service.ts'), 'utf8');
    expect(source).toContain('WHERE id = ${billId} FOR UPDATE');
    expect(source).not.toMatch(/::uuid/);
  });

  describe('recordPayment', () => {
    const body = { amount: 60, paidOn: '2026-07-01', method: 'CASH', notes: 'Office collection' } as never;

    it('requires a collection memo', async () => {
      await expect(
        service.recordPayment('bill-1', { ...(body as object), notes: '   ' } as never, 'user-1'),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(client.bill.findFirst).not.toHaveBeenCalled();
    });

    it('throws NotFound for a missing bill', async () => {
      client.bill.findFirst.mockResolvedValue(null);

      await expect(service.recordPayment('missing', body, 'user-1')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects payments on settled bills', async () => {
      client.bill.findFirst.mockResolvedValue({ ...bill(), status: BillStatus.PAID });

      await expect(service.recordPayment('bill-1', body, 'user-1')).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects overpayment beyond the open balance', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.aggregate.mockResolvedValue(sumOf(50));

      await expect(service.recordPayment('bill-1', body, 'user-1')).rejects.toBeInstanceOf(ConflictException);
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('flips the bill to PAID when payments cover the amount', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.aggregate.mockResolvedValueOnce(sumOf(40)).mockResolvedValueOnce(sumOf(100));
      tx.payment.create.mockResolvedValue(payment);
      tx.bill.findFirstOrThrow.mockResolvedValue(bill());
      tx.bill.count.mockResolvedValue(0);

      await service.recordPayment('bill-1', body, 'user-1');

      expect(tx.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ source: PaymentSource.STAFF, createdByUserId: 'user-1' }) as object,
        }),
      );
      expect(tx.bill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: { status: BillStatus.PAID, paidAt: expect.any(Date) as Date },
      });
      expect(tx.bill.count).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: { not: 'bill-1' }, residentId: 'resident-1' }) as object,
        }),
      );
      expect(tx.kitEvent.updateMany).toHaveBeenCalledWith({
        where: { dedupeKey: 'RENT_OVERDUE:resident:resident-1', status: 'ACTIVE' },
        data: { status: 'RESOLVED', resolvedAt: expect.any(Date) as Date },
      });
    });

    it('leaves the tenant overdue notice open when another bill of theirs is still overdue', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.aggregate.mockResolvedValueOnce(sumOf(40)).mockResolvedValueOnce(sumOf(100));
      tx.payment.create.mockResolvedValue(payment);
      tx.bill.findFirstOrThrow.mockResolvedValue(bill());
      tx.bill.count.mockResolvedValue(1);

      await service.recordPayment('bill-1', body, 'user-1');

      expect(tx.bill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: { status: BillStatus.PAID, paidAt: expect.any(Date) as Date },
      });
      expect(tx.kitEvent.updateMany).not.toHaveBeenCalled();
    });

    it('keeps the bill open on a partial payment', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.aggregate.mockResolvedValueOnce(sumOf(0)).mockResolvedValueOnce(sumOf(30));
      tx.payment.create.mockResolvedValue({ ...payment, amount: new Prisma.Decimal(30) });
      tx.bill.findFirstOrThrow.mockResolvedValue(bill());

      await service.recordPayment('bill-1', { ...(body as object), amount: 30 } as never, 'user-1');

      expect(tx.bill.update).not.toHaveBeenCalled();
    });

    it('records the same payment flow for an ownership bill', async () => {
      const ownerBill = {
        ...bill(),
        leaseId: null,
        ownershipId: 'ownership-1',
        lease: null,
        ownership: { unit: { propertyId: 'property-1' } },
      };
      client.bill.findFirst.mockResolvedValue(ownerBill);
      tx.payment.aggregate.mockResolvedValueOnce(sumOf(40)).mockResolvedValueOnce(sumOf(100));
      tx.payment.create.mockResolvedValue(payment);
      tx.bill.findFirstOrThrow.mockResolvedValue(ownerBill);
      tx.bill.count.mockResolvedValue(0);

      await service.recordPayment('bill-1', body, 'user-1');

      expect(tx.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ billId: 'bill-1' }) as object }),
      );
      expect(tx.bill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: { status: BillStatus.PAID, paidAt: expect.any(Date) as Date },
      });
    });
  });

  describe('voidPayment', () => {
    it('reopens a paid bill when remaining payments no longer cover it', async () => {
      client.payment.findFirst.mockResolvedValue(payment);
      tx.payment.findFirst.mockResolvedValue(payment);
      tx.payment.update.mockResolvedValue({
        ...payment,
        voidedAt: new Date(),
        voidReason: 'Wrong bill',
        voidedByUserId: 'user-1',
      });
      tx.bill.findFirstOrThrow.mockResolvedValue({ ...bill(), status: BillStatus.PAID });
      tx.payment.aggregate.mockResolvedValue(sumOf(40));

      await service.voidPayment('pay-1', { reason: 'Wrong bill' }, 'user-1');

      expect(tx.payment.update).toHaveBeenCalledWith({
        where: { id: 'pay-1' },
        data: expect.objectContaining({ voidReason: 'Wrong bill', voidedByUserId: 'user-1' }) as object,
      });
      expect(tx.bill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: { status: BillStatus.UNPAID, paidAt: null },
      });
      expect(storage.deleteObject).not.toHaveBeenCalled();
    });

    it('rejects a second void', async () => {
      client.payment.findFirst.mockResolvedValue({ ...payment, voidedAt: new Date() });

      await expect(service.voidPayment('pay-1', { reason: 'again' }, 'user-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('requires a void reason', async () => {
      client.payment.findFirst.mockResolvedValue(payment);

      await expect(service.voidPayment('pay-1', { reason: '   ' }, 'user-1')).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
    });
  });
});
