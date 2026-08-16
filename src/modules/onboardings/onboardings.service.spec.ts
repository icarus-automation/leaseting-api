import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { BillStatus, OnboardingStatus } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { OnboardingsService } from './onboardings.service';

describe('OnboardingsService', () => {
  const client = {
    tenant: { findFirst: jest.fn() },
    unit: { findFirst: jest.fn() },
    lease: { findFirst: jest.fn(), create: jest.fn() },
    bill: { create: jest.fn() },
    payment: { create: jest.fn() },
    tenantDocument: { findFirst: jest.fn() },
    tenantOnboarding: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  };
  // completeOnboarding runs inside runInTenantTransaction — hand the callback
  // a tx backed by the same mocks so the assertions below keep working.
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ ...client, $executeRaw: jest.fn() }),
    ),
  };

  const service = new OnboardingsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
  );

  const termsData = {
    unitId: 'b3b5b111-1111-4111-8111-111111111111',
    startDate: '2026-08-01',
    endDate: '2027-08-01',
    monthlyRent: 8000,
    dueDay: 5,
    advanceMonths: 1,
    depositMonths: 2,
  };
  const moveInData = {
    advanceAmount: 8000,
    depositAmount: 16000,
    paidOn: '2026-08-01',
    method: 'CASH',
  };

  const completedState = {
    tenant: { completedAt: '2026-07-13T00:00:00Z', data: { tenantId: 'a1a5a111-1111-4111-8111-111111111111' } },
    requirements: { completedAt: '2026-07-13T00:00:00Z', data: { validId: true } },
    'lease-terms': { completedAt: '2026-07-13T00:00:00Z', data: termsData },
    contract: { completedAt: '2026-07-13T00:00:00Z', data: { deferred: true } },
    'move-in-payment': { completedAt: '2026-07-13T00:00:00Z', data: moveInData },
    turnover: {
      completedAt: '2026-07-13T00:00:00Z',
      data: { keysHanded: true, unitInspected: true, utilitiesRead: true },
    },
  };

  const inProgressRow = {
    id: 'ob-1',
    status: OnboardingStatus.IN_PROGRESS,
    currentStepKey: 'turnover',
    stepsState: completedState,
    tenantId: 'a1a5a111-1111-4111-8111-111111111111',
    unitId: termsData.unitId,
    leaseId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => jest.clearAllMocks());

  describe('updateOnboardingStep', () => {
    it('404s on an unknown step key', async () => {
      await expect(service.updateOnboardingStep('ob-1', 'nope', {})).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects steps on a completed onboarding', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, status: OnboardingStatus.COMPLETED });

      await expect(
        service.updateOnboardingStep('ob-1', 'turnover', completedState.turnover.data),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects step data that fails its DTO (requirements without a valid ID)', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: {} });

      await expect(service.updateOnboardingStep('ob-1', 'requirements', { validId: false })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects a contract step with neither document nor deferral', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(service.updateOnboardingStep('ob-1', 'contract', {})).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a move-in payment above the billed amounts', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(
        service.updateOnboardingStep('ob-1', 'move-in-payment', { ...moveInData, depositAmount: 16000.01 }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('advances currentStepKey to the first unfinished step', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { tenant: completedState.tenant },
      });
      client.tenant.findFirst.mockResolvedValue({ id: 'a1a5a111-1111-4111-8111-111111111111' });
      client.tenantOnboarding.update.mockResolvedValue({ ...inProgressRow, tenant: null, unit: null });

      await service.updateOnboardingStep('ob-1', 'requirements', { validId: true });

      expect(client.tenantOnboarding.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ currentStepKey: 'lease-terms' }) as object }),
      );
    });
  });

  describe('completeOnboarding', () => {
    it('refuses while steps are missing', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { tenant: completedState.tenant },
      });

      await expect(service.completeOnboarding('ob-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('refuses when the unit gained an overlapping lease since step 3', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.unit.findFirst.mockResolvedValue({ id: termsData.unitId });
      client.tenant.findFirst.mockResolvedValue({ id: inProgressRow.tenantId });
      client.lease.findFirst.mockResolvedValue({ id: 'existing-lease' });

      await expect(service.completeOnboarding('ob-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('creates the lease, opening bills and payments, then marks COMPLETED', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.unit.findFirst.mockResolvedValue({ id: termsData.unitId });
      client.tenant.findFirst.mockResolvedValue({ id: inProgressRow.tenantId });
      client.lease.findFirst.mockResolvedValue(null);
      client.lease.create.mockResolvedValue({ id: 'lease-1' });
      client.bill.create.mockImplementation(({ data }: { data: { type: string } }) =>
        Promise.resolve({ id: `bill-${data.type}` }),
      );
      client.tenantOnboarding.update.mockResolvedValue({
        ...inProgressRow,
        status: OnboardingStatus.COMPLETED,
        leaseId: 'lease-1',
        tenant: null,
        unit: null,
      });

      const result = await service.completeOnboarding('ob-1');

      expect(result.status).toBe(OnboardingStatus.COMPLETED);
      // Rent advance (1 × 8000) and deposit (2 × 8000), both fully covered → PAID.
      expect(client.bill.create).toHaveBeenCalledTimes(2);
      const billStatuses = client.bill.create.mock.calls.map(
        ([{ data }]: [{ data: { status?: BillStatus } }]) => data.status,
      );
      expect(billStatuses).toEqual([BillStatus.PAID, BillStatus.PAID]);
      expect(client.payment.create).toHaveBeenCalledTimes(2);
      expect(client.tenantOnboarding.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: OnboardingStatus.COMPLETED, leaseId: 'lease-1' }) as object,
        }),
      );
    });

    it('leaves a partially paid opening bill UNPAID', async () => {
      const partialState = {
        ...completedState,
        'move-in-payment': {
          completedAt: '2026-07-13T00:00:00Z',
          data: { ...moveInData, depositAmount: 5000 },
        },
      };
      client.tenantOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: partialState });
      client.unit.findFirst.mockResolvedValue({ id: termsData.unitId });
      client.tenant.findFirst.mockResolvedValue({ id: inProgressRow.tenantId });
      client.lease.findFirst.mockResolvedValue(null);
      client.lease.create.mockResolvedValue({ id: 'lease-1' });
      client.bill.create.mockImplementation(({ data }: { data: { type: string } }) =>
        Promise.resolve({ id: `bill-${data.type}` }),
      );
      client.tenantOnboarding.update.mockResolvedValue({
        ...inProgressRow,
        status: OnboardingStatus.COMPLETED,
        leaseId: 'lease-1',
        tenant: null,
        unit: null,
      });

      await service.completeOnboarding('ob-1');

      const depositBill = client.bill.create.mock.calls
        .map(([{ data }]: [{ data: { type: string; status?: BillStatus } }]) => data)
        .find((data) => data.type === 'OTHER');
      expect(depositBill?.status).toBeUndefined(); // stays UNPAID (default)
    });
  });

  describe('cancelOnboarding', () => {
    it('cancels an in-progress onboarding', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.tenantOnboarding.update.mockResolvedValue({
        ...inProgressRow,
        status: OnboardingStatus.CANCELLED,
        tenant: null,
        unit: null,
      });

      const result = await service.cancelOnboarding('ob-1');
      expect(result.status).toBe(OnboardingStatus.CANCELLED);
    });

    it('rejects cancelling twice', async () => {
      client.tenantOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, status: OnboardingStatus.CANCELLED });

      await expect(service.cancelOnboarding('ob-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
