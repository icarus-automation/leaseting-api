import { ConflictException } from '@nestjs/common';
import { BillStatus, BillType, PaymentMethod, PaymentSource, Prisma } from '@prisma/client';

import { confirmPayment, type PaymentConfirmation, type PaymentDraft } from './payment-confirmation';
import { emailPaymentReceipt } from './payment-email';

// The receipt itself is payment-email's concern; here only when it is queued matters.
jest.mock('./payment-email', () => ({ emailPaymentReceipt: jest.fn() }));

const D = (value: number) => new Prisma.Decimal(value);

describe('confirmPayment', () => {
  const bill = { id: 'bill-1', amount: D(100), status: BillStatus.UNPAID, residentId: 'resident-1', type: BillType.RENT };
  const draft: PaymentDraft = {
    amount: D(60),
    paidOn: new Date('2026-12-01'),
    method: PaymentMethod.CASH,
    notes: 'Office collection',
    source: PaymentSource.STAFF,
  };
  let tx: ReturnType<typeof makeTx>;
  let prepare: jest.Mock<PaymentDraft, []>;

  function makeTx() {
    return {
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'ledger-1', held_balance: D(0) }]),
      bill: {
        findFirstOrThrow: jest.fn().mockResolvedValue(bill),
        findFirst: jest.fn().mockResolvedValue({ isDeposit: false, leaseId: 'lease-1' }),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      payment: {
        findFirst: jest.fn().mockResolvedValue(null),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amount: D(40) } }),
        create: jest.fn(({ data }: { data: Record<string, unknown> }) => Promise.resolve({ id: 'pay-1', ...data })),
      },
      acknowledgementCounter: { upsert: jest.fn().mockResolvedValue({ value: 12 }) },
      kitEvent: { updateMany: jest.fn() },
      depositLedger: { update: jest.fn() },
      depositTransaction: { create: jest.fn() },
    };
  }

  const confirm = (overrides: Partial<PaymentConfirmation> = {}) =>
    confirmPayment(tx as unknown as Prisma.TransactionClient, {
      organizationId: 'org-1',
      billId: 'bill-1',
      prepare,
      ...overrides,
    });

  const callOrder = (mock: jest.Mock, call = 0): number => mock.mock.invocationCallOrder[call];

  beforeEach(() => {
    jest.clearAllMocks();
    tx = makeTx();
    prepare = jest.fn(() => draft);
    // Paid in full after this payment: the second sum, inside settlement, sees it.
    tx.payment.aggregate.mockResolvedValueOnce({ _sum: { amount: D(40) } }).mockResolvedValueOnce({ _sum: { amount: D(100) } });
  });

  it('runs the steps in order: lock, checks, balance, number, insert, settle, deposit hold, receipt', async () => {
    tx.bill.findFirst.mockResolvedValue({ isDeposit: true, leaseId: 'lease-1' });

    const { payment, replayed } = await confirm({ depositActor: { userId: 'user-1', name: 'Staff One' } });

    expect(replayed).toBe(false);
    expect(payment.id).toBe('pay-1');
    const steps = [
      callOrder(tx.$executeRaw),
      callOrder(prepare),
      callOrder(tx.bill.findFirstOrThrow),
      callOrder(tx.payment.aggregate),
      callOrder(tx.acknowledgementCounter.upsert),
      callOrder(tx.payment.create),
      callOrder(tx.bill.update),
      callOrder(tx.$queryRaw),
      callOrder(emailPaymentReceipt as jest.Mock),
    ];
    expect(steps.every(Number.isInteger)).toBe(true);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(tx.bill.update).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: { status: BillStatus.PAID, paidAt: expect.any(Date) as Date },
    });
    expect(tx.depositTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'HOLD', paymentId: 'pay-1', createdByName: 'Staff One' }) as object,
    });
    expect(emailPaymentReceipt).toHaveBeenCalledWith(tx, 'org-1', payment);
  });

  it('writes the bill, organization, acknowledgement number and idempotency key itself', async () => {
    await confirm({ idempotencyKey: 'key-1' });

    expect(tx.payment.create).toHaveBeenCalledWith({
      data: { ...draft, organizationId: 'org-1', billId: 'bill-1', acknowledgementNo: 'AR-2026-000012', idempotencyKey: 'key-1' },
      include: { destination: expect.any(Object) as object },
    });
  });

  it('leaves a partly paid bill open and holds nothing for a regular bill', async () => {
    tx.payment.aggregate.mockReset().mockResolvedValue({ _sum: { amount: D(0) } });

    await confirm();

    expect(tx.bill.update).not.toHaveBeenCalled();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
    expect(emailPaymentReceipt).toHaveBeenCalledTimes(1);
  });

  it('returns the payment already recorded under the same idempotency key, writing nothing', async () => {
    tx.payment.findFirst.mockResolvedValue({ id: 'pay-0', billId: 'bill-1' });

    const result = await confirm({ idempotencyKey: 'key-1' });

    expect(result).toEqual({ payment: { id: 'pay-0', billId: 'bill-1' }, replayed: true });
    expect(callOrder(tx.$executeRaw)).toBeLessThan(callOrder(tx.payment.findFirst));
    expect(prepare).not.toHaveBeenCalled();
    expect(tx.acknowledgementCounter.upsert).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
    expect(emailPaymentReceipt).not.toHaveBeenCalled();
  });

  it('refuses an idempotency key already used on another bill', async () => {
    tx.payment.findFirst.mockResolvedValue({ id: 'pay-0', billId: 'bill-2' });

    await expect(confirm({ idempotencyKey: 'key-1' })).rejects.toThrow(
      new ConflictException('This Idempotency-Key was already used on a different bill.'),
    );
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('looks up no replay without a key', async () => {
    await confirm();

    expect(tx.payment.findFirst).not.toHaveBeenCalled();
  });

  it("stops at the path's own refusal before reading the balance", async () => {
    prepare.mockImplementation(() => {
      throw new ConflictException('Submission is not awaiting review');
    });

    await expect(confirm()).rejects.toThrow('Submission is not awaiting review');
    expect(tx.bill.findFirstOrThrow).not.toHaveBeenCalled();
    expect(tx.acknowledgementCounter.upsert).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('refuses a bill cancelled under the lock', async () => {
    tx.bill.findFirstOrThrow.mockResolvedValue({ ...bill, status: BillStatus.CANCELLED });

    await expect(confirm()).rejects.toThrow('This bill is cancelled, so it can no longer be paid or changed.');
    expect(tx.acknowledgementCounter.upsert).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('refuses more than the bill still owes, in the words of the path', async () => {
    prepare.mockReturnValue({ ...draft, amount: D(60.01) });

    await expect(
      confirm({ overBalanceMessage: (balance) => `This bill owes only ${balance.toFixed(2)}. Apply that much or less.` }),
    ).rejects.toThrow(new ConflictException('This bill owes only 60.00. Apply that much or less.'));
    expect(tx.acknowledgementCounter.upsert).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('says how much remains when the path has no words of its own', async () => {
    prepare.mockReturnValue({ ...draft, amount: D(61) });

    await expect(confirm()).rejects.toThrow(new ConflictException('Payment exceeds the remaining balance of 60.00'));
  });

  it('takes exactly the remaining balance', async () => {
    await expect(confirm()).resolves.toMatchObject({ replayed: false });
    expect(tx.payment.create).toHaveBeenCalledTimes(1);
  });
});
