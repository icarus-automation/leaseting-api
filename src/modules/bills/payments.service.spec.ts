import { ConflictException, NotFoundException } from '@nestjs/common';
import { BillStatus, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { PaymentsService } from './payments.service';

describe('PaymentsService', () => {
  const tx = {
    $executeRaw: jest.fn(),
    payment: { create: jest.fn(), delete: jest.fn(), aggregate: jest.fn() },
    bill: { update: jest.fn(), findFirstOrThrow: jest.fn() },
    // Settling a bill also retires Kit's overdue notice for it, in the same
    // transaction, so the mock needs the delegate that write goes through.
    kitEvent: { updateMany: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)) };
  const client = {
    bill: { findFirst: jest.fn() },
    payment: { findFirst: jest.fn(), findMany: jest.fn() },
  };
  const storage = {
    publicUrl: jest.fn((key: string) => `/media/${key}`),
    uploadObject: jest.fn(),
    deleteObject: jest.fn(),
  };

  const service = new PaymentsService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
  );

  const bill = (paid: number) => ({
    id: 'bill-1',
    status: BillStatus.UNPAID,
    amount: new Prisma.Decimal(100),
    paidAmount: new Prisma.Decimal(paid),
  });
  const payment = {
    id: 'pay-1',
    amount: new Prisma.Decimal(60),
    paidOn: new Date('2026-07-01'),
    method: 'CASH',
    referenceNo: null,
    notes: null,
    receiptKey: null,
    billId: 'bill-1',
    createdAt: new Date(),
  };

  const sumOf = (value: number) => ({ _sum: { amount: new Prisma.Decimal(value) } });

  beforeEach(() => jest.clearAllMocks());

  describe('recordPayment', () => {
    const body = { amount: 60, paidOn: '2026-07-01', method: 'CASH' } as never;

    it('throws NotFound for a missing bill', async () => {
      client.bill.findFirst.mockResolvedValue(null);

      await expect(service.recordPayment('missing', body)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects payments on settled bills', async () => {
      client.bill.findFirst.mockResolvedValue({ ...bill(0), status: BillStatus.PAID });

      await expect(service.recordPayment('bill-1', body)).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects overpayment beyond the open balance', async () => {
      client.bill.findFirst.mockResolvedValue(bill(0));
      tx.payment.aggregate.mockResolvedValue(sumOf(50));

      await expect(service.recordPayment('bill-1', body)).rejects.toBeInstanceOf(ConflictException);
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('flips the bill to PAID when payments cover the amount', async () => {
      client.bill.findFirst.mockResolvedValue(bill(0));
      tx.payment.aggregate.mockResolvedValue(sumOf(40));
      tx.payment.create.mockResolvedValue(payment);

      await service.recordPayment('bill-1', body);

      expect(tx.bill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: { status: BillStatus.PAID, paidAt: expect.any(Date) as Date },
      });
    });

    it('keeps the bill open on a partial payment', async () => {
      client.bill.findFirst.mockResolvedValue(bill(0));
      tx.payment.aggregate.mockResolvedValue(sumOf(0));
      tx.payment.create.mockResolvedValue({ ...payment, amount: new Prisma.Decimal(30) });

      await service.recordPayment('bill-1', { ...(body as object), amount: 30 } as never);

      expect(tx.bill.update).not.toHaveBeenCalled();
    });
  });

  describe('settleBill', () => {
    it('records the open balance as a cash payment and settles the bill', async () => {
      client.bill.findFirst.mockResolvedValue(bill(0));
      tx.payment.aggregate.mockResolvedValue(sumOf(40));
      tx.payment.create.mockResolvedValue(payment);

      await service.settleBill('bill-1');

      expect(tx.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ amount: new Prisma.Decimal(60), method: 'CASH' }) as object,
        }),
      );
      expect(tx.bill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: { status: BillStatus.PAID, paidAt: expect.any(Date) as Date },
      });
    });

    it('rejects settling an already-paid bill', async () => {
      client.bill.findFirst.mockResolvedValue({ ...bill(100), status: BillStatus.PAID });

      await expect(service.settleBill('bill-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('deletePayment', () => {
    it('reopens a paid bill when remaining payments no longer cover it', async () => {
      client.payment.findFirst.mockResolvedValue(payment);
      tx.bill.findFirstOrThrow.mockResolvedValue({ ...bill(0), status: BillStatus.PAID });
      tx.payment.aggregate.mockResolvedValue(sumOf(40));

      await service.deletePayment('pay-1');

      expect(tx.bill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: { status: BillStatus.UNPAID, paidAt: null },
      });
    });

    it('removes the stored receipt after deletion', async () => {
      client.payment.findFirst.mockResolvedValue({ ...payment, receiptKey: 'payment-receipts/r.pdf' });
      tx.bill.findFirstOrThrow.mockResolvedValue(bill(0));
      tx.payment.aggregate.mockResolvedValue(sumOf(0));

      await service.deletePayment('pay-1');

      expect(storage.deleteObject).toHaveBeenCalledWith('payment-receipts/r.pdf');
    });
  });
});
