import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { verifyPassword } from 'better-auth/crypto';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { PaymentSubmissionsService } from '../payment-submissions/payment-submissions.service';
import { PaymentDestinationsService } from '../payment-destinations/payment-destinations.service';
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
    payment: { findFirst: jest.fn() },
    bill: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    lease: { findMany: jest.fn() },
    paymentDestination: { findFirst: jest.fn() },
  };
  const destinations = { getEffectiveDestinations: jest.fn() };
  const service = new PortalService(
    {} as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    {} as PaymentSubmissionsService,
    destinations as unknown as PaymentDestinationsService,
  );
  const ctx: PortalAccountContext = {
    userId: 'user-1',
    residentId: 'resident-1',
    organizationId: 'org-1',
    mustChangePassword: false,
    email: 'ada@example.com',
    firstName: 'Ada',
    lastName: 'Lovelace',
  };

  beforeEach(() => jest.clearAllMocks());

  it('hides another tenant submission as not found', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(null);

    await expect(service.getSubmission(ctx, 'other-sub')).rejects.toBeInstanceOf(NotFoundException);
    expect(client.paymentSubmission.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'other-sub', residentId: 'resident-1' } }),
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
      expect.objectContaining({ where: { id: 'other-bill', residentId: 'resident-1' } }),
    );
  });

  it('hides another tenant proof as not found', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(null);

    await expect(service.streamSubmissionProof(ctx, 'other-sub')).rejects.toBeInstanceOf(NotFoundException);
    expect(client.paymentSubmission.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'other-sub', residentId: 'resident-1' } }),
    );
  });

  it('hides a destination that is not effective for this tenant', async () => {
    client.paymentDestination.findFirst.mockResolvedValue({
      id: 'dest-other',
      isEnabled: true,
      qrImageKey: 'payment-destination-qr/x.png',
    });
    client.lease.findMany.mockResolvedValue([{ unit: { propertyId: 'prop-1' } }]);
    destinations.getEffectiveDestinations.mockResolvedValue([{ id: 'dest-own' }]);

    await expect(service.streamDestinationQr(ctx, 'dest-other')).rejects.toBeInstanceOf(NotFoundException);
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
      utilityDetail: null,
      residentId: 'resident-1',
      leaseId: 'lease-1',
      billingPeriod: new Date('2026-11-01'),
      payments: [{ amount: new Prisma.Decimal(1000), voidedAt: null }],
      submissions: [],
      lease: {
        id: 'lease-1',
        rentCharges: null,
        unit: { unitNo: '102', property: { id: 'property-1', name: 'Brickstone' } },
      },
    };

    it('keeps GET /portal/bills to the fields it has always returned', async () => {
      client.bill.findMany.mockResolvedValue([billRow]);
      client.bill.count.mockResolvedValue(1);

      const page = await service.getBills(ctx, Object.assign(new FilterPortalBillsDTO(), { page: 1, limit: 10 }));

      expect(client.bill.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { residentId: 'resident-1' } }),
      );
      expect(Object.keys(page.data[0] as object).sort()).toEqual(
        ['amount', 'balance', 'dueDate', 'id', 'latestSubmission', 'paidAmount', 'paidAt', 'pendingSubmission', 'status', 'type'],
      );
    });

    it('keeps GET /portal/bills/:id to the fields it has always returned', async () => {
      client.bill.findFirst.mockResolvedValue(billRow);

      const bill = await service.getBill(ctx, 'bill-1');

      expect(Object.keys(bill).sort()).toEqual(
        ['amount', 'balance', 'dueDate', 'id', 'lease', 'notes', 'paidAmount', 'paidAt', 'payments', 'status', 'submissions', 'type', 'utilityDetail'],
      );
      expect(Object.keys(bill.lease ?? {}).sort()).toEqual(['id', 'rentCharges', 'unit']);
      expect(bill.balance.toNumber()).toBe(3500);
    });
  });

  it('rejects a wrong current password as a client error, not an expired session', async () => {
    const prisma = { account: { findFirst: jest.fn() } };
    const passwordService = new PortalService(
      prisma as unknown as PrismaService,
      { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
      {} as PaymentSubmissionsService,
      destinations as unknown as PaymentDestinationsService,
    );
    prisma.account.findFirst.mockResolvedValue({ id: 'acc-1', password: 'hash' });
    jest.mocked(verifyPassword).mockResolvedValue(false);

    await expect(
      passwordService.changePassword(ctx, 'wrong-temp', 'new-password', 'session-1'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
