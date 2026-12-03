import { ConflictException } from '@nestjs/common';
import { DepositTransactionType, Prisma } from '@prisma/client';

import {
  depositEffect,
  depositTotals,
  holdDepositPayment,
  postDepositTransaction,
  reverseDepositPayment,
} from './deposit-ledger';

const D = (value: string | number) => new Prisma.Decimal(value);
const { HOLD, REFUND, APPLY_TO_BILL, REVERSAL } = DepositTransactionType;

/** A transaction client holding one lease's ledger row, as the SELECT ... FOR UPDATE returns it. */
function ledgerTx(heldBalance: string, extra: Record<string, unknown> = {}) {
  return {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([{ id: 'ledger-1', held_balance: D(heldBalance) }]),
    depositLedger: { update: jest.fn() },
    depositTransaction: {
      create: jest.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ id: 'txn-new', ...data })),
      findUnique: jest.fn(),
    },
    bill: { findFirst: jest.fn() },
    ...extra,
  };
}

const asTx = (tx: ReturnType<typeof ledgerTx>) => tx as unknown as Prisma.TransactionClient;

describe('depositEffect', () => {
  it('adds holds, subtracts refunds and applications, and reverses what a reversal undoes', () => {
    expect(depositEffect(HOLD, D(100)).toString()).toBe('100');
    expect(depositEffect(REFUND, D(100)).toString()).toBe('-100');
    expect(depositEffect(APPLY_TO_BILL, D(100)).toString()).toBe('-100');
    expect(depositEffect(REVERSAL, D(100), HOLD).toString()).toBe('-100');
    expect(depositEffect(REVERSAL, D(100), APPLY_TO_BILL).toString()).toBe('100');
  });

  it('refuses a reversal that names nothing to reverse', () => {
    expect(() => depositEffect(REVERSAL, D(100))).toThrow();
  });
});

describe('depositTotals', () => {
  it('is holds less refunds, applications and voided holds', () => {
    const totals = depositTotals([
      { type: HOLD, amount: D(20000), reversedType: null },
      { type: HOLD, amount: D(3000), reversedType: null },
      { type: REVERSAL, amount: D(3000), reversedType: HOLD },
      { type: REFUND, amount: D(5000), reversedType: null },
      { type: APPLY_TO_BILL, amount: D(4000), reversedType: null },
      { type: REVERSAL, amount: D(4000), reversedType: APPLY_TO_BILL },
      { type: APPLY_TO_BILL, amount: D(1500), reversedType: null },
    ]);
    expect(totals.held.toString()).toBe('20000');
    expect(totals.refunded.toString()).toBe('5000');
    expect(totals.applied.toString()).toBe('1500');
    expect(totals.balance.toString()).toBe('13500');
  });
});

describe('postDepositTransaction', () => {
  const refund = (amount: number) => ({
    organizationId: 'org-1',
    leaseId: 'lease-1',
    type: REFUND,
    amount: D(amount),
    occurredOn: new Date('2026-12-01'),
    note: '  Returned by check  ',
  });

  it('locks the ledger, moves the balance and records the transaction', async () => {
    const tx = ledgerTx('10000.00');
    const result = await postDepositTransaction(asTx(tx), refund(4000));

    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    const lockSql = (tx.$queryRaw.mock.calls[0] as [TemplateStringsArray])[0].join('?');
    expect(lockSql).toContain('FOR UPDATE');
    expect(result.heldBalance.toString()).toBe('6000');
    expect(tx.depositLedger.update).toHaveBeenCalledWith({ where: { id: 'ledger-1' }, data: { heldBalance: D(6000) } });
    expect(tx.depositTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ ledgerId: 'ledger-1', type: REFUND, note: 'Returned by check' }) as unknown,
    });
  });

  it('refuses to take the balance below zero and writes nothing', async () => {
    const tx = ledgerTx('3000.00');
    await expect(postDepositTransaction(asTx(tx), refund(3000.01))).rejects.toBeInstanceOf(ConflictException);
    expect(tx.depositLedger.update).not.toHaveBeenCalled();
    expect(tx.depositTransaction.create).not.toHaveBeenCalled();
  });

  it('lets a refund take the whole balance', async () => {
    const tx = ledgerTx('3000.00');
    await expect(postDepositTransaction(asTx(tx), refund(3000))).resolves.toMatchObject({ heldBalance: D(0) });
  });
});

