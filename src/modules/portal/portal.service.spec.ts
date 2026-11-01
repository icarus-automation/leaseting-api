import { BadRequestException, NotFoundException } from '@nestjs/common';
import { verifyPassword } from 'better-auth/crypto';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { PaymentSubmissionsService } from '../payment-submissions/payment-submissions.service';
import { PaymentDestinationsService } from '../payment-destinations/payment-destinations.service';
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
    bill: { findFirst: jest.fn() },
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
        where: { id: 'other-pay', bill: { lease: { residentId: 'resident-1' } }, voidedAt: null },
      }),
    );
  });

  it('hides another tenant bill as not found', async () => {
    client.bill.findFirst.mockResolvedValue(null);

    await expect(service.getBill(ctx, 'other-bill')).rejects.toBeInstanceOf(NotFoundException);
    expect(client.bill.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'other-bill', lease: { residentId: 'resident-1' } } }),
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
