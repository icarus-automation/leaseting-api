import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { BadRequestException, ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { BillStatus, PaymentMethod, PaymentSource, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { emailService } from '../../core/email/email.service';
import { PaymentsService } from './payments.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { destinationResponse, paymentDestinationsServiceFor } from '../payment-destinations/payment-destinations.fixture';
import { PAYMENT_METHOD_ERRORS } from '../payment-destinations/payment-method.rules';

describe('PaymentsService', () => {
  const tx = {
    $executeRaw: jest.fn(),
    payment: { create: jest.fn(), update: jest.fn(), findFirst: jest.fn(), aggregate: jest.fn() },
    paymentSubmission: { findFirst: jest.fn() },
    acknowledgementCounter: { upsert: jest.fn().mockResolvedValue({ value: 1 }) },
    bill: { update: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), findFirstOrThrow: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    organization: { findUnique: jest.fn() },
    kitEvent: { updateMany: jest.fn() },
    depositTransaction: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn() },
    depositLedger: { update: jest.fn() },
    $queryRaw: jest.fn(),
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
  const effectiveDestinations = jest.fn();

  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new PaymentsService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
    paymentDestinationsServiceFor(effectiveDestinations),
    audit as never,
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

  beforeEach(() => {
    jest.clearAllMocks();
    effectiveDestinations.mockResolvedValue([destinationResponse({ id: 'dest-1' })]);
    tx.paymentSubmission.findFirst.mockResolvedValue(null);
    tx.acknowledgementCounter.upsert.mockResolvedValue({ value: 1 });
    audit.record.mockResolvedValue(undefined);
  });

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
      tx.bill.findFirstOrThrow.mockResolvedValue(bill());
      tx.payment.aggregate.mockResolvedValue(sumOf(50));

      await expect(service.recordPayment('bill-1', body, 'user-1')).rejects.toThrow(
        new ConflictException('Payment exceeds the remaining balance of 50.00'),
      );
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('checks the balance against the bill as read under its lock', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.bill.findFirstOrThrow.mockResolvedValue({ ...bill(), amount: new Prisma.Decimal(50) });
      tx.payment.aggregate.mockResolvedValue(sumOf(0));

      await expect(service.recordPayment('bill-1', body, 'user-1')).rejects.toThrow(
        'Payment exceeds the remaining balance of 50.00',
      );
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('refuses a bill cancelled after it was first read', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.bill.findFirstOrThrow.mockResolvedValue({ ...bill(), status: BillStatus.CANCELLED });

      await expect(service.recordPayment('bill-1', body, 'user-1')).rejects.toThrow(
        'This bill is cancelled, so it can no longer be paid or changed.',
      );
      expect(tx.payment.create).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('flips the bill to PAID when payments cover the amount', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.aggregate.mockResolvedValueOnce(sumOf(40)).mockResolvedValueOnce(sumOf(100));
      tx.payment.create.mockResolvedValue(payment);
      tx.bill.findFirstOrThrow.mockResolvedValue(bill());
      tx.bill.count.mockResolvedValue(0);

      await service.recordPayment('bill-1', body, 'user-1');
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: 'PAYMENT_RECORDED',
          propertyId: 'property-1',
        }),
      );
      const paymentEvent = (audit.record.mock.calls[0] as [unknown, { target: { type: string; id: string } }])[1];
      expect(paymentEvent.target).toEqual({ type: 'PAYMENT', id: 'pay-1', label: 'Cash 60.00' });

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

    it('holds a payment on a deposit bill on the lease ledger', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.aggregate.mockResolvedValueOnce(sumOf(0)).mockResolvedValueOnce(sumOf(60));
      tx.payment.create.mockResolvedValue({ ...payment, organizationId: 'org-1', acknowledgementNo: 'AR-2026-000001' });
      tx.bill.findFirstOrThrow.mockResolvedValue(bill());
      tx.bill.findFirst.mockResolvedValue({ isDeposit: true, leaseId: 'lease-1' });
      tx.$queryRaw.mockResolvedValue([{ id: 'ledger-1', held_balance: new Prisma.Decimal(0) }]);

      await service.recordPayment('bill-1', body, 'user-1');

      expect(tx.depositTransaction.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          type: 'HOLD',
          paymentId: 'pay-1',
          billId: 'bill-1',
          amount: new Prisma.Decimal(60),
          referenceNo: 'AR-2026-000001',
        }) as object,
      });
      expect(tx.depositLedger.update).toHaveBeenCalledWith({
        where: { id: 'ledger-1' },
        data: { heldBalance: new Prisma.Decimal(60) },
      });
    });

    it('holds nothing for a payment on a regular bill', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.aggregate.mockResolvedValue(sumOf(0));
      tx.payment.create.mockResolvedValue(payment);
      tx.bill.findFirstOrThrow.mockResolvedValue(bill());
      tx.bill.findFirst.mockResolvedValue({ isDeposit: false, leaseId: 'lease-1' });

      await service.recordPayment('bill-1', body, 'user-1');

      expect(tx.depositTransaction.create).not.toHaveBeenCalled();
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

    describe('method and destination', () => {
      const settleable = () => {
        client.bill.findFirst.mockResolvedValue(bill());
        tx.payment.aggregate.mockResolvedValueOnce(sumOf(0)).mockResolvedValueOnce(sumOf(60));
        tx.payment.create.mockResolvedValue(payment);
        tx.bill.findFirstOrThrow.mockResolvedValue(bill());
      };
      const createdData = () => (tx.payment.create.mock.calls as [{ data: Record<string, unknown> }][])[0][0].data;
      const withMethod = (fields: Record<string, unknown>) => ({ ...(body as object), ...fields }) as never;

      it('records an online payment with the destination the property offers', async () => {
        settleable();

        await service.recordPayment('bill-1', withMethod({ method: PaymentMethod.ONLINE, destinationId: 'dest-1' }), 'user-1');

        expect(effectiveDestinations).toHaveBeenCalledWith('property-1');
        expect(createdData()).toMatchObject({ method: PaymentMethod.ONLINE, destinationId: 'dest-1', checkNumber: null });
      });

      it('records a check with its number, bank, and date and no destination', async () => {
        settleable();

        await service.recordPayment(
          'bill-1',
          withMethod({ method: PaymentMethod.CHECK, checkNumber: '000123', checkBank: 'BPI', checkDate: '2026-06-30' }),
          'user-1',
        );

        expect(createdData()).toMatchObject({
          method: PaymentMethod.CHECK,
          destinationId: null,
          checkNumber: '000123',
          checkBank: 'BPI',
          checkDate: new Date('2026-06-30'),
        });
      });

      it('rejects online without a destination before storing the receipt', async () => {
        client.bill.findFirst.mockResolvedValue(bill());
        const receipt = { originalname: 'receipt.png' } as Express.Multer.File;

        await expect(
          service.recordPayment('bill-1', withMethod({ method: PaymentMethod.ONLINE }), 'user-1', receipt),
        ).rejects.toThrow(new BadRequestException(PAYMENT_METHOD_ERRORS.onlineNeedsDestination));
        expect(storage.uploadObject).not.toHaveBeenCalled();
        expect(tx.payment.create).not.toHaveBeenCalled();
      });

      it('rejects a destination on a cash payment', async () => {
        client.bill.findFirst.mockResolvedValue(bill());

        await expect(service.recordPayment('bill-1', withMethod({ destinationId: 'dest-1' }), 'user-1')).rejects.toThrow(
          PAYMENT_METHOD_ERRORS.destinationOnlyOnline,
        );
        expect(tx.payment.create).not.toHaveBeenCalled();
      });

      it("rejects a destination the bill's property does not offer", async () => {
        client.bill.findFirst.mockResolvedValue(bill());

        await expect(
          service.recordPayment(
            'bill-1',
            withMethod({ method: PaymentMethod.ONLINE, destinationId: 'dest-elsewhere' }),
            'user-1',
          ),
        ).rejects.toThrow(PAYMENT_METHOD_ERRORS.destinationUnavailable);
        expect(tx.payment.create).not.toHaveBeenCalled();
      });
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

    it('refuses a paidOn after today in Manila', async () => {
      await expect(
        service.recordPayment('bill-1', { ...(body as object), paidOn: '2099-01-01' } as never, 'user-1'),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
      expect(client.bill.findFirst).not.toHaveBeenCalled();
    });

    it('returns the pending proof amount and date until the caller confirms', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.paymentSubmission.findFirst.mockResolvedValue({
        id: 'sub-1',
        amount: new Prisma.Decimal('40.5'),
        paidOn: new Date('2026-07-01T00:00:00.000Z'),
      });

      await expect(service.recordPayment('bill-1', body, 'user-1')).rejects.toMatchObject({
        response: {
          message: 'A Residence Care proof for this bill is still awaiting review. Confirm to record this payment anyway.',
          pendingProof: { id: 'sub-1', amount: '40.50', paidOn: '2026-07-01' },
        },
      });

      tx.payment.aggregate.mockResolvedValue(sumOf(0));
      tx.payment.create.mockResolvedValue(payment);
      tx.bill.findFirstOrThrow.mockResolvedValue(bill());
      await service.recordPayment('bill-1', { ...(body as object), confirmPendingProof: true } as never, 'user-1');
      expect(tx.payment.create).toHaveBeenCalled();
    });

    it('returns the original payment for a repeated Idempotency-Key on the same bill', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.findFirst.mockResolvedValue({ ...payment, acknowledgementNo: 'AR-2026-000001' });

      const result = await service.recordPayment('bill-1', body, 'user-1', undefined, null, 'key-1');

      expect(result.id).toBe('pay-1');
      expect(tx.payment.create).not.toHaveBeenCalled();
    });

    it('rejects an Idempotency-Key already used on a different bill', async () => {
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.findFirst.mockResolvedValue({ ...payment, billId: 'bill-2' });

      await expect(service.recordPayment('bill-1', body, 'user-1', undefined, null, 'key-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('does not call Resend when the transaction rejects after the receipt was queued', async () => {
      const send = jest.fn().mockResolvedValue({ data: { id: 'email-1' }, error: null });
      const mutable = emailService as unknown as { client: { emails: { send: typeof send } } | null; from?: string };
      const previous = { client: mutable.client, from: mutable.from };
      mutable.client = { emails: { send } };
      mutable.from = 'Leaseting <from@example.com>';
      client.bill.findFirst.mockResolvedValue(bill());
      tx.payment.aggregate.mockResolvedValue(sumOf(0));
      tx.payment.create.mockResolvedValue({ ...payment, acknowledgementNo: 'AR-2026-000001' });
      tx.bill.findFirstOrThrow.mockResolvedValue(bill());
      tx.bill.findFirst.mockResolvedValue({
        type: 'RENT',
        chargeName: null,
        billingPeriod: null,
        residentId: 'resident-1',
        resident: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' },
        lease: { unit: { unitNo: '102', property: { name: 'Brickstone' } } },
        ownership: null,
      });
      tx.bill.findMany.mockResolvedValue([]);
      tx.organization.findUnique.mockResolvedValue({
        name: 'Brickstone',
        addressLine: null,
        city: null,
        contactEmail: 'office@brickstone.test',
      });
      audit.record.mockRejectedValueOnce(new Error('audit failed'));

      await expect(service.recordPayment('bill-1', body, 'user-1')).rejects.toThrow('audit failed');
      expect(send).not.toHaveBeenCalled();

      mutable.client = previous.client;
      mutable.from = previous.from;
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

      expect(tx.payment.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'pay-1' },
          data: expect.objectContaining({ voidReason: 'Wrong bill', voidedByUserId: 'user-1' }) as object,
        }),
      );
      expect(tx.bill.update).toHaveBeenCalledWith({
        where: { id: 'bill-1' },
        data: { status: BillStatus.UNPAID, paidAt: null },
      });
      expect(storage.deleteObject).not.toHaveBeenCalled();
    });

    describe('on a deposit bill', () => {
      const heldLedger = (balance: number) =>
        tx.$queryRaw.mockResolvedValue([{ id: 'ledger-1', held_balance: new Prisma.Decimal(balance) }]);
      const voidable = () => {
        client.payment.findFirst.mockResolvedValue(payment);
        tx.payment.findFirst.mockResolvedValue(payment);
        tx.payment.update.mockResolvedValue({ ...payment, voidedAt: new Date(), voidReason: 'Bounced', voidedByUserId: 'user-1' });
        tx.bill.findFirstOrThrow.mockResolvedValue({ ...bill(), status: BillStatus.PAID });
        tx.payment.aggregate.mockResolvedValue(sumOf(0));
        tx.depositTransaction.findUnique.mockResolvedValueOnce({
          id: 'hold-1',
          type: 'HOLD',
          amount: new Prisma.Decimal(60),
          organizationId: 'org-1',
          ledger: { leaseId: 'lease-1' },
          reversal: null,
        });
      };

      it('records a reversal that takes the voided payment off the held balance', async () => {
        voidable();
        heldLedger(60);

        await service.voidPayment('pay-1', { reason: 'Bounced' }, 'user-1');

        expect(tx.depositTransaction.create).toHaveBeenCalledWith({
          data: expect.objectContaining({ type: 'REVERSAL', reversedTransactionId: 'hold-1', note: 'Bounced' }) as object,
        });
        expect(tx.depositLedger.update).toHaveBeenCalledWith({
          where: { id: 'ledger-1' },
          data: { heldBalance: new Prisma.Decimal(0) },
        });
      });

      it('refuses the void when part of that deposit was already refunded or applied', async () => {
        voidable();
        heldLedger(20);

        await expect(service.voidPayment('pay-1', { reason: 'Bounced' }, 'user-1')).rejects.toBeInstanceOf(ConflictException);
        expect(tx.depositTransaction.create).not.toHaveBeenCalled();
      });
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