describe('holdDepositPayment', () => {
  const payment = {
    id: 'payment-1',
    organizationId: 'org-1',
    billId: 'bill-1',
    amount: D(15000),
    paidOn: new Date('2026-12-01'),
    acknowledgementNo: 'AR-000123',
  };

  it('holds a payment on a lease deposit bill', async () => {
    const tx = ledgerTx('5000.00');
    tx.bill.findFirst.mockResolvedValue({ isDeposit: true, leaseId: 'lease-1' });

    await holdDepositPayment(asTx(tx), payment, { userId: 'user-1', name: 'Staff' });

    expect(tx.depositLedger.update).toHaveBeenCalledWith({ where: { id: 'ledger-1' }, data: { heldBalance: D(20000) } });
    expect(tx.depositTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        type: HOLD,
        paymentId: 'payment-1',
        billId: 'bill-1',
        referenceNo: 'AR-000123',
        createdByUserId: 'user-1',
      }) as unknown,
    });
  });

  it('leaves a payment on any other bill alone', async () => {
    const tx = ledgerTx('0');
    tx.bill.findFirst.mockResolvedValue({ isDeposit: false, leaseId: 'lease-1' });

    await holdDepositPayment(asTx(tx), payment);

    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(tx.depositTransaction.create).not.toHaveBeenCalled();
  });
});

describe('reverseDepositPayment', () => {
  const voided = { on: new Date('2026-12-02'), reason: 'Bounced check', actor: { userId: 'user-1', name: 'Staff' } };
  const original = (type: DepositTransactionType, amount: number) => ({
    id: 'txn-1',
    type,
    amount: D(amount),
    organizationId: 'org-1',
    ledger: { leaseId: 'lease-1' },
    reversal: null,
  });

  it('un-holds a voided deposit payment', async () => {
    const tx = ledgerTx('15000.00');
    tx.depositTransaction.findUnique.mockResolvedValue(original(HOLD, 15000));

    await reverseDepositPayment(asTx(tx), 'payment-1', voided);

    expect(tx.depositLedger.update).toHaveBeenCalledWith({ where: { id: 'ledger-1' }, data: { heldBalance: D(0) } });
    expect(tx.depositTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: REVERSAL, reversedTransactionId: 'txn-1', note: 'Bounced check' }) as unknown,
    });
  });

  it('returns a voided deposit application to the ledger', async () => {
    const tx = ledgerTx('1000.00');
    tx.depositTransaction.findUnique.mockResolvedValue(original(APPLY_TO_BILL, 4000));

    await reverseDepositPayment(asTx(tx), 'payment-1', voided);

    expect(tx.depositLedger.update).toHaveBeenCalledWith({ where: { id: 'ledger-1' }, data: { heldBalance: D(5000) } });
  });

  it('refuses to void a deposit payment already refunded or applied', async () => {
    const tx = ledgerTx('5000.00');
    tx.depositTransaction.findUnique.mockResolvedValue(original(HOLD, 15000));

    await expect(reverseDepositPayment(asTx(tx), 'payment-1', voided)).rejects.toThrow(/already refunded or applied/);
    expect(tx.depositTransaction.create).not.toHaveBeenCalled();
  });

  it('does nothing for a payment with no deposit transaction or one already reversed', async () => {
    const tx = ledgerTx('0');
    tx.depositTransaction.findUnique.mockResolvedValueOnce(null);
    await reverseDepositPayment(asTx(tx), 'payment-1', voided);
    tx.depositTransaction.findUnique.mockResolvedValueOnce({ ...original(HOLD, 100), reversal: { id: 'txn-2' } });
    await reverseDepositPayment(asTx(tx), 'payment-1', voided);

    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });
});
