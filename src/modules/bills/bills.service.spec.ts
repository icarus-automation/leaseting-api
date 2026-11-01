import { ConflictException, NotFoundException } from '@nestjs/common';
import { BillStatus, PricingBasis, Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { BillsService } from './bills.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('BillsService', () => {
  const client = {
    lease: { findFirst: jest.fn() },
    bill: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), update: jest.fn(), delete: jest.fn() },
    payment: { count: jest.fn() },
  };
  const storage = { publicUrl: jest.fn((key: string) => `/media/${key}`) };

  const service = new BillsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
  );

  const amount = new Prisma.Decimal(100);

  it('narrows a calendar deep link to its exact bill for both rows and the count', async () => {
    client.bill.findMany.mockResolvedValue([]);
    client.bill.count.mockResolvedValue(0);
    await service.getAllBills({ page: 1, limit: 10, billId: 'bill-1' });
    expect(client.bill.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'bill-1' } }));
    expect(client.bill.count).toHaveBeenCalledWith({ where: { id: 'bill-1' } });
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

  describe('updateBill', () => {
    it('rejects edits to paid bills', async () => {
      client.bill.findFirst.mockResolvedValue(paidBill);

      await expect(service.updateBill('bill-1', { amount: 100 })).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('deleteBill', () => {
    it('rejects deleting paid bills', async () => {
      client.bill.findFirst.mockResolvedValue(paidBill);

      await expect(service.deleteBill('bill-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.bill.delete).not.toHaveBeenCalled();
    });

    it('rejects deleting bills with recorded payments', async () => {
      client.bill.findFirst.mockResolvedValue(partiallyPaidBill);
      client.payment.count.mockResolvedValue(1);

      await expect(service.deleteBill('bill-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.bill.delete).not.toHaveBeenCalled();
    });

    it('rejects deleting a posted late fee', async () => {
      client.bill.findFirst.mockResolvedValue({
        id: 'fee-1',
        status: BillStatus.UNPAID,
        amount,
        payments: [],
        sourceRentBillId: 'rent-1',
        lateFeeBill: null,
        lease: billLease,
      });
      client.payment.count.mockResolvedValue(0);

      await expect(service.deleteBill('fee-1')).rejects.toThrow('This late fee bill cannot be deleted');
      expect(client.bill.delete).not.toHaveBeenCalled();
    });

    it('rejects deleting rent that already has a late fee', async () => {
      client.bill.findFirst.mockResolvedValue({
        id: 'rent-1',
        status: BillStatus.UNPAID,
        amount,
        payments: [],
        sourceRentBillId: null,
        lateFeeBill: { id: 'fee-1' },
        lease: billLease,
      });
      client.payment.count.mockResolvedValue(0);

      await expect(service.deleteBill('rent-1')).rejects.toThrow(
        'This rent bill has a late fee and cannot be deleted',
      );
      expect(client.bill.delete).not.toHaveBeenCalled();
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
      expect(detail.lease.monthlyRent.toNumber()).toBe(5000);
      expect(detail.lease.rentPricingBasis).toBe(PricingBasis.PER_SQM);
      expect(detail.lease.rentFloorAreaSqm).toBe(25);
      expect(detail.lease.rentRatePerSqm).toBe(200);
    });
  });
});
