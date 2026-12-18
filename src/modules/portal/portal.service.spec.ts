import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { verifyPassword } from 'better-auth/crypto';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { PaymentSubmissionsService } from '../payment-submissions/payment-submissions.service';
import { PaymentDestinationsService } from '../payment-destinations/payment-destinations.service';
import { PrivacyConsentsService } from '../privacy/privacy-consents.service';
import { CONFIRMED_PAYMENT_SETTLEMENT_SELECT } from '../bills/confirmed-payment.const';
import { FilterPortalBillsDTO } from './dto/filter-portal-bills.dto';
import { PortalService } from './portal.service';
import type { PortalAccountContext } from './portal-session.service';

jest.mock('better-auth/crypto', () => ({
  hashPassword: jest.fn(),
  verifyPassword: jest.fn(),
}));

describe('PortalService', () => {
  const client = {
    paymentSubmission: { findFirst: jest.fn() },
    payment: { findFirst: jest.fn(), findMany: jest.fn() },
    bill: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    lease: { findMany: jest.fn(), findFirst: jest.fn() },
    unitOwnership: { findMany: jest.fn(), findFirst: jest.fn() },
    paymentDestination: { findFirst: jest.fn() },
  };
  const prisma = { organization: { findUnique: jest.fn() } };
  const destinations = { getEffectiveDestinations: jest.fn() };
  const privacyStatus = {
    id: 'notice-v2',
    version: 2,
    publishedAt: new Date('2026-11-20T01:00:00Z'),
    publicUrl: 'http://localhost:4200/privacy/brickstone',
    consentRequired: true,
  };
  const privacyConsents = { getPortalStatus: jest.fn() };
  const service = new PortalService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    {} as PaymentSubmissionsService,
    destinations as unknown as PaymentDestinationsService,
    privacyConsents as unknown as PrivacyConsentsService,
  );
  const ctx: PortalAccountContext = {
    userId: 'user-1',
    residentId: 'resident-1',
    organizationId: 'org-1',
    email: 'ada@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.organization.findUnique.mockResolvedValue({ id: 'org-1', name: 'Brickstone', logo: null });
    privacyConsents.getPortalStatus.mockResolvedValue(privacyStatus);
  });

  it('tells Residence Care whether the resident still has to agree to the current notice', async () => {
    client.lease.findFirst.mockResolvedValue(null);
    client.unitOwnership.findFirst.mockResolvedValue(null);

    const me = await service.getMe(ctx);

    expect(privacyConsents.getPortalStatus).toHaveBeenCalledWith(ctx);
    expect(me.privacyNotice).toEqual(privacyStatus);
  });

  it('keeps the lease residence response unchanged', async () => {
    client.lease.findFirst.mockResolvedValue({
      id: 'lease-1',
      unit: { id: 'unit-1', unitNo: '102', property: { id: 'property-1', name: 'Brickstone' } },
    });

    const me = await service.getMe(ctx);

    expect(me.residence).toEqual({
      leaseId: 'lease-1',
      propertyId: 'property-1',
      propertyName: 'Brickstone',
      unitId: 'unit-1',
      unitNo: '102',
    });
    expect(client.unitOwnership.findFirst).not.toHaveBeenCalled();
  });

  it('returns an ownership residence with no rent or lease fields for a condo owner', async () => {
    client.lease.findFirst.mockResolvedValue(null);
    client.unitOwnership.findFirst.mockResolvedValue({
      id: 'ownership-1',
      startDate: new Date('2026-01-15'),
      unit: { id: 'unit-301', unitNo: '301', property: { id: 'condo-1', name: 'Mariposa' } },
    });

    const me = await service.getMe(ctx);

    expect(me.residence).toEqual({
      ownershipId: 'ownership-1',
      startDate: new Date('2026-01-15'),
      propertyId: 'condo-1',
      propertyName: 'Mariposa',
      unitId: 'unit-301',
      unitNo: '301',
    });
    expect(me.residence).not.toHaveProperty('leaseId');
    expect(me.residence).not.toHaveProperty('monthlyRent');
  });

  it('hides another tenant submission as not found', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(null);

    await expect(service.getSubmission(ctx, 'other-sub')).rejects.toBeInstanceOf(NotFoundException);
    expect(client.paymentSubmission.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'other-sub', residentId: 'resident-1', bill: { status: { not: 'CANCELLED' } } } }),
    );
  });

  it('hides another tenant payment as not found', async () => {
    client.payment.findFirst.mockResolvedValue(null);

    await expect(service.getPayment(ctx, 'other-pay')).rejects.toBeInstanceOf(NotFoundException);
    expect(client.payment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'other-pay', bill: { residentId: 'resident-1' }, voidedAt: null },
      }),
    );
  });

  it('hides another tenant bill as not found', async () => {
    client.bill.findFirst.mockResolvedValue(null);

    await expect(service.getBill(ctx, 'other-bill')).rejects.toBeInstanceOf(NotFoundException);
    expect(client.bill.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'other-bill', residentId: 'resident-1', status: { not: 'CANCELLED' } } }),
    );
  });

  it('hides another tenant proof as not found', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(null);

    await expect(service.streamSubmissionProof(ctx, 'other-sub')).rejects.toBeInstanceOf(NotFoundException);
    expect(client.paymentSubmission.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'other-sub', residentId: 'resident-1', bill: { status: { not: 'CANCELLED' } } } }),
    );
  });

  it('hides a destination that is not effective for this tenant', async () => {
    client.paymentDestination.findFirst.mockResolvedValue({
      id: 'dest-other',
      isEnabled: true,
      qrImageKey: 'payment-destination-qr/x.png',
    });
    client.lease.findMany.mockResolvedValue([{ unit: { propertyId: 'prop-1' } }]);
    client.unitOwnership.findMany.mockResolvedValue([]);
    destinations.getEffectiveDestinations.mockResolvedValue([{ id: 'dest-own' }]);

    await expect(service.streamDestinationQr(ctx, 'dest-other')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('names the bill each confirmed payment paid, and marks a deposit bill', async () => {
    const payment = {
      id: 'payment-1',
      amount: new Prisma.Decimal(15000),
      paidOn: new Date('2026-12-01'),
      method: 'CASH',
      destinationId: null,
      destination: null,
      checkNumber: null,
      checkBank: null,
      checkDate: null,
      referenceNo: null,
      notes: 'Security deposit',
      acknowledgementNo: 'AR-2026-000001',
      receiptKey: null,
      source: 'STAFF',
      voidedAt: null,
      voidReason: null,
      createdByUserId: 'user-9',
      billId: 'bill-9',
      submissionId: null,
      createdAt: new Date('2026-12-01T02:00:00Z'),
    };
    client.payment.findMany.mockResolvedValue([
      { ...payment, bill: { id: 'bill-9', type: 'OTHER', chargeName: 'Security Deposit', isDeposit: true } },
      { ...payment, id: 'payment-2', bill: { id: 'bill-1', type: 'RENT', chargeName: null, isDeposit: false } },
    ]);

    const payments = await service.getPayments(ctx);

    expect(client.payment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { bill: { residentId: 'resident-1' }, voidedAt: null } }),
    );
    expect(payments.map((row) => row.bill)).toEqual([
      { id: 'bill-9', type: 'OTHER', chargeName: 'Security Deposit', label: 'Security Deposit', isDeposit: true },
      { id: 'bill-1', type: 'RENT', chargeName: null, label: 'Rent', isDeposit: false },
    ]);
    expect(payments[0]).toMatchObject({ id: 'payment-1', acknowledgementNo: 'AR-2026-000001', isVoided: false });
  });

  describe('bill responses Residence Care reads', () => {
    /** A bill row as the database returns it now, with the columns this work added. */
    const billRow = {
      id: 'bill-1',
      type: 'RENT',
      amount: new Prisma.Decimal(4500),
      dueDate: new Date('2026-11-05'),
      status: 'UNPAID',
      paidAt: null,
      notes: null,
      chargeName: null,
      utilityDetail: null,
      residentId: 'resident-1',
      leaseId: 'lease-1',
      billingPeriod: new Date('2026-11-01'),
      payments: [{ amount: new Prisma.Decimal(1000), paidOn: new Date('2026-10-20T00:00:00.000Z'), voidedAt: null }],
      submissions: [],
      lease: {
        id: 'lease-1',
        rentCharges: null,
        unit: { unitNo: '102', property: { id: 'property-1', name: 'Brickstone' } },
      },
    };

    it('keeps GET /portal/bills to its fields, plus the latest confirmed payment date', async () => {
      client.bill.findMany.mockResolvedValue([billRow]);
      client.bill.count.mockResolvedValue(1);

      const page = await service.getBills(ctx, Object.assign(new FilterPortalBillsDTO(), { page: 1, limit: 10 }));

      expect(client.bill.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { residentId: 'resident-1', status: { not: 'CANCELLED' } },
          include: {
            payments: CONFIRMED_PAYMENT_SETTLEMENT_SELECT,
            submissions: {
              orderBy: { createdAt: 'desc' },
              select: { id: true, status: true, amount: true },
              take: 1,
            },
          },
        }),
      );
      expect(Object.keys(page.data[0] as object).sort()).toEqual(
        [
          'amount',
          'balance',
          'chargeName',
          'dueDate',
          'id',
          // Added with deposit tracking: Residence Care shows a paid deposit as held.
          'isDeposit',
          'label',
          'latestSubmission',
          'notes',
          'paidAmount',
          'paidAt',
          'pendingSubmission',
          'settledOn',
          'status',
          'type',
        ],
      );
      expect((page.data[0] as { settledOn: Date }).settledOn).toEqual(new Date('2026-10-20T00:00:00.000Z'));
    });

    it('uses the latest confirmed payment date and null when none are confirmed', async () => {
      client.bill.findMany.mockResolvedValue([
        {
          ...billRow,
          payments: [
            { amount: new Prisma.Decimal(1000), paidOn: new Date('2026-10-01T00:00:00.000Z') },
            { amount: new Prisma.Decimal(3500), paidOn: new Date('2026-11-05T00:00:00.000Z') },
          ],
        },
      ]);
      client.bill.count.mockResolvedValue(1);

      const page = await service.getBills(ctx, Object.assign(new FilterPortalBillsDTO(), { page: 1, limit: 10 }));

      expect((page.data[0] as { settledOn: Date }).settledOn).toEqual(new Date('2026-11-05T00:00:00.000Z'));

      client.bill.findMany.mockResolvedValue([{ ...billRow, payments: [] }]);
      const empty = await service.getBills(ctx, Object.assign(new FilterPortalBillsDTO(), { page: 1, limit: 10 }));
      expect((empty.data[0] as { settledOn: Date | null }).settledOn).toBeNull();
    });

    it('keeps GET /portal/bills/:id to the fields it has always returned', async () => {
      client.bill.findFirst.mockResolvedValue(billRow);

      const bill = await service.getBill(ctx, 'bill-1');

      expect(Object.keys(bill).sort()).toEqual(
        [
          'amount',
          'balance',
          'chargeName',
          'dueDate',
          'id',
          'isDeposit',
          'label',
          'lease',
          'notes',
          'paidAmount',
          'paidAt',
          'payments',
          'status',
          'submissions',
          'type',
          'utilityDetail',
        ],
      );
      expect(Object.keys((bill as { lease?: object }).lease ?? {}).sort()).toEqual(['id', 'rentCharges', 'unit']);
      expect(bill.balance.toNumber()).toBe(3500);
    });

    it.each([
      [{ type: 'OTHER', chargeName: 'Late fee' }, 'Late fee'],
      [{ type: 'RENT', chargeName: null }, 'Rent'],
      [{ type: 'PARKING_PASS', chargeName: null }, 'Parking pass'],
      [{ type: 'PARKING_PASS', chargeName: 'Parking pass ABC 1234' }, 'Parking pass ABC 1234'],
    ])('labels %o as %s on both the list and the detail, with its notes', async (fields, label) => {
      const row = { ...billRow, ...fields, notes: 'Waived half per manager' };
      client.bill.findMany.mockResolvedValue([row]);
      client.bill.count.mockResolvedValue(1);
      client.bill.findFirst.mockResolvedValue(row);

      const page = await service.getBills(ctx, Object.assign(new FilterPortalBillsDTO(), { page: 1, limit: 10 }));
      const detail = await service.getBill(ctx, 'bill-1');

      for (const bill of [page.data[0], detail]) {
        expect(bill).toMatchObject({ chargeName: fields.chargeName, label, notes: 'Waived half per manager' });
      }
    });

    it('shows an owner bill through ownership without rent or lease data', async () => {
      client.bill.findFirst.mockResolvedValue({
        ...billRow,
        type: 'ASSOCIATION_DUES',
        leaseId: null,
        ownershipId: 'ownership-1',
        lease: null,
        ownership: {
          id: 'ownership-1',
          startDate: new Date('2026-01-15'),
          unit: { unitNo: '301', property: { id: 'condo-1', name: 'Mariposa' } },
        },
      });

      const bill = await service.getBill(ctx, 'bill-1');

      expect(bill).not.toHaveProperty('lease');
      expect(bill).toHaveProperty('ownership.id', 'ownership-1');
      expect(bill).not.toHaveProperty('rentCharges');
      expect((bill as { ownership: object }).ownership).not.toHaveProperty('rentCharges');
    });
  });

  it('rejects a wrong current password as a client error, not an expired session', async () => {
    const prisma = { account: { findFirst: jest.fn() } };
    const passwordService = new PortalService(
      prisma as unknown as PrismaService,
      { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
      {} as PaymentSubmissionsService,
      destinations as unknown as PaymentDestinationsService,
      privacyConsents as unknown as PrivacyConsentsService,
    );
    prisma.account.findFirst.mockResolvedValue({ id: 'acc-1', password: 'hash' });
    jest.mocked(verifyPassword).mockResolvedValue(false);

    await expect(
      passwordService.changePassword(ctx, 'wrong-temp', 'new-password', 'session-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
