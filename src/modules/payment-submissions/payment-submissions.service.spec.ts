import { ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PaymentDestinationType, PaymentMethod, PaymentSubmissionStatus, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { PaymentSubmissionsService } from './payment-submissions.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { destinationResponse, paymentDestinationsServiceFor } from '../payment-destinations/payment-destinations.fixture';
import type { PaymentDestinationResponse } from '../payment-destinations/payment-destinations.service';

describe('PaymentSubmissionsService', () => {
  const tx = {
    $executeRaw: jest.fn(),
    payment: { create: jest.fn(), aggregate: jest.fn() },
    paymentSubmission: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
    acknowledgementCounter: { upsert: jest.fn().mockResolvedValue({ value: 1 }) },
    bill: { findFirst: jest.fn(), findUnique: jest.fn(), findFirstOrThrow: jest.fn(), findMany: jest.fn(), update: jest.fn(), count: jest.fn() },
    organization: { findUnique: jest.fn() },
    kitEvent: { updateMany: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((fn: (t: unknown) => unknown) => fn(tx)) };
  const client = {
    bill: { findFirst: jest.fn() },
    paymentSubmission: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      count: jest.fn(),
      update: jest.fn(),
    },
  };
  const storage = { uploadObject: jest.fn(), deleteObject: jest.fn() };

  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const effectiveDestinations = jest.fn<Promise<PaymentDestinationResponse[]>, [string]>();
  const service = new PaymentSubmissionsService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
    audit as never,
    paymentDestinationsServiceFor(effectiveDestinations),
  );
  const gcash = destinationResponse({ id: 'dest-1', displayName: 'GCash', accountName: 'Ada', accountNumber: '0917' });

  const submission = {
    id: 'sub-1',
    status: PaymentSubmissionStatus.PENDING_REVIEW,
    amount: new Prisma.Decimal(40),
    paidOn: new Date('2026-08-01'),
    referenceNo: null,
    residentNote: null,
    destinationName: 'GCash',
    accountName: 'Ada',
    accountNumber: '0917',
    destinationId: 'dest-1',
    rejectionReason: null,
    reviewedAt: null,
    reviewedByUserId: null,
    cancelledAt: null,
    billId: 'bill-1',
    leaseId: 'lease-1',
    ownershipId: null,
    residentId: 'resident-1',
    proofKey: 'payment-proofs/a.png',
    proofMime: 'image/png',
    proofBytes: 12,
    createdAt: new Date(),
    updatedAt: new Date(),
    resident: { id: 'resident-1', firstName: 'Ada', lastName: 'Lovelace' },
    bill: {
      id: 'bill-1',
      type: 'RENT',
      amount: new Prisma.Decimal(100),
      dueDate: new Date(),
      status: 'UNPAID',
      lease: { unit: { unitNo: '1A', property: { id: 'p1', name: 'Home' } } },
      ownership: null,
    },
    payment: null,
  };

  beforeEach(() => jest.clearAllMocks());

  it('filters the review queue by search, bill, amount and paid-on day', async () => {
    client.paymentSubmission.findMany.mockResolvedValue([]);
    client.paymentSubmission.count.mockResolvedValue(0);

    await service.getAllSubmissions({
      page: 1,
      limit: 10,
      q: 'gcash',
      propertyId: 'property-1',
      billType: 'RENT',
      amountMin: 1000,
      amountMax: 5000,
      paidFrom: '2026-11-01',
      paidTo: '2026-11-30',
      status: PaymentSubmissionStatus.PENDING_REVIEW,
    });

    expect(client.paymentSubmission.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: PaymentSubmissionStatus.PENDING_REVIEW,
          amount: { gte: 1000, lte: 5000 },
          paidOn: { gte: new Date('2026-11-01'), lte: new Date('2026-11-30') },
          AND: [
            { bill: { OR: [{ lease: { unit: { propertyId: 'property-1' } } }, { ownership: { unit: { propertyId: 'property-1' } } }] } },
            { bill: { type: 'RENT' } },
            {
              AND: [
                {
                  OR: [
                    { resident: { OR: [{ firstName: { contains: 'gcash', mode: 'insensitive' } }, { lastName: { contains: 'gcash', mode: 'insensitive' } }] } },
                    { referenceNo: { contains: 'gcash', mode: 'insensitive' } },
                    { destinationName: { contains: 'gcash', mode: 'insensitive' } },
                    { accountName: { contains: 'gcash', mode: 'insensitive' } },
                  ],
                },
              ],
            },
          ],
        },
      }),
    );
  });

  it('rejects cancellation by a different tenant', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);

    await expect(service.cancelResidentSubmission('other-resident', 'sub-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('cancels a pending submission without deleting history', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.update.mockResolvedValue({
      ...submission,
      status: PaymentSubmissionStatus.CANCELLED,
      cancelledAt: new Date(),
    });

    const result = await service.cancelResidentSubmission('resident-1', 'sub-1');

    expect(result.status).toBe(PaymentSubmissionStatus.CANCELLED);
    expect(storage.deleteObject).not.toHaveBeenCalled();
  });

  it('requires a rejection reason and creates no payment', async () => {
    await expect(service.rejectSubmission('sub-1', '   ', 'admin-1')).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('maps a unique-pending conflict to a conflict error', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(null);
    client.bill.findFirst.mockResolvedValue({
      id: 'bill-1',
      amount: new Prisma.Decimal(100),
      leaseId: 'lease-1',
      lease: { id: 'lease-1', unit: { propertyId: 'prop-1' } },
    });
    effectiveDestinations.mockResolvedValue([gcash]);
    storage.uploadObject.mockResolvedValue('payment-proofs/a.png');
    tx.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(0) } });
    const unique = Object.assign(new Error('unique'), {
      code: 'P2002',
    }) as Prisma.PrismaClientKnownRequestError;
    Object.setPrototypeOf(unique, Prisma.PrismaClientKnownRequestError.prototype);
    tx.paymentSubmission.create.mockRejectedValue(unique);

    await expect(
      service.createResidentSubmission(
        'resident-1',
        {
          billId: 'bill-1',
          destinationId: 'dest-1',
          amount: 40,
          paidOn: '2026-08-01',
        },
        { mimetype: 'image/png', size: 12 } as Express.Multer.File,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not create a Payment while a submission is pending', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(null);
    client.bill.findFirst.mockResolvedValue({
      id: 'bill-1',
      amount: new Prisma.Decimal(100),
      leaseId: 'lease-1',
      lease: { id: 'lease-1', unit: { propertyId: 'prop-1' } },
    });
    effectiveDestinations.mockResolvedValue([gcash]);
    storage.uploadObject.mockResolvedValue('payment-proofs/a.png');
    tx.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(0) } });
    tx.paymentSubmission.create.mockResolvedValue(submission);

    await service.createResidentSubmission(
      'resident-1',
      { billId: 'bill-1', destinationId: 'dest-1', amount: 40, paidOn: '2026-08-01' },
      { mimetype: 'image/png', size: 12 } as Express.Multer.File,
    );

    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('checks the destination against the ones the resident is offered for the bill property', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(null);
    client.bill.findFirst.mockResolvedValue({
      id: 'bill-1',
      amount: new Prisma.Decimal(100),
      leaseId: 'lease-1',
      lease: { id: 'lease-1', unit: { propertyId: 'prop-1' } },
    });
    effectiveDestinations.mockResolvedValue([gcash]);
    storage.uploadObject.mockResolvedValue('payment-proofs/a.png');
    tx.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(0) } });
    tx.paymentSubmission.create.mockResolvedValue(submission);

    await service.createResidentSubmission(
      'resident-1',
      { billId: 'bill-1', destinationId: 'dest-1', amount: 40, paidOn: '2026-08-01' },
      { mimetype: 'image/png', size: 12 } as Express.Multer.File,
    );

    expect(effectiveDestinations).toHaveBeenCalledWith('prop-1');
    expect(tx.paymentSubmission.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          destinationId: 'dest-1',
          destinationName: 'GCash',
          accountName: 'Ada',
          accountNumber: '0917',
        }) as object,
      }),
    );
  });

  it.each([
    ['is disabled', 'dest-disabled'],
    ['belongs to another property', 'dest-other-property'],
  ])('refuses a destination that %s, before storing the proof', async (_case, destinationId) => {
    client.paymentSubmission.findFirst.mockResolvedValue(null);
    client.bill.findFirst.mockResolvedValue({
      id: 'bill-1',
      amount: new Prisma.Decimal(100),
      leaseId: 'lease-1',
      lease: { id: 'lease-1', unit: { propertyId: 'prop-1' } },
    });
    // The shared rule offers only the property's enabled destinations, so neither is among them.
    effectiveDestinations.mockResolvedValue([gcash]);

    const attempt = service.createResidentSubmission(
      'resident-1',
      { billId: 'bill-1', destinationId, amount: 40, paidOn: '2026-08-01' },
      { mimetype: 'image/png', size: 12 } as Express.Multer.File,
    );

    await expect(attempt).rejects.toBeInstanceOf(NotFoundException);
    await expect(attempt).rejects.toThrow('Payment destination not found');
    expect(storage.uploadObject).not.toHaveBeenCalled();
    expect(tx.paymentSubmission.create).not.toHaveBeenCalled();
  });

  it("keeps a crypto destination's provider, network, and wallet address on the submission", async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(null);
    client.bill.findFirst.mockResolvedValue({
      id: 'bill-1',
      amount: new Prisma.Decimal(100),
      leaseId: 'lease-1',
      lease: { id: 'lease-1', unit: { propertyId: 'prop-1' } },
    });
    effectiveDestinations.mockResolvedValue([
      destinationResponse({
        id: 'dest-usdt',
        displayName: 'USDT (TRC20)',
        type: PaymentDestinationType.CRYPTO,
        providerName: 'USDT',
        accountName: null,
        accountNumber: null,
        network: 'TRC20',
        walletAddress: 'TQ5n8Lxk',
      }),
    ]);
    storage.uploadObject.mockResolvedValue('payment-proofs/a.png');
    tx.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(0) } });
    tx.paymentSubmission.create.mockResolvedValue(submission);

    await service.createResidentSubmission(
      'resident-1',
      { billId: 'bill-1', destinationId: 'dest-usdt', amount: 40, paidOn: '2026-08-01' },
      { mimetype: 'image/png', size: 12 } as Express.Multer.File,
    );

    expect(tx.paymentSubmission.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          destinationId: 'dest-usdt',
          destinationName: 'USDT (TRC20)',
          accountName: 'USDT · TRC20',
          accountNumber: 'TQ5n8Lxk',
        }) as object,
      }),
    );
  });

  it('copies an ownership bill source onto a resident payment submission', async () => {
    const ownerSubmission = {
      ...submission,
      leaseId: null,
      ownershipId: 'ownership-1',
      bill: {
        ...submission.bill,
        type: 'ASSOCIATION_DUES',
        lease: null,
        ownership: { unit: { unitNo: '301', property: { id: 'prop-1', name: 'Mariposa' } } },
      },
    };
    client.paymentSubmission.findFirst.mockResolvedValue(null);
    client.bill.findFirst.mockResolvedValue({
      id: 'bill-1',
      amount: new Prisma.Decimal(100),
      leaseId: null,
      ownershipId: 'ownership-1',
      lease: null,
      ownership: { id: 'ownership-1', unit: { propertyId: 'prop-1' } },
    });
    effectiveDestinations.mockResolvedValue([gcash]);
    storage.uploadObject.mockResolvedValue('payment-proofs/a.png');
    tx.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(0) } });
    tx.paymentSubmission.create.mockResolvedValue(ownerSubmission);

    const result = await service.createResidentSubmission(
      'resident-1',
      { billId: 'bill-1', destinationId: 'dest-1', amount: 40, paidOn: '2026-08-01' },
      { mimetype: 'image/png', size: 12 } as Express.Multer.File,
    );

    expect(tx.paymentSubmission.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ leaseId: null, ownershipId: 'ownership-1' }) as object,
      }),
    );
    expect(result).toMatchObject({ leaseId: null, ownershipId: 'ownership-1' });
  });

  it('creates exactly one Payment on approval', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.bill.findFirstOrThrow.mockResolvedValue({ id: 'bill-1', amount: new Prisma.Decimal(100), status: 'UNPAID' });
    tx.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(0) } });
    tx.payment.create.mockResolvedValue({ id: 'pay-1' });
    tx.paymentSubmission.update.mockResolvedValue({
      ...submission,
      status: PaymentSubmissionStatus.APPROVED,
      payment: { id: 'pay-1' },
    });
    tx.kitEvent.updateMany.mockResolvedValue({ count: 0 });

    const result = await service.approveSubmission('sub-1', 'admin-1');

    expect(tx.payment.create).toHaveBeenCalledTimes(1);
    expect(tx.payment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          source: 'SUBMISSION',
          submissionId: 'sub-1',
          amount: submission.amount,
          method: PaymentMethod.ONLINE,
          destinationId: 'dest-1',
        }) as object,
      }),
    );
    expect(result.status).toBe(PaymentSubmissionStatus.APPROVED);
  });

  it('leaves the submission pending when the confirmed balance no longer covers it', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.bill.findFirstOrThrow.mockResolvedValue({ id: 'bill-1', amount: new Prisma.Decimal(100) });
    tx.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(80) } });

    await expect(service.approveSubmission('sub-1', 'admin-1')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.payment.create).not.toHaveBeenCalled();
    expect(tx.paymentSubmission.update).not.toHaveBeenCalled();
  });

  it('words an over-balance approval for the reviewer', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.bill.findFirstOrThrow.mockResolvedValue({ id: 'bill-1', amount: new Prisma.Decimal(100), status: 'UNPAID' });
    tx.payment.aggregate.mockResolvedValue({ _sum: { amount: new Prisma.Decimal(80) } });

    await expect(service.approveSubmission('sub-1', 'admin-1')).rejects.toThrow(
      'Submitted amount exceeds the remaining balance of 20.00. Reject the submission or wait until the balance can cover it.',
    );
  });

  it('checks the proof is still pending under the bill lock, before the balance', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue({ ...submission, status: PaymentSubmissionStatus.CANCELLED });

    await expect(service.approveSubmission('sub-1', 'admin-1')).rejects.toThrow('Submission is not awaiting review');
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.paymentSubmission.findFirst.mock.invocationCallOrder[0]);
    expect(tx.payment.aggregate).not.toHaveBeenCalled();
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('refuses to approve a proof on a bill cancelled since, leaving it pending', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.bill.findFirstOrThrow.mockResolvedValue({ id: 'bill-1', amount: new Prisma.Decimal(100), status: 'CANCELLED' });

    await expect(service.approveSubmission('sub-1', 'admin-1')).rejects.toThrow(
      'This bill is cancelled, so it can no longer be paid or changed.',
    );
    expect(tx.payment.create).not.toHaveBeenCalled();
    expect(tx.paymentSubmission.update).not.toHaveBeenCalled();
  });

  it('rejects a second approval of the same submission', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue({
      ...submission,
      status: PaymentSubmissionStatus.APPROVED,
    });

    await expect(service.approveSubmission('sub-1', 'admin-1')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.payment.create).not.toHaveBeenCalled();
  });

  it('locks the bill before creating the confirmed payment', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.bill.findFirstOrThrow.mockResolvedValue({ id: 'bill-1', amount: new Prisma.Decimal(100), status: 'UNPAID' });
    tx.payment.aggregate
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(0) } })
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(40) } });
    tx.payment.create.mockResolvedValue({ id: 'pay-1' });
    tx.paymentSubmission.update.mockResolvedValue({
      ...submission,
      status: PaymentSubmissionStatus.APPROVED,
      payment: { id: 'pay-1' },
    });
    tx.kitEvent.updateMany.mockResolvedValue({ count: 0 });

    await service.approveSubmission('sub-1', 'admin-1');

    expect(tx.$executeRaw).toHaveBeenCalled();
  });

  it('leaves the bill open after a partial approval', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.bill.findFirstOrThrow.mockResolvedValue({ id: 'bill-1', amount: new Prisma.Decimal(100), status: 'UNPAID' });
    tx.payment.aggregate
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(0) } })
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(40) } });
    tx.payment.create.mockResolvedValue({ id: 'pay-1' });
    tx.paymentSubmission.update.mockResolvedValue({
      ...submission,
      status: PaymentSubmissionStatus.APPROVED,
      payment: { id: 'pay-1' },
    });
    tx.kitEvent.updateMany.mockResolvedValue({ count: 0 });

    await service.approveSubmission('sub-1', 'admin-1');

    expect(tx.bill.update).not.toHaveBeenCalled();
  });

  it('settles the bill when approval covers the remaining balance', async () => {
    const full = { ...submission, amount: new Prisma.Decimal(100) };
    client.paymentSubmission.findFirst.mockResolvedValue(full);
    tx.paymentSubmission.findFirst.mockResolvedValue(full);
    tx.bill.findFirstOrThrow.mockResolvedValue({
      id: 'bill-1',
      amount: new Prisma.Decimal(100),
      status: 'UNPAID',
      lease: { residentId: 'resident-1' },
    });
    tx.bill.count.mockResolvedValue(0);
    tx.payment.aggregate
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(0) } })
      .mockResolvedValueOnce({ _sum: { amount: new Prisma.Decimal(100) } });
    tx.payment.create.mockResolvedValue({ id: 'pay-1' });
    tx.paymentSubmission.update.mockResolvedValue({
      ...full,
      status: PaymentSubmissionStatus.APPROVED,
      payment: { id: 'pay-1' },
    });
    tx.kitEvent.updateMany.mockResolvedValue({ count: 0 });

    await service.approveSubmission('sub-1', 'admin-1');

    expect(tx.bill.update).toHaveBeenCalledWith({
      where: { id: 'bill-1' },
      data: { status: 'PAID', paidAt: expect.any(Date) as Date },
    });
  });

  it('conflicts when the proof is no longer pending inside a rejection', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue({ ...submission, status: PaymentSubmissionStatus.APPROVED });

    await expect(service.rejectSubmission('sub-1', 'Blurry photo', 'admin-1')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.paymentSubmission.update).not.toHaveBeenCalled();
  });

  it('conflicts when the proof is no longer pending inside a cancellation', async () => {
    client.paymentSubmission.findFirst.mockResolvedValue(submission);
    tx.paymentSubmission.findFirst.mockResolvedValue({ ...submission, status: PaymentSubmissionStatus.REJECTED });

    await expect(service.cancelResidentSubmission('resident-1', 'sub-1')).rejects.toBeInstanceOf(ConflictException);
    expect(tx.paymentSubmission.update).not.toHaveBeenCalled();
  });
});
