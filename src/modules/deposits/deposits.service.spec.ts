import { ConflictException, BadRequestException } from '@nestjs/common';
import { AuditAction, BillStatus, BillType, DepositTransactionType, PaymentMethod, Prisma } from '@prisma/client';

import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { emailPaymentReceipt } from '../bills/payment-email';
import { DepositsService } from './deposits.service';

// The receipt email is its own concern; here it only must not break the transaction.
jest.mock('../bills/payment-email', () => ({ emailPaymentReceipt: jest.fn() }));

const D = (value: string | number) => new Prisma.Decimal(value);
const TODAY = '2026-12-03';

const lease = {
  id: 'lease-1',
  residentId: 'resident-1',
  terminatedAt: null,
  resident: { firstName: 'Ana', lastName: 'Cruz' },
  unit: { unitNo: '101', propertyId: 'property-1' },
};

const rentBill = {
  id: 'rent-1',
  leaseId: 'lease-1',
  type: BillType.RENT,
  chargeName: null,
  amount: D(10000),
  status: BillStatus.UNPAID,
  isDeposit: false,
};

describe('DepositsService', () => {
  let heldBalance: Prisma.Decimal;
  let tx: ReturnType<typeof makeTx>;

  function makeTx() {
    return {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(() => Promise.resolve([{ id: 'ledger-1', held_balance: heldBalance }])),
      depositLedger: { update: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      depositTransaction: {
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ id: 'txn-1', ...data })),
        findMany: jest.fn().mockResolvedValue([]),
      },
      bill: {
        findFirst: jest.fn().mockResolvedValue(rentBill),
        findFirstOrThrow: jest.fn().mockResolvedValue(rentBill),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(({ data }: { data: Record<string, unknown> }) =>
          Promise.resolve({ id: 'withheld-1', ...data, amount: new Prisma.Decimal(data.amount as Prisma.Decimal) }),
        ),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      payment: {
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: D(2000) } }),
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ id: 'payment-1', ...data })),
      },
      paymentSubmission: { count: jest.fn().mockResolvedValue(0) },
      acknowledgementCounter: { upsert: jest.fn().mockResolvedValue({ value: 7 }) },
      kitEvent: { updateMany: jest.fn() },
      chargeItem: { findFirst: jest.fn() },
    };
  }

  const client = {
    lease: { findFirst: jest.fn(), findMany: jest.fn() },
    chargeItem: { findFirst: jest.fn() },
  };
  const audit = { record: jest.fn() };
  const service = () =>
    new DepositsService(
      { $transaction: (fn: (t: unknown) => unknown) => fn(tx) } as never,
      { client, organizationId: 'org-1' } as never,
      propertyScopeServiceFor(),
      audit as never,
    );
  const staff = { id: 'user-1', name: 'Staff One', email: 'staff@example.com' };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse(`${TODAY}T04:00:00Z`));
    heldBalance = D(5000);
    tx = makeTx();
    client.lease.findFirst.mockResolvedValue(lease);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('refund', () => {
    const body = { amount: 2000, refundedOn: TODAY, note: 'Returned at move-out', referenceNo: 'CHK-88' };

    it('records the refund, audits it and returns the ledger', async () => {
      const result = await service().refund('lease-1', body, staff);

      expect(tx.depositTransaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ type: DepositTransactionType.REFUND, amount: D(2000), referenceNo: 'CHK-88' }) as unknown,
      });
      expect(tx.depositLedger.update).toHaveBeenCalledWith({ where: { id: 'ledger-1' }, data: { heldBalance: D(3000) } });
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: AuditAction.DEPOSIT_REFUNDED,
          target: expect.objectContaining({ id: 'lease-1', label: 'Ana Cruz · 101' }) as unknown,
          after: expect.objectContaining({ amount: '2000.00', heldBalance: '3000.00' }) as unknown,
        }),
      );
      expect(result.leaseId).toBe('lease-1');
    });

    it('never refunds more than the lease holds', async () => {
      await expect(service().refund('lease-1', { ...body, amount: 5000.01 }, staff)).rejects.toThrow(
        new ConflictException('This lease holds only 5000.00 in deposits, so it can refund up to that.'),
      );
      expect(tx.depositTransaction.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('refuses a refund dated after today', async () => {
      await expect(service().refund('lease-1', { ...body, refundedOn: '2026-12-04' }, staff)).rejects.toThrow(
        'refundedOn cannot be after today',
      );
    });
  });

  describe('apply', () => {
    it('pays the bill with a DEPOSIT payment and takes it off the ledger', async () => {
      await service().apply('lease-1', { billId: 'rent-1', amount: 3000 }, staff);

      expect(tx.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            billId: 'rent-1',
            amount: D(3000),
            method: PaymentMethod.DEPOSIT,
            acknowledgementNo: expect.stringMatching(/^AR-2026-000007$/) as unknown,
          }) as unknown,
        }),
      );
      expect(tx.depositTransaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: DepositTransactionType.APPLY_TO_BILL,
          paymentId: 'payment-1',
          billId: 'rent-1',
          amount: D(3000),
        }) as unknown,
      });
      expect(tx.depositLedger.update).toHaveBeenCalledWith({ where: { id: 'ledger-1' }, data: { heldBalance: D(2000) } });
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: AuditAction.DEPOSIT_APPLIED,
          after: expect.objectContaining({ bill: 'Rent', acknowledgementNo: 'AR-2026-000007' }) as unknown,
        }),
      );
      expect(emailPaymentReceipt).toHaveBeenCalledWith(tx, 'org-1', expect.objectContaining({ id: 'payment-1' }));
      // The bill is locked before the ledger, as every payment path does.
      const lockOrder = [tx.$executeRaw.mock.invocationCallOrder[0], tx.$queryRaw.mock.invocationCallOrder[0]];
      expect(lockOrder[0]).toBeLessThan(lockOrder[1]);
    });

    it('never applies more than the lease holds', async () => {
      heldBalance = D(1000);
      await expect(service().apply('lease-1', { billId: 'rent-1', amount: 1500 }, staff)).rejects.toThrow(
        'This lease holds only 1000.00 in deposits, so it can apply up to that.',
      );
      expect(tx.depositTransaction.create).not.toHaveBeenCalled();
    });

    it('never applies more than the bill still owes', async () => {
      await expect(service().apply('lease-1', { billId: 'rent-1', amount: 8000.01 }, staff)).rejects.toThrow(
        'This bill owes only 8000.00. Apply that much or less.',
      );
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('raises the withholding bill first when staff add one', async () => {
      tx.bill.findFirst.mockResolvedValue({ ...rentBill, id: 'withheld-1', type: BillType.OTHER, chargeName: 'Repairs' });
      tx.payment.aggregate.mockResolvedValue({ _sum: { amount: null } });
      client.chargeItem.findFirst.mockResolvedValue({
        name: 'Repairs',
        billType: BillType.OTHER,
        isArchived: false,
        systemKey: null,
        isDeposit: false,
      });

      await service().apply(
        'lease-1',
        { newBill: { type: BillType.OTHER, chargeItemId: 'item-1', amount: 2500, notes: 'Broken window' }, amount: 2500 },
        staff,
      );

      expect(tx.bill.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ leaseId: 'lease-1', chargeName: 'Repairs', amount: D(2500), notes: 'Broken window' }) as unknown,
      });
      expect(audit.record).toHaveBeenCalledWith(tx, expect.objectContaining({ action: AuditAction.BILL_CREATED }));
      expect(tx.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ billId: 'withheld-1', notes: 'Broken window' }) as unknown,
        }),
      );
      expect(tx.depositTransaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ note: 'Broken window' }) as unknown,
      });
    });

    it('needs exactly one target bill', async () => {
      await expect(service().apply('lease-1', { amount: 100 }, staff)).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service().apply('lease-1', { billId: 'rent-1', newBill: { type: BillType.OTHER, amount: 100 }, amount: 100 }, staff),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('refuses a deposit bill, a paid bill, another lease\'s bill and a bill with a proof awaiting review', async () => {
      tx.bill.findFirst.mockResolvedValueOnce({ ...rentBill, isDeposit: true, type: BillType.OTHER });
      await expect(service().apply('lease-1', { billId: 'rent-1', amount: 100 }, staff)).rejects.toThrow(/not another deposit/);

      tx.bill.findFirst.mockResolvedValueOnce({ ...rentBill, status: BillStatus.PAID });
      await expect(service().apply('lease-1', { billId: 'rent-1', amount: 100 }, staff)).rejects.toThrow('That bill is already paid.');

      tx.bill.findFirst.mockResolvedValueOnce({ ...rentBill, leaseId: 'lease-2' });
      await expect(service().apply('lease-1', { billId: 'rent-1', amount: 100 }, staff)).rejects.toThrow('That bill is not on this lease.');

      tx.paymentSubmission.count.mockResolvedValueOnce(1);
      await expect(service().apply('lease-1', { billId: 'rent-1', amount: 100 }, staff)).rejects.toThrow(/awaiting review/);

      expect(tx.payment.create).not.toHaveBeenCalled();
    });
  });

  describe('getResidentDeposits', () => {
    it('lists each lease that held a deposit with its dates, settled ones included', async () => {
      const leaseRow = (id: string, endDate: string, terminatedAt: Date | null) => ({
        id,
        startDate: new Date('2025-01-01'),
        endDate: new Date(endDate),
        terminatedAt,
        unit: { unitNo: id, property: { name: 'Brickstone' } },
      });
      client.lease.findMany.mockResolvedValue([
        leaseRow('ended', '2026-01-31', null),
        leaseRow('settled', '2025-12-31', new Date('2025-12-01')),
        leaseRow('never-held', '2027-12-31', null),
      ]);
      tx.depositLedger.findMany.mockResolvedValue([
        { leaseId: 'ended', heldBalance: D(5000) },
        { leaseId: 'settled', heldBalance: D(0) },
      ]);
      const movement = (leaseId: string, type: DepositTransactionType, amount: number, reversedType: DepositTransactionType | null = null) => ({
        type,
        amount: D(amount),
        reversedTransaction: reversedType ? { type: reversedType } : null,
        ledger: { leaseId },
      });
      tx.depositTransaction.findMany.mockResolvedValue([
        movement('ended', DepositTransactionType.HOLD, 15000),
        movement('ended', DepositTransactionType.APPLY_TO_BILL, 12000),
        movement('ended', DepositTransactionType.REVERSAL, 2000, DepositTransactionType.APPLY_TO_BILL),
        movement('settled', DepositTransactionType.HOLD, 8000),
        movement('settled', DepositTransactionType.REFUND, 8000),
      ]);

      const rows = await service().getResidentDeposits('resident-1');

      expect(rows).toEqual([
        expect.objectContaining({ leaseId: 'ended', heldBalance: '5000.00', endDate: new Date('2026-01-31') }),
        expect.objectContaining({ leaseId: 'settled', heldBalance: '0.00', pendingAmount: '0.00', terminatedAt: new Date('2025-12-01') }),
      ]);
      // Where each deposit went, and whether the tenant has moved out: one ended, one terminated.
      expect(rows[0]).toMatchObject({ leaseStatus: 'ENDED', held: '15000.00', applied: '10000.00', refunded: '0.00' });
      expect(rows[1]).toMatchObject({ leaseStatus: 'TERMINATED', held: '8000.00', applied: '0.00', refunded: '8000.00' });
      expect(tx.depositTransaction.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { ledger: { leaseId: { in: ['ended', 'settled', 'never-held'] } } } }),
      );
    });
  });

  describe('getLeaseDeposit', () => {
    it('totals the ledger and lists unpaid deposit bills as pending, not held', async () => {
      tx.depositTransaction.findMany.mockResolvedValue([
        txn('t2', DepositTransactionType.REFUND, 2000, null),
        txn('t1', DepositTransactionType.HOLD, 15000, null, { id: 'dep-1', type: BillType.OTHER, chargeName: 'Security Deposit' }),
      ]);
      tx.bill.findMany.mockResolvedValue([
        {
          id: 'dep-2',
          type: BillType.OTHER,
          chargeName: 'Key Deposit',
          isDeposit: true,
          amount: D(1000),
          dueDate: new Date('2026-12-10'),
          leaseId: 'lease-1',
          payments: [{ amount: D(400) }],
        },
        {
          id: 'rent-12',
          type: BillType.RENT,
          chargeName: null,
          isDeposit: false,
          amount: D(12000),
          dueDate: new Date('2026-12-05'),
          leaseId: 'lease-1',
          payments: [{ amount: D(2000) }],
        },
        {
          id: 'water-11',
          type: BillType.WATER,
          chargeName: null,
          isDeposit: false,
          amount: D(300),
          dueDate: new Date('2026-11-20'),
          leaseId: 'lease-1',
          payments: [{ amount: D(300) }],
        },
      ]);

      const result = await service().getLeaseDeposit('lease-1');

      expect(result).toMatchObject({ heldBalance: '13000.00', held: '15000.00', refunded: '2000.00', applied: '0.00' });
      expect(result.pendingCharges).toEqual([
        { billId: 'dep-2', label: 'Key Deposit', amount: '1000.00', paid: '400.00', balance: '600.00', dueDate: '2026-12-10' },
      ]);
      // Everything still owed on the lease, so a refund or an application can say what is left.
      expect(result.unpaidBills).toEqual({ count: 2, balance: '10600.00' });
      expect(tx.bill.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ leaseId: 'lease-1', status: BillStatus.UNPAID }) as object }),
      );
      expect(result.transactions[1]).toMatchObject({ type: 'HOLD', amount: '15000.00', bill: { id: 'dep-1', label: 'Security Deposit' } });
    });
  });
});

function txn(
  id: string,
  type: DepositTransactionType,
  amount: number,
  reversedType: DepositTransactionType | null,
  bill: { id: string; type: BillType; chargeName: string | null } | null = null,
) {
  return {
    id,
    type,
    amount: D(amount),
    occurredOn: new Date('2026-12-01'),
    note: null,
    referenceNo: null,
    paymentId: null,
    reversedTransactionId: null,
    createdByName: 'Staff One',
    createdAt: new Date('2026-12-01T03:00:00Z'),
    bill,
    reversedTransaction: reversedType ? { type: reversedType } : null,
    reversal: null,
  };
}
