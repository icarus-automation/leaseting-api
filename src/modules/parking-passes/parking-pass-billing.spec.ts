import { BadRequestException, ConflictException } from '@nestjs/common';
import { AuditAction, BillStatus, BillType, PaymentMethod, Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { AuditEventsService } from '../audit-events/audit-events.service';
import { BillsService } from '../bills/bills.service';
import { CreateBillDTO } from '../bills/dto/create-bill.dto';
import { UpdateBillDTO } from '../bills/dto/update-bill.dto';
import { recomputeBillSettlement } from '../bills/bill-settlement';
import { PaymentsService } from '../bills/payments.service';
import { CreateChargeItemDTO } from '../charge-items/dto/create-charge-item.dto';
import { destinationResponse, paymentDestinationsServiceFor } from '../payment-destinations/payment-destinations.fixture';
import { PaymentSubmissionsService } from '../payment-submissions/payment-submissions.service';
import { settleParkingPassBill, syncParkingPassBills } from './parking-pass-billing';
import { CAR_ID, ORG_ID, PROPERTY_ID, ParkingPassLedger, day } from './parking-pass-ledger.fixture';
import { ParkingPassesService, PassActor } from './parking-passes.service';

let mockLedger = new ParkingPassLedger();

jest.mock('../../core/database/tenant-context', () => ({
  runInTenantTransaction: (_prisma: unknown, _org: unknown, fn: (tx: unknown) => unknown) => fn(mockLedger.client),
}));

const admin: PassActor = {
  id: 'user-1',
  name: 'Ada Admin',
  email: 'ada@example.com',
  audience: 'staff',
  permissions: ['parking_passes:sell', 'parking_passes:administer', 'parking:view'],
};

const SOLD_ON = day('2026-02-10');

describe('parking pass billing', () => {
  const audit = { record: jest.fn() };
  const destinations = paymentDestinationsServiceFor(() =>
    Promise.resolve([destinationResponse({ id: 'dest-gcash', displayName: 'GCash' })]),
  );
  const storage = { uploadObject: jest.fn(), deleteObject: jest.fn() };

  const tenant = () => ({ client: mockLedger.client, organizationId: ORG_ID }) as unknown as TenantPrismaService;
  const tx = () => mockLedger.client as unknown as Prisma.TransactionClient;
  const passes = () =>
    new ParkingPassesService(
      {} as PrismaService,
      tenant(),
      propertyScopeServiceFor(),
      destinations,
      audit as unknown as AuditEventsService,
    );
  const payments = () =>
    new PaymentsService(
      {} as PrismaService,
      tenant(),
      storage as unknown as R2StorageService,
      propertyScopeServiceFor(),
      destinations,
      audit as unknown as AuditEventsService,
    );

  const sellLinked = (plate = 'ABC-123', link: { leaseId?: string; ownershipId?: string } = { leaseId: 'lease-1' }) =>
    passes().sellParkingPass(admin, { propertyId: PROPERTY_ID, vehicleTypeId: CAR_ID, plate, ...link }, SOLD_ON);

  /** Noon in Manila on `iso`, for the paths that read today off the clock. */
  const clockTo = (iso: string) => jest.setSystemTime(new Date(`${iso}T04:00:00.000Z`));

  const payBill = (billId: string, paidOn: string, amount = 1500) => {
    clockTo(paidOn);
    return payments().recordPayment(
      billId,
      { amount, paidOn, method: PaymentMethod.ONLINE, destinationId: 'dest-gcash', notes: 'Paid at the office' },
      'user-1',
    );
  };

  /** The daily run on `iso`: what happens when nobody touches the pass. */
  const catchUp = (passId: string, iso: string) => syncParkingPassBills(tx(), passId, day(iso));

  const periods = (bills: { billingPeriod: Date | null }[]) =>
    bills.map((bill) => bill.billingPeriod?.toISOString().slice(0, 10));

  const billsService = () =>
    new BillsService(
      tenant(),
      storage as unknown as R2StorageService,
      propertyScopeServiceFor(),
      {} as PrismaService,
      audit as unknown as AuditEventsService,
    );

  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    clockTo('2026-02-10');
    mockLedger = new ParkingPassLedger();
    mockLedger.addLease('lease-1', 'resident-1');
    jest.clearAllMocks();
  });

  afterEach(() => jest.useRealTimers());

  describe('selling', () => {
    it('raises exactly one bill for the month after paid-through, at today’s price, due on paid-through', async () => {
      const sold = await sellLinked();

      expect(sold.paidUntil).toBe('2026-03-10');
      expect(sold.autoRenew).toBe(true);
      const bills = mockLedger.passBills(sold.id);
      expect(bills).toHaveLength(1);
      expect(bills[0]).toMatchObject({
        type: BillType.PARKING_PASS,
        status: BillStatus.UNPAID,
        residentId: 'resident-1',
        leaseId: 'lease-1',
        ownershipId: null,
        billingPeriod: day('2026-03-11'),
        dueDate: day('2026-03-10'),
        chargeName: 'Parking pass ABC-123',
      });
      expect(bills[0].amount.toFixed(2)).toBe('1500.00');
      expect(sold.openBills).toEqual([
        expect.objectContaining({
          id: bills[0].id,
          dueDate: '2026-03-10',
          billingPeriod: '2026-03-11',
          balance: '1500.00',
          needsReview: false,
          reviewReason: null,
        }),
      ]);
    });

    it('bills an ownership-linked pass to the owner under the ownership', async () => {
      mockLedger.addOwnership('ownership-1', 'resident-9');

      const sold = await sellLinked('OWN-1', { ownershipId: 'ownership-1' });

      expect(mockLedger.passBills(sold.id)).toEqual([
        expect.objectContaining({ residentId: 'resident-9', ownershipId: 'ownership-1', leaseId: null }),
      ]);
    });

    it('never bills an unlinked pass, even through renewals or an admin', async () => {
      const service = passes();
      const sold = await service.sellParkingPass(
        admin,
        { propertyId: PROPERTY_ID, vehicleTypeId: CAR_ID, plate: 'WALK-1', holderName: 'Visitor' },
        SOLD_ON,
      );
      await service.renewParkingPass(admin, sold.id, {}, day('2026-03-01'));

      expect(sold.autoRenew).toBe(false);
      expect(mockLedger.bills).toHaveLength(0);
      await expect(service.setParkingPassAutoRenew(sold.id, { autoRenew: true }, SOLD_ON)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.createParkingPassBill(sold.id, SOLD_ON)).rejects.toBeInstanceOf(BadRequestException);
      expect(mockLedger.bills).toHaveLength(0);
    });

    it('raises no bill when the linked lease has already ended', async () => {
      mockLedger.addLease('lease-old', 'resident-2', day('2026-01-31'));

      const sold = await sellLinked('OLD-1', { leaseId: 'lease-old' });

      expect(mockLedger.passBills(sold.id)).toHaveLength(0);
      await expect(
        passes().setParkingPassAutoRenew(sold.id, { autoRenew: true }, SOLD_ON),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('paying the bill', () => {
    it('extends the pass from paid-through and raises the following month', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);

      await payBill(first.id, '2026-03-05');

      expect(first.status).toBe(BillStatus.PAID);
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-04-10'));
      const billPaid = mockLedger.passPayments.filter((payment) => payment.billId === first.id);
      expect(billPaid).toEqual([
        expect.objectContaining({
          passId: sold.id,
          periodStart: day('2026-03-11'),
          periodEnd: day('2026-04-10'),
          method: PaymentMethod.ONLINE,
          destinationId: 'dest-gcash',
          destinationName: 'GCash',
          takenById: 'user-1',
          shiftId: null,
        }),
      ]);
      expect(billPaid[0].amount.toFixed(2)).toBe('1500.00');
      expect(mockLedger.openPassBills(sold.id)).toEqual([
        expect.objectContaining({ billingPeriod: day('2026-04-11'), dueDate: day('2026-04-10') }),
      ]);
    });

    it('starts the month on the payment day when the pass lapsed before the bill was paid', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);

      await payBill(first.id, '2026-03-20');

      expect(mockLedger.passPayments.find((payment) => payment.billId === first.id)).toMatchObject({
        periodStart: day('2026-03-20'),
        periodEnd: day('2026-04-20'),
      });
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-04-20'));
      expect(mockLedger.openPassBills(sold.id)).toEqual([
        expect.objectContaining({ billingPeriod: day('2026-04-21'), dueDate: day('2026-04-20') }),
      ]);
    });

    it('keeps a pass sold on 31 Jan ending on the 31st, or the last day of a shorter month', async () => {
      const sold = await passes().sellParkingPass(
        admin,
        { propertyId: PROPERTY_ID, vehicleTypeId: CAR_ID, plate: 'ABC-123', leaseId: 'lease-1' },
        day('2026-01-31'),
      );
      expect(sold.paidUntil).toBe('2026-02-28');

      const [february] = mockLedger.openPassBills(sold.id);
      await payBill(february.id, '2026-02-27');
      expect(mockLedger.passPayments.find((payment) => payment.billId === february.id)).toMatchObject({
        periodStart: day('2026-03-01'),
        periodEnd: day('2026-03-31'),
        anchorDay: 31,
      });

      const [march] = mockLedger.openPassBills(sold.id);
      await payBill(march.id, '2026-03-30');
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-04-30'));
    });

    it('extends the pass when staff approve a Residence Care submission for the bill', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      const submissionId = mockLedger.addSubmission(first.id, '1500.00', day('2026-03-04'));
      const submissions = new PaymentSubmissionsService(
        {} as PrismaService,
        tenant(),
        storage as unknown as R2StorageService,
        propertyScopeServiceFor(),
        audit as unknown as AuditEventsService,
        destinations,
      );

      await submissions.approveSubmission(submissionId, 'user-7');

      expect(first.status).toBe(BillStatus.PAID);
      expect(mockLedger.passPayments.find((payment) => payment.billId === first.id)).toMatchObject({
        destinationId: 'dest-gcash',
        destinationName: 'GCash',
        takenById: 'user-7',
        periodEnd: day('2026-04-10'),
      });
      expect(mockLedger.openPassBills(sold.id)).toHaveLength(1);
    });

    it('does not extend the pass on a partial payment', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);

      await payBill(first.id, '2026-03-05', 500);

      expect(first.status).toBe(BillStatus.UNPAID);
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-03-10'));
      expect(mockLedger.passPayments.filter((payment) => payment.billId)).toHaveLength(0);
    });

    it('still extends a pass whose vehicle type lost its price, and raises no next bill', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      mockLedger.prices.clear();

      await payBill(first.id, '2026-03-05');

      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-04-10'));
      expect(mockLedger.openPassBills(sold.id)).toHaveLength(0);
    });
  });

  describe('idempotency', () => {
    it('never adds a second bill for the same month on repeat', async () => {
      const sold = await sellLinked();

      await syncParkingPassBills(tx(), sold.id, SOLD_ON);
      await syncParkingPassBills(tx(), sold.id, SOLD_ON);
      await passes().createParkingPassBill(sold.id, SOLD_ON);
      await passes().setParkingPassAutoRenew(sold.id, { autoRenew: true }, SOLD_ON);

      expect(mockLedger.passBills(sold.id)).toHaveLength(1);
    });

    it('extends the pass once however often the paid bill is settled', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      await payBill(first.id, '2026-03-05');

      await settleParkingPassBill(tx(), first);
      await recomputeBillSettlement(tx(), first.id);

      expect(mockLedger.passPayments.filter((payment) => payment.billId === first.id)).toHaveLength(1);
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-04-10'));
      expect(mockLedger.openPassBills(sold.id)).toHaveLength(1);
    });
  });

  describe('auto-renew and ending', () => {
    it('cancels the waiting bill when auto-renew goes off, and bills again when it comes back', async () => {
      const service = passes();
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);

      const off = await service.setParkingPassAutoRenew(sold.id, { autoRenew: false }, SOLD_ON);
      expect(off.autoRenew).toBe(false);
      expect(off.openBills).toEqual([]);
      expect(first).toMatchObject({
        status: BillStatus.CANCELLED,
        cancelledAt: expect.any(Date) as unknown,
        cancellationReason: 'Auto-renew was turned off before this month was due.',
        cancelledByName: null,
      });

      const on = await service.setParkingPassAutoRenew(sold.id, { autoRenew: true }, SOLD_ON);
      expect(on.openBills).toEqual([expect.objectContaining({ billingPeriod: '2026-03-11', needsReview: false })]);
    });

    it('keeps a partly paid bill open for review when auto-renew goes off', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      await payBill(first.id, '2026-03-05', 500);

      const off = await passes().setParkingPassAutoRenew(sold.id, { autoRenew: false }, SOLD_ON);

      expect(off.openBills).toEqual([
        expect.objectContaining({
          id: first.id,
          paidAmount: '500.00',
          balance: '1000.00',
          needsReview: true,
          reviewReason: 'auto-renew-off',
        }),
      ]);
    });

    it('lets an admin bill by hand with auto-renew off, and keeps that bill through a repeated off', async () => {
      const service = passes();
      const sold = await sellLinked();
      await service.setParkingPassAutoRenew(sold.id, { autoRenew: false }, SOLD_ON);

      const billed = await service.createParkingPassBill(sold.id, SOLD_ON);
      expect(billed.openBills).toEqual([expect.objectContaining({ billingPeriod: '2026-03-11', needsReview: false })]);

      const again = await service.setParkingPassAutoRenew(sold.id, { autoRenew: false }, SOLD_ON);
      expect(again.openBills).toHaveLength(1);

      await payBill(billed.openBills[0].id, '2026-03-05');
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-04-10'));
      expect(mockLedger.openPassBills(sold.id)).toHaveLength(0);
    });

    it('cancels the bill for a month that has not started when the pass ends, and records which bills it touched', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);

      const ended = await passes().endParkingPass(admin, sold.id, { reason: 'Moved out' }, SOLD_ON);

      expect(ended.openBills).toEqual([]);
      expect(first).toMatchObject({
        status: BillStatus.CANCELLED,
        cancellationReason: 'The parking pass ended before this month started.',
      });
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: AuditAction.PARKING_PASS_ENDED,
          after: expect.objectContaining({ endReason: 'Moved out', cancelledBillIds: [first.id] }) as unknown,
        }),
      );
    });

    it('keeps a partly paid bill open for review when the pass ends', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      await payBill(first.id, '2026-03-05', 500);

      const ended = await passes().endParkingPass(admin, sold.id, { reason: 'Moved out' }, SOLD_ON);

      expect(ended.openBills).toEqual([
        expect.objectContaining({ id: first.id, needsReview: true, reviewReason: 'pass-ended' }),
      ]);
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ after: expect.objectContaining({ keptBillIds: [first.id] }) as unknown }),
      );
    });
  });

  describe('renewing at the terminal or office', () => {
    it('keeps the sale day as the anchor across a short month', async () => {
      const service = passes();
      const sold = await service.sellParkingPass(
        admin,
        { propertyId: PROPERTY_ID, vehicleTypeId: CAR_ID, plate: 'WALK-1', holderName: 'Visitor' },
        day('2024-01-30'),
      );
      expect(sold.paidUntil).toBe('2024-02-29');

      const renewed = await service.renewParkingPass(admin, sold.id, {}, day('2024-02-20'));
      expect(renewed.paidUntil).toBe('2024-03-30');
    });

    it('cancels the waiting bill for the month it covers and bills the following month', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);

      const renewed = await passes().renewParkingPass(admin, sold.id, {}, day('2026-03-01'));

      expect(renewed.paidUntil).toBe('2026-04-10');
      expect(first).toMatchObject({
        status: BillStatus.CANCELLED,
        cancellationReason: 'This month was paid at the counter.',
      });
      expect(renewed.openBills).toEqual([expect.objectContaining({ billingPeriod: '2026-04-11', dueDate: '2026-04-10' })]);
    });

    it('keeps a partly paid bill for a month the renewal covered, flagged for review', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      await payBill(first.id, '2026-02-20', 500);

      const renewed = await passes().renewParkingPass(admin, sold.id, {}, day('2026-03-01'));

      expect(renewed.openBills).toEqual([
        expect.objectContaining({ id: first.id, needsReview: true, reviewReason: 'month-covered' }),
        expect.objectContaining({ billingPeriod: '2026-04-11', needsReview: false }),
      ]);
    });
  });

  describe('voiding the bill payment', () => {
    it('takes the month back and makes the reopened bill the waiting one again', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      const payment = await payBill(first.id, '2026-03-05');

      await payments().voidPayment(payment.id, { reason: 'Bounced' }, 'user-1');

      expect(first.status).toBe(BillStatus.UNPAID);
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-03-10'));
      expect(mockLedger.passPayments.filter((row) => row.billId)).toHaveLength(0);
      expect(mockLedger.openPassBills(sold.id).map((bill) => bill.id)).toEqual([first.id]);

      await payBill(first.id, '2026-03-06');
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-04-10'));
      expect(mockLedger.passPayments.filter((row) => row.billId === first.id)).toHaveLength(1);
    });

    it('falls back to the earlier anchor when the voided month had started the pass over', async () => {
      const sold = await passes().sellParkingPass(
        admin,
        { propertyId: PROPERTY_ID, vehicleTypeId: CAR_ID, plate: 'ABC-123', leaseId: 'lease-1' },
        day('2026-01-31'),
      );
      const [february] = mockLedger.openPassBills(sold.id);
      const lapsed = await payBill(february.id, '2026-03-10');
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-04-10'));

      await payments().voidPayment(lapsed.id, { reason: 'Wrong date' }, 'user-1');
      await payBill(february.id, '2026-02-28');

      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-03-31'));
    });

    it('refuses the void once the pass was renewed after that month', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      const payment = await payBill(first.id, '2026-03-05');
      await passes().renewParkingPass(admin, sold.id, {}, day('2026-03-08'));

      await expect(payments().voidPayment(payment.id, { reason: 'Bounced' }, 'user-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
    });
  });

  describe('refunds', () => {
    it('refuses a refund on a month paid through a bill with a coded 409, since bills have no credit path', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      await payBill(first.id, '2026-03-05');
      const billPaid = mockLedger.passPayments.find((row) => row.billId === first.id);

      const refusal = passes().refundParkingPassPayment(admin, billPaid?.id ?? '', { amount: 100, reason: 'Wrong car' });

      await expect(refusal).rejects.toBeInstanceOf(ConflictException);
      await expect(refusal).rejects.toMatchObject({
        response: {
          code: 'BILL_PAID_REFUND_UNSUPPORTED',
          message: "This month was paid through a bill. Bill refunds aren't supported yet.",
        },
      });
      expect(mockLedger.refunds).toHaveLength(0);
      expect(first.status).toBe(BillStatus.PAID);
    });

    it('still refunds a month paid at the terminal or office', async () => {
      const sold = await sellLinked();
      const sale = mockLedger.passPayments.find((row) => row.passId === sold.id && row.billId === null);

      await passes().refundParkingPassPayment(admin, sale?.id ?? '', { amount: 100, reason: 'Wrong car' });

      expect(mockLedger.refunds).toHaveLength(1);
    });
  });

  describe('bills raised by hand', () => {
    it('refuses the parking pass type on a manual bill or charge item', async () => {
      const bill = await validate(
        plainToInstance(CreateBillDTO, { type: BillType.PARKING_PASS, amount: 1500, dueDate: '2026-03-10' }),
      );
      const item = await validate(plainToInstance(CreateChargeItemDTO, { name: 'Parking', billType: BillType.PARKING_PASS }));

      expect(bill.map((error) => error.property)).toEqual(['type']);
      expect(item.map((error) => error.property)).toEqual(['billType']);
    });

    it('lets an edit resend a pass bill’s own type, but never change it', async () => {
      const bills = billsService();
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);

      expect(await validate(plainToInstance(UpdateBillDTO, { type: BillType.PARKING_PASS, amount: 1400 }))).toEqual([]);
      await bills.updateBill(first.id, { type: BillType.PARKING_PASS, amount: 1400 });
      expect(first.amount.toFixed(2)).toBe('1400.00');
      await expect(bills.updateBill(first.id, { type: BillType.OTHER })).rejects.toBeInstanceOf(BadRequestException);
      expect(first.type).toBe(BillType.PARKING_PASS);
    });

    it('will not cancel the waiting bill of an auto-renew pass, but cancels a hand-raised one', async () => {
      const bills = billsService();
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);

      await expect(bills.cancelBill(first.id, { reason: 'Not needed' })).rejects.toBeInstanceOf(ConflictException);
      expect(first.status).toBe(BillStatus.UNPAID);

      await passes().setParkingPassAutoRenew(sold.id, { autoRenew: false }, SOLD_ON);
      const billed = await passes().createParkingPassBill(sold.id, SOLD_ON);
      await bills.cancelBill(billed.openBills[0].id, { reason: 'Not needed' });
      expect(mockLedger.openPassBills(sold.id)).toHaveLength(0);

      // The cancelled bill stays on record and its month is free for a replacement.
      const again = await passes().createParkingPassBill(sold.id, SOLD_ON);
      expect(again.openBills).toEqual([expect.objectContaining({ billingPeriod: '2026-03-11' })]);
      expect(mockLedger.cancelledPassBills(sold.id)).toHaveLength(2);
    });
  });

  describe('backdating', () => {
    const sellOn = (startDate: string, link: { leaseId?: string; holderName?: string }) =>
      passes().sellParkingPass(
        admin,
        { propertyId: PROPERTY_ID, vehicleTypeId: CAR_ID, plate: 'LATE-1', startDate, ...link },
        SOLD_ON,
      );
    const cancelled = (passId: string) =>
      mockLedger
        .cancelledPassBills(passId)
        .map((bill) => [bill.billingPeriod?.toISOString().slice(0, 10), bill.cancellationReason]);

    it('starts a pass sold a few days late on its purchase date, and keeps when it was entered', async () => {
      const sold = await sellOn('2026-02-05', { holderName: 'Visitor' });

      expect(sold).toMatchObject({ paidUntil: '2026-03-05', valid: true, openBills: [] });
      expect(sold.payments).toEqual([
        expect.objectContaining({
          periodStart: '2026-02-05',
          periodEnd: '2026-03-05',
          anchorDay: 5,
          paidAt: day('2026-02-05'),
          shiftId: null,
        }),
      ]);
      expect(sold.payments[0].createdAt).toEqual(mockLedger.passPayments[0].createdAt);
      expect(sold.payments[0].createdAt).not.toEqual(sold.payments[0].paidAt);
    });

    it('dates a sale with no start date, or with today, by when it was entered', async () => {
      const [omitted, today] = [await sellLinked(), await sellOn('2026-02-10', { holderName: 'Visitor' })];

      for (const sold of [omitted, today]) {
        expect(sold.paidUntil).toBe('2026-03-10');
        expect(sold.payments[0].paidAt).toEqual(sold.payments[0].createdAt);
      }
    });

    it('saves an unlinked pass bought over 45 days ago as expired, with no bills', async () => {
      const sold = await sellOn('2025-12-20', { holderName: 'Visitor' });

      expect(sold).toMatchObject({ paidUntil: '2026-01-20', valid: false, autoRenew: false, openBills: [] });
      expect(mockLedger.bills).toHaveLength(0);
    });

    it('raises every overdue month of a linked pass bought over 45 days ago', async () => {
      const sold = await sellOn('2025-11-30', { leaseId: 'lease-1' });

      expect(sold).toMatchObject({ paidUntil: '2025-12-30', valid: false, autoRenew: true });
      expect(sold.openBills.map((bill) => [bill.billingPeriod, bill.dueDate])).toEqual([
        ['2025-12-31', '2025-12-30'],
        ['2026-01-31', '2026-01-30'],
      ]);
      await catchUp(sold.id, '2026-02-10');
      expect(mockLedger.openPassBills(sold.id)).toHaveLength(2);
    });

    it('continues a pass that was active on the payment date, though it lapsed since', async () => {
      const sold = await sellLinked();
      await catchUp(sold.id, '2026-04-20');

      const renewed = await passes().renewParkingPass(admin, sold.id, { paymentDate: '2026-03-08' }, day('2026-04-20'));

      expect(renewed.paidUntil).toBe('2026-04-10');
      expect(renewed.payments.at(-1)).toMatchObject({
        periodStart: '2026-03-11',
        periodEnd: '2026-04-10',
        anchorDay: 10,
        paidAt: day('2026-03-08'),
      });
      // The month after the one it paid came due since, and stays owed.
      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-04-11']);
      expect(cancelled(sold.id)).toEqual([['2026-03-11', 'This month was paid at the counter.']]);
    });

    it('continues a pass that was in its grace days on the payment date', async () => {
      mockLedger.graceDays = 5;
      const sold = await sellLinked();

      const renewed = await passes().renewParkingPass(admin, sold.id, { paymentDate: '2026-03-15' }, day('2026-03-28'));

      expect(renewed).toMatchObject({ paidUntil: '2026-04-10', valid: true });
      expect(renewed.payments.at(-1)).toMatchObject({ periodStart: '2026-03-11', paidAt: day('2026-03-15') });
    });

    it('starts a pass over on the payment date when it had lapsed by then', async () => {
      const sold = await sellOn('2025-12-20', { holderName: 'Visitor' });

      const renewed = await passes().renewParkingPass(admin, sold.id, { paymentDate: '2026-02-03' }, SOLD_ON);

      expect(renewed).toMatchObject({ paidUntil: '2026-03-03', valid: true, openBills: [] });
      expect(renewed.payments.at(-1)).toMatchObject({
        periodStart: '2026-02-03',
        periodEnd: '2026-03-03',
        anchorDay: 3,
        paidAt: day('2026-02-03'),
      });
    });

    it('leaves the same bills owed as a restart entered on its own day', async () => {
      const onTime = await sellLinked('ON-TIME');
      await catchUp(onTime.id, '2026-04-25');
      await passes().renewParkingPass(admin, onTime.id, {}, day('2026-04-25'));
      await catchUp(onTime.id, '2026-06-30');

      const late = await sellLinked('LATE-1');
      await catchUp(late.id, '2026-06-30');
      expect(periods(mockLedger.openPassBills(late.id))).toEqual(['2026-03-11', '2026-04-11', '2026-05-11', '2026-06-11']);
      const renewed = await passes().renewParkingPass(admin, late.id, { paymentDate: '2026-04-25' }, day('2026-06-30'));

      expect(renewed).toMatchObject({ paidUntil: '2026-05-25', valid: false });
      expect(periods(mockLedger.openPassBills(late.id))).toEqual(['2026-03-11', '2026-05-26', '2026-06-26']);
      expect(periods(mockLedger.openPassBills(onTime.id))).toEqual(periods(mockLedger.openPassBills(late.id)));
      const startedOver = 'The pass started over on an earlier payment date, so its later months are billed on new dates.';
      expect(cancelled(late.id)).toEqual([
        ['2026-04-11', 'This month was paid at the counter.'],
        ['2026-05-11', startedOver],
        ['2026-06-11', startedOver],
      ]);
    });

    it('keeps a later month someone already paid part of when the pass starts over', async () => {
      const sold = await sellLinked();
      await catchUp(sold.id, '2026-05-20');
      const may = mockLedger.openPassBills(sold.id)[2];
      await payBill(may.id, '2026-05-20', 500);

      await passes().renewParkingPass(admin, sold.id, { paymentDate: '2026-04-25' }, day('2026-05-20'));

      expect(mockLedger.openPassBills(sold.id).map((bill) => bill.id)).toContain(may.id);
    });
  });

  describe('unpaid months', () => {
    it('bills every month that comes due while the earlier ones stay unpaid', async () => {
      const sold = await sellLinked();

      await catchUp(sold.id, '2026-05-10');

      expect(mockLedger.openPassBills(sold.id)).toEqual([
        expect.objectContaining({ billingPeriod: day('2026-03-11'), dueDate: day('2026-03-10') }),
        expect.objectContaining({ billingPeriod: day('2026-04-11'), dueDate: day('2026-04-10') }),
        expect.objectContaining({ billingPeriod: day('2026-05-11'), dueDate: day('2026-05-10') }),
      ]);
    });

    it('raises a month on its due date and not before, and never twice', async () => {
      const sold = await sellLinked();

      await catchUp(sold.id, '2026-04-09');
      expect(mockLedger.openPassBills(sold.id)).toHaveLength(1);
      await catchUp(sold.id, '2026-04-10');
      await catchUp(sold.id, '2026-04-10');

      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-03-11', '2026-04-11']);
    });

    it('backfills a pass that is behind with no bill at all', async () => {
      const sold = await sellLinked();
      mockLedger.bills = [];

      await catchUp(sold.id, '2026-05-20');

      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-03-11', '2026-04-11', '2026-05-11']);
    });

    it('keeps the month ends of a pass sold on the 31st', async () => {
      const sold = await passes().sellParkingPass(
        admin,
        { propertyId: PROPERTY_ID, vehicleTypeId: CAR_ID, plate: 'ABC-123', leaseId: 'lease-1' },
        day('2026-01-31'),
      );

      await catchUp(sold.id, '2026-04-30');

      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-03-01', '2026-04-01', '2026-05-01']);
    });

    it('does not move later months when staff edit a due date', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      await billsService().updateBill(first.id, { dueDate: '2026-03-25' });

      await catchUp(sold.id, '2026-04-10');

      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-03-11', '2026-04-11']);
    });

    it('stops at the end of the linked lease', async () => {
      mockLedger.addLease('lease-short', 'resident-2', day('2026-04-20'));
      const sold = await sellLinked('ABC-123', { leaseId: 'lease-short' });

      await catchUp(sold.id, '2026-06-20');

      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-03-11', '2026-04-11']);
    });

    it('raises no due months for an unlinked pass', async () => {
      const sold = await passes().sellParkingPass(
        admin,
        { propertyId: PROPERTY_ID, vehicleTypeId: CAR_ID, plate: 'WALK-1', holderName: 'Visitor' },
        SOLD_ON,
      );

      await catchUp(sold.id, '2026-06-20');

      expect(mockLedger.bills).toHaveLength(0);
    });

    it('buys the bill’s own month when an earlier one is paid late, and keeps the later ones owed', async () => {
      const sold = await sellLinked();
      await catchUp(sold.id, '2026-05-20');
      const [march, april, may] = mockLedger.openPassBills(sold.id);

      await payBill(april.id, '2026-05-21');
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-05-10'));
      await payBill(march.id, '2026-05-22');

      expect(mockLedger.passPayments.find((row) => row.billId === march.id)).toMatchObject({
        periodStart: day('2026-03-11'),
        periodEnd: day('2026-04-10'),
      });
      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-05-10'));
      expect(mockLedger.openPassBills(sold.id).map((bill) => bill.id)).toEqual([may.id]);
    });

    it('cancels an earlier unpaid month without raising it again, and refuses the one that keeps it renewing', async () => {
      const sold = await sellLinked();
      await catchUp(sold.id, '2026-05-20');
      const [march, april, may] = mockLedger.openPassBills(sold.id);

      await billsService().cancelBill(march.id, { reason: 'Away that month' });
      await expect(billsService().cancelBill(may.id, { reason: 'Away that month' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      await catchUp(sold.id, '2026-05-21');

      expect(mockLedger.openPassBills(sold.id).map((bill) => bill.id)).toEqual([april.id, may.id]);
    });

    it('keeps months that already started owed when the pass ends, and raises none after', async () => {
      const sold = await sellLinked();
      await catchUp(sold.id, '2026-05-20');
      clockTo('2026-05-20');

      const ended = await passes().endParkingPass(admin, sold.id, { reason: 'Moved out' }, day('2026-05-20'));
      await catchUp(sold.id, '2026-08-20');

      expect(ended.openBills.map((bill) => [bill.billingPeriod, bill.needsReview])).toEqual([
        ['2026-03-11', false],
        ['2026-04-11', false],
        ['2026-05-11', false],
      ]);
      expect(mockLedger.openPassBills(sold.id)).toHaveLength(3);
      expect(mockLedger.cancelledPassBills(sold.id)).toHaveLength(0);
    });

    it('bills months that came due before the pass ended when the daily run had not', async () => {
      const sold = await sellLinked();

      await passes().endParkingPass(admin, sold.id, { reason: 'Moved out' }, day('2026-04-20'));

      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-03-11', '2026-04-11']);
    });

    it('cancels only the month a counter renewal paid', async () => {
      const sold = await sellLinked();
      await catchUp(sold.id, '2026-05-20');

      const renewed = await passes().renewParkingPass(admin, sold.id, {}, day('2026-05-20'));

      expect(renewed.paidUntil).toBe('2026-06-20');
      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-03-11', '2026-04-11', '2026-06-21']);
      expect(mockLedger.cancelledPassBills(sold.id)).toEqual([
        expect.objectContaining({
          billingPeriod: day('2026-05-11'),
          cancellationReason: 'This month was paid at the counter.',
        }),
      ]);
      expect(mockLedger.auditEvents).toEqual([
        expect.objectContaining({
          action: AuditAction.BILL_CANCELLED,
          actorUserId: null,
          after: expect.objectContaining({
            tenant: 'Ada Santos',
            unit: '101',
            dueDate: '2026-05-10',
            reason: 'This month was paid at the counter.',
          }) as unknown,
        }),
      ]);
    });

    it('keeps due months owed when auto-renew goes off, and skips the months it was off for', async () => {
      const service = passes();
      const sold = await sellLinked();
      await catchUp(sold.id, '2026-04-20');

      const off = await service.setParkingPassAutoRenew(sold.id, { autoRenew: false }, day('2026-04-20'));
      expect(off.openBills.map((bill) => bill.billingPeriod)).toEqual(['2026-03-11', '2026-04-11']);
      expect(off.openBills.every((bill) => !bill.needsReview)).toBe(true);
      await catchUp(sold.id, '2026-07-20');
      expect(mockLedger.openPassBills(sold.id)).toHaveLength(2);

      await service.setParkingPassAutoRenew(sold.id, { autoRenew: true }, day('2026-07-20'));
      await catchUp(sold.id, '2026-07-21');
      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-03-11', '2026-04-11', '2026-07-11']);
    });

    it('extends the pass when a bill for a month the counter already sold is paid anyway', async () => {
      const sold = await sellLinked();
      const [first] = mockLedger.passBills(sold.id);
      await payBill(first.id, '2026-02-20', 500);
      await passes().renewParkingPass(admin, sold.id, {}, day('2026-03-01'));

      await payBill(first.id, '2026-03-02', 1000);

      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-05-10'));
      expect(periods(mockLedger.openPassBills(sold.id))).toEqual(['2026-05-11']);
      expect(mockLedger.cancelledPassBills(sold.id)).toEqual([
        expect.objectContaining({
          billingPeriod: day('2026-04-11'),
          cancellationReason: 'This month was paid through another parking pass bill.',
        }),
      ]);
    });

    it('keeps later due months owed when an earlier payment is voided', async () => {
      const sold = await sellLinked();
      await catchUp(sold.id, '2026-04-20');
      const [march, april] = mockLedger.openPassBills(sold.id);
      const payment = await payBill(march.id, '2026-04-21');

      await payments().voidPayment(payment.id, { reason: 'Bounced' }, 'user-1');

      expect(mockLedger.pass(sold.id).paidUntil).toEqual(day('2026-03-10'));
      expect(mockLedger.openPassBills(sold.id).map((bill) => bill.id)).toEqual([march.id, april.id]);
    });
  });
});
