import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { BillStatus, OnboardingStatus, PricingBasis, Prisma, PropertyMode } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ONBOARDING_GOVERNMENT_ID_DOCUMENT_LABEL } from './dto/onboarding-step.dto';
import { OnboardingsService } from './onboardings.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { destinationResponse, paymentDestinationsServiceFor } from '../payment-destinations/payment-destinations.fixture';
import { PAYMENT_METHOD_ERRORS } from '../payment-destinations/payment-method.rules';

describe('OnboardingsService', () => {
  const client = {
    resident: { findFirst: jest.fn() },
    unit: { findFirst: jest.fn() },
    lease: { findFirst: jest.fn(), create: jest.fn() },
    bill: { create: jest.fn() },
    payment: { create: jest.fn() },
    residentDocument: { findFirst: jest.fn() },
    residentOnboarding: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ ...client, $executeRaw: jest.fn() }),
    ),
  };

  const effectiveDestinations = jest.fn();
  const service = new OnboardingsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
    propertyScopeServiceFor(),
    paymentDestinationsServiceFor(effectiveDestinations),
  );

  const UNIT_ID = 'b3b5b111-1111-4111-8111-111111111111';
  const RESIDENT_ID = 'a1a5a111-1111-4111-8111-111111111111';
  const DESTINATION_ID = 'd1d5d111-1111-4111-8111-111111111111';

  const overviewData = { unitId: UNIT_ID, startDate: '2026-08-01', endDate: '2027-08-01' };
  const termsData = {
    dueDay: 5,
    charges: [
      { name: 'Monthly Rent', billType: 'RENT', amount: 6500 },
      { name: 'Parking', billType: 'OTHER', description: 'Slot B2', amount: 1500 },
    ],
  };
  const depositData = { collectsAdvance: true, advanceMonths: 1, holdsDeposit: true, depositMonths: 2 };
  const moveInData = { advanceAmount: 8000, depositAmount: 16000, paidOn: '2026-08-01', method: 'CASH' };

  const at = '2026-07-13T00:00:00Z';
  const completedState = {
    overview: { completedAt: at, data: overviewData },
    resident: { completedAt: at, data: { residentId: RESIDENT_ID } },
    requirements: { completedAt: at, data: { validId: true } },
    'lease-terms': { completedAt: at, data: termsData },
    deposit: { completedAt: at, data: depositData },
    contract: { completedAt: at, data: { deferred: true } },
    'move-in-payment': { completedAt: at, data: moveInData },
    turnover: { completedAt: at, data: { keysHanded: true, unitInspected: true, utilitiesRead: true } },
  };

  const inProgressRow = {
    id: 'ob-1',
    status: OnboardingStatus.IN_PROGRESS,
    currentStepKey: 'turnover',
    stepsState: completedState,
    residentId: RESIDENT_ID,
    unitId: UNIT_ID,
    leaseId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const mockCompletionLookups = (unitOverrides: Record<string, unknown> = {}): void => {
    const { property: propertyOverride, ...rest } = unitOverrides;
    client.unit.findFirst.mockResolvedValue({
      id: UNIT_ID,
      propertyId: 'property-1',
      pricingBasis: PricingBasis.FIXED,
      floorAreaSqm: null,
      ratePerSqmOverride: null,
      ...rest,
      property: {
        mode: PropertyMode.RENTAL,
        defaultRatePerSqm: null,
        billsElectricityByDefault: true,
        billsWaterByDefault: true,
        ...(propertyOverride as object | undefined),
      },
    });
    client.resident.findFirst.mockResolvedValue({ id: RESIDENT_ID });
    client.residentDocument.findFirst.mockResolvedValue({ id: 'gov-id-doc' });
    client.lease.findFirst.mockResolvedValue(null);
    client.lease.create.mockResolvedValue({ id: 'lease-1', residentId: RESIDENT_ID });
    client.bill.create.mockImplementation(({ data }: { data: { notes: string } }) =>
      Promise.resolve({ id: `bill-${data.notes}` }),
    );
    client.residentOnboarding.update.mockResolvedValue({
      ...inProgressRow,
      status: OnboardingStatus.COMPLETED,
      leaseId: 'lease-1',
      resident: null,
      unit: null,
    });
  };

  const billData = (): { type: string; amount: unknown; notes: string; status?: BillStatus }[] =>
    client.bill.create.mock.calls.map(([{ data }]: [{ data: never }]) => data);

  beforeEach(() => {
    jest.clearAllMocks();
    effectiveDestinations.mockResolvedValue([destinationResponse({ id: DESTINATION_ID })]);
  });

  describe('updateOnboardingStep', () => {
    it('404s on an unknown step key', async () => {
      await expect(service.updateOnboardingStep('ob-1', 'nope', {})).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects steps on a completed onboarding', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, status: OnboardingStatus.COMPLETED });

      await expect(
        service.updateOnboardingStep('ob-1', 'turnover', completedState.turnover.data),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('rejects step data that fails its DTO (requirements without a valid ID)', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: {} });

      await expect(service.updateOnboardingStep('ob-1', 'requirements', { validId: false })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });

    it('rejects the requirements step when no government ID file is on the tenant', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { overview: completedState.overview, resident: completedState.resident },
      });
      client.residentDocument.findFirst.mockResolvedValue(null);

      await expect(service.updateOnboardingStep('ob-1', 'requirements', { validId: true })).rejects.toThrow(
        'A valid government ID file is required',
      );
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it('accepts the requirements step when only the required ID file is present', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { overview: completedState.overview, resident: completedState.resident },
      });
      client.residentDocument.findFirst.mockResolvedValue({ id: 'gov-id-doc' });
      client.residentOnboarding.update.mockResolvedValue({ ...inProgressRow, resident: null, unit: null });

      await service.updateOnboardingStep('ob-1', 'requirements', {
        validId: true,
        proofOfIncome: true,
        priorAddress: false,
      });

      expect(client.residentDocument.findFirst).toHaveBeenCalledTimes(1);
      expect(client.residentDocument.findFirst).toHaveBeenCalledWith({
        where: { residentId: RESIDENT_ID, label: ONBOARDING_GOVERNMENT_ID_DOCUMENT_LABEL },
        select: { id: true },
      });
      expect(client.residentOnboarding.update).toHaveBeenCalled();
    });

    it('rejects lease terms with no charge lines', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(
        service.updateOnboardingStep('ob-1', 'lease-terms', { dueDay: 5, charges: [] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects lease terms whose charges add up to zero', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.unit.findFirst.mockResolvedValue({
        pricingBasis: PricingBasis.FIXED,
        floorAreaSqm: null,
        ratePerSqmOverride: null,
        property: { defaultRatePerSqm: null },
      });

      await expect(
        service.updateOnboardingStep('ob-1', 'lease-terms', {
          dueDay: 5,
          charges: [{ name: 'Monthly Rent', billType: 'RENT', amount: 0 }],
        }),
      ).rejects.toThrow('The rent charges must add up to more than zero');
    });

    it('rejects lease terms before a unit is chosen', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: {} });

      await expect(
        service.updateOnboardingStep('ob-1', 'lease-terms', {
          dueDay: 5,
          charges: [{ name: 'Monthly Rent', billType: 'RENT', amount: 1000 }],
        }),
      ).rejects.toThrow('Choose a unit before lease terms.');
    });

    it('returns NotFound when the lease-terms unit is gone', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { overview: completedState.overview },
      });
      client.unit.findFirst.mockResolvedValue(null);

      await expect(
        service.updateOnboardingStep('ob-1', 'lease-terms', {
          dueDay: 5,
          charges: [{ name: 'Monthly Rent', billType: 'RENT', amount: 1000 }],
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('replaces the single per-sqm rent line and keeps the other charges', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { overview: completedState.overview },
      });
      client.unit.findFirst.mockResolvedValue({
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: new Prisma.Decimal(25),
        ratePerSqmOverride: null,
        property: { mode: PropertyMode.RENTAL, defaultRatePerSqm: new Prisma.Decimal(200) },
      });
      client.residentOnboarding.update.mockResolvedValue({ ...inProgressRow, resident: null, unit: null });

      await service.updateOnboardingStep('ob-1', 'lease-terms', {
        dueDay: 5,
        charges: [
          { name: 'Monthly Rent', billType: 'RENT', amount: 1 },
          { name: 'Parking', billType: 'OTHER', description: 'Slot B2', amount: 1500 },
        ],
      });

      const [[update]] = client.residentOnboarding.update.mock.calls as [
        [{ data: { stepsState: Record<string, { data: { charges: unknown[] } }> } }],
      ];
      const saved = update.data.stepsState['lease-terms'].data.charges;
      expect(saved).toEqual([
        expect.objectContaining({ billType: 'RENT', amount: 5000 }),
        expect.objectContaining({ name: 'Parking', billType: 'OTHER', amount: 1500 }),
      ]);
    });

    it('saves the utility billing chosen at lease terms', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { overview: completedState.overview },
      });
      client.unit.findFirst.mockResolvedValue({
        pricingBasis: PricingBasis.FIXED,
        floorAreaSqm: null,
        ratePerSqmOverride: null,
        property: { defaultRatePerSqm: null },
      });
      client.residentOnboarding.update.mockResolvedValue({ ...inProgressRow, resident: null, unit: null });

      await service.updateOnboardingStep('ob-1', 'lease-terms', {
        ...termsData,
        billsElectricity: false,
        billsWater: true,
      });

      const [[update]] = client.residentOnboarding.update.mock.calls as [
        [{ data: { stepsState: Record<string, { data: Record<string, unknown> }> } }],
      ];
      expect(update.data.stepsState['lease-terms'].data).toMatchObject({ billsElectricity: false, billsWater: true });
    });

    it('rejects two rent lines on a per-sqm unit', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { overview: completedState.overview },
      });
      client.unit.findFirst.mockResolvedValue({
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: new Prisma.Decimal(25),
        ratePerSqmOverride: null,
        property: { mode: PropertyMode.RENTAL, defaultRatePerSqm: new Prisma.Decimal(200) },
      });

      await expect(
        service.updateOnboardingStep('ob-1', 'lease-terms', {
          dueDay: 5,
          charges: [
            { name: 'Monthly Rent', billType: 'RENT', amount: 1 },
            { name: 'Parking rent', billType: 'RENT', amount: 2 },
          ],
        }),
      ).rejects.toThrow('A per-sqm unit has one rent charge.');
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it('rejects "yes, advance" with zero months', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(
        service.updateOnboardingStep('ob-1', 'deposit', {
          collectsAdvance: true,
          advanceMonths: 0,
          holdsDeposit: false,
          depositMonths: 0,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects "yes, deposit" with zero months', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(
        service.updateOnboardingStep('ob-1', 'deposit', {
          collectsAdvance: false,
          advanceMonths: 0,
          holdsDeposit: true,
          depositMonths: 0,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('accepts "no" to both', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.residentOnboarding.update.mockResolvedValue({ ...inProgressRow, resident: null, unit: null });

      await expect(
        service.updateOnboardingStep('ob-1', 'deposit', {
          collectsAdvance: false,
          advanceMonths: 0,
          holdsDeposit: false,
          depositMonths: 0,
        }),
      ).resolves.toBeDefined();
    });

    it('rejects a contract step with neither document nor deferral', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(service.updateOnboardingStep('ob-1', 'contract', {})).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects a move-in payment above the billed amounts', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(
        service.updateOnboardingStep('ob-1', 'move-in-payment', { ...moveInData, depositAmount: 16000.01 }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it("checks an online move-in payment against the overview unit's property", async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.residentOnboarding.update.mockResolvedValue({ ...inProgressRow, resident: null, unit: null });
      client.unit.findFirst.mockResolvedValue({ propertyId: 'property-1' });

      await service.updateOnboardingStep('ob-1', 'move-in-payment', {
        ...moveInData,
        method: 'ONLINE',
        destinationId: DESTINATION_ID,
      });

      expect(effectiveDestinations).toHaveBeenCalledWith('property-1');
    });

    it('rejects an online move-in payment without a destination the property offers', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.unit.findFirst.mockResolvedValue({ propertyId: 'property-1' });

      await expect(
        service.updateOnboardingStep('ob-1', 'move-in-payment', { ...moveInData, method: 'ONLINE' }),
      ).rejects.toThrow(PAYMENT_METHOD_ERRORS.onlineNeedsDestination);
      await expect(
        service.updateOnboardingStep('ob-1', 'move-in-payment', {
          ...moveInData,
          method: 'ONLINE',
          destinationId: 'b3b5b111-2222-4111-8111-111111111111',
        }),
      ).rejects.toThrow(PAYMENT_METHOD_ERRORS.destinationUnavailable);
    });

    it('rejects an overview whose unit already has an overlapping lease', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: {} });
      client.unit.findFirst.mockResolvedValue({
        id: UNIT_ID,
        propertyId: 'property-1',
        property: { mode: PropertyMode.RENTAL },
      });
      client.lease.findFirst.mockResolvedValue({ id: 'existing-lease' });

      await expect(service.updateOnboardingStep('ob-1', 'overview', overviewData)).rejects.toBeInstanceOf(
        ConflictException,
      );
    });

    it('advances currentStepKey to the first unfinished step', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { overview: completedState.overview, resident: completedState.resident },
      });
      client.resident.findFirst.mockResolvedValue({ id: RESIDENT_ID });
      client.residentDocument.findFirst.mockResolvedValue({ id: 'gov-id-doc' });
      client.residentOnboarding.update.mockResolvedValue({ ...inProgressRow, resident: null, unit: null });

      await service.updateOnboardingStep('ob-1', 'requirements', { validId: true });

      expect(client.residentOnboarding.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ currentStepKey: 'lease-terms' }) as object }),
      );
    });
  });

  describe('completeOnboarding', () => {
    it('refuses while steps are missing', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { resident: completedState.resident },
      });

      await expect(service.completeOnboarding('ob-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('refuses when the required government ID file is missing', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.residentDocument.findFirst.mockResolvedValue(null);

      await expect(service.completeOnboarding('ob-1')).rejects.toThrow('A valid government ID file is required');
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('refuses when the unit gained an overlapping lease since the overview step', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.unit.findFirst.mockResolvedValue({
        id: UNIT_ID,
        propertyId: 'property-1',
        property: { mode: PropertyMode.RENTAL },
      });
      client.resident.findFirst.mockResolvedValue({ id: RESIDENT_ID });
      client.residentDocument.findFirst.mockResolvedValue({ id: 'gov-id-doc' });
      client.lease.findFirst.mockResolvedValue({ id: 'existing-lease' });

      await expect(service.completeOnboarding('ob-1')).rejects.toBeInstanceOf(ConflictException);
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('rejects completion on a condo unit before creating a lease', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      mockCompletionLookups({ property: { mode: PropertyMode.CONDO } });

      await expect(service.completeOnboarding('ob-1')).rejects.toThrow('A condo unit cannot have a lease');
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('writes monthlyRent as the sum of the rent charges, keeping the breakdown', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      const [[{ data }]] = client.lease.create.mock.calls as [
        [
          {
            data: {
              monthlyRent: unknown;
              rentCharges: unknown;
              rentPricingBasis: string;
              rentFloorAreaSqm: unknown;
              rentRatePerSqm: unknown;
            };
          },
        ],
      ];
      expect(Number(data.monthlyRent)).toBe(8000);
      expect(data.rentCharges).toEqual(termsData.charges);
      expect(data.rentPricingBasis).toBe(PricingBasis.FIXED);
      expect(data.rentFloorAreaSqm).toBeNull();
      expect(data.rentRatePerSqm).toBeNull();
      expect(client.residentDocument.findFirst).toHaveBeenCalledWith({
        where: { residentId: RESIDENT_ID, label: ONBOARDING_GOVERNMENT_ID_DOCUMENT_LABEL },
        select: { id: true },
      });
    });

    it("gives the new lease the property's utility billing when lease terms leave it out", async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      mockCompletionLookups({
        property: { defaultRatePerSqm: null, billsElectricityByDefault: false, billsWaterByDefault: true },
      });

      await service.completeOnboarding('ob-1');

      expect(client.lease.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ billsElectricity: false, billsWater: true }) as object,
      });
    });

    it('keeps the utility billing chosen at lease terms over the property defaults', async () => {
      const chosen = { ...completedState, 'lease-terms': { completedAt: at, data: { ...termsData, billsWater: false } } };
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: chosen });
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      expect(client.lease.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ billsElectricity: true, billsWater: false }) as object,
      });
    });

    it('raises the opening bills for the onboarded resident, under the new lease', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      expect(client.bill.create.mock.calls).toHaveLength(2);
      for (const [{ data }] of client.bill.create.mock.calls as [{ data: Record<string, unknown> }][]) {
        expect(data).toMatchObject({ residentId: RESIDENT_ID, leaseId: 'lease-1' });
      }
    });

    it('posts the advance and deposit bills, then marks COMPLETED', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      mockCompletionLookups();

      const result = await service.completeOnboarding('ob-1');

      expect(result.status).toBe(OnboardingStatus.COMPLETED);
      const bills = billData();
      expect(bills.map((bill) => Number(bill.amount))).toEqual([8000, 16000]);
      expect(bills.every((bill) => bill.status === BillStatus.PAID)).toBe(true);
      expect(client.payment.create).toHaveBeenCalledTimes(2);
      expect(client.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ source: 'ONBOARDING' }) as object,
        }),
      );
      expect(client.residentOnboarding.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: OnboardingStatus.COMPLETED, leaseId: 'lease-1' }) as object,
        }),
      );
    });

    it('records an online move-in payment with its destination', async () => {
      const online = { ...completedState, 'move-in-payment': { completedAt: at, data: { ...moveInData, method: 'ONLINE', destinationId: DESTINATION_ID } } };
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: online });
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      expect(effectiveDestinations).toHaveBeenCalledWith('property-1');
      expect(client.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ method: 'ONLINE', destinationId: DESTINATION_ID, checkNumber: null }) as object,
        }),
      );
    });

    it('asks to redo the move-in payment when its destination was disabled since', async () => {
      const online = { ...completedState, 'move-in-payment': { completedAt: at, data: { ...moveInData, method: 'ONLINE', destinationId: DESTINATION_ID } } };
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: online });
      mockCompletionLookups();
      effectiveDestinations.mockResolvedValue([]);

      await expect(service.completeOnboarding('ob-1')).rejects.toThrow(
        new ConflictException(`${PAYMENT_METHOD_ERRORS.destinationUnavailable} Redo the move-in payment step.`),
      );
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('asks to redo a draft saved with a payment method that no longer exists', async () => {
      const legacy = { ...completedState, 'move-in-payment': { completedAt: at, data: { ...moveInData, method: 'GCASH' } } };
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: legacy });
      mockCompletionLookups();

      await expect(service.completeOnboarding('ob-1')).rejects.toThrow('Redo the move-in payment step.');
      expect(client.payment.create).not.toHaveBeenCalled();
    });

    it('leaves a partially paid deposit bill UNPAID', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: {
          ...completedState,
          'move-in-payment': { completedAt: at, data: { ...moveInData, depositAmount: 5000 } },
        },
      });
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      expect(billData().map((bill) => bill.status)).toEqual([BillStatus.PAID, undefined]);
    });

    it('skips the advance bill entirely when no advance is collected', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: {
          ...completedState,
          deposit: { completedAt: at, data: { ...depositData, collectsAdvance: false, advanceMonths: 0 } },
          'move-in-payment': { completedAt: at, data: { ...moveInData, advanceAmount: 0 } },
        },
      });
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      expect(billData().map((bill) => Number(bill.amount))).toEqual([16000]);
    });

    it('keeps the conflict when the chosen unit is gone', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.unit.findFirst.mockResolvedValue(null);
      client.resident.findFirst.mockResolvedValue({ id: RESIDENT_ID });
      client.residentDocument.findFirst.mockResolvedValue({ id: 'gov-id-doc' });

      await expect(service.completeOnboarding('ob-1')).rejects.toThrow(
        'The chosen unit no longer exists. Redo the overview step.',
      );
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('writes the per-sqm rent line into the total and keeps the other charge', async () => {
      const charges = [
        { name: 'Monthly Rent', billType: 'RENT', amount: 5000 },
        { name: 'Parking', billType: 'OTHER', description: 'Slot B2', amount: 1500 },
      ];
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: {
          ...completedState,
          'lease-terms': { completedAt: at, data: { dueDay: 5, charges } },
          'move-in-payment': {
            completedAt: at,
            data: { ...moveInData, advanceAmount: 6500, depositAmount: 13000 },
          },
        },
      });
      mockCompletionLookups();
      client.unit.findFirst.mockResolvedValue({
        id: UNIT_ID,
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: new Prisma.Decimal(25),
        ratePerSqmOverride: null,
        property: { mode: PropertyMode.RENTAL, defaultRatePerSqm: new Prisma.Decimal(200) },
      });

      await service.completeOnboarding('ob-1');

      const [[{ data }]] = client.lease.create.mock.calls as [
        [{ data: { monthlyRent: Prisma.Decimal; rentCharges: typeof charges; rentFloorAreaSqm: Prisma.Decimal; rentRatePerSqm: Prisma.Decimal; rentPricingBasis: string } }],
      ];
      expect(data.monthlyRent.toNumber()).toBe(6500);
      expect(data.rentPricingBasis).toBe(PricingBasis.PER_SQM);
      expect(data.rentFloorAreaSqm.toNumber()).toBe(25);
      expect(data.rentRatePerSqm.toNumber()).toBe(200);
      expect(data.rentCharges.map((line) => line.amount)).toEqual([5000, 1500]);
      expect(billData().map((bill) => Number(bill.amount))).toEqual([6500, 13000]);
    });

    it('conflicts and writes nothing when the per-sqm rate changed after lease terms', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      mockCompletionLookups();
      client.unit.findFirst.mockResolvedValue({
        id: UNIT_ID,
        pricingBasis: PricingBasis.PER_SQM,
        floorAreaSqm: new Prisma.Decimal('45.5'),
        ratePerSqmOverride: new Prisma.Decimal(650),
        property: { mode: PropertyMode.RENTAL, defaultRatePerSqm: new Prisma.Decimal(200) },
      });

      await expect(service.completeOnboarding('ob-1')).rejects.toThrow(
        'Per-sqm rent changed after lease terms. Redo lease terms and the move-in payment.',
      );
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('posts no deposit bill when the landlord holds none', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: {
          ...completedState,
          deposit: { completedAt: at, data: { ...depositData, holdsDeposit: false, depositMonths: 0 } },
          'move-in-payment': { completedAt: at, data: { ...moveInData, depositAmount: 0 } },
        },
      });
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      expect(billData().map((bill) => Number(bill.amount))).toEqual([8000]);
    });
  });

  describe('legacy stepsState', () => {
    const legacyState = {
      resident: { completedAt: at, data: { residentId: RESIDENT_ID } },
      requirements: { completedAt: at, data: { validId: true } },
      'lease-terms': {
        completedAt: at,
        data: {
          unitId: UNIT_ID,
          startDate: '2026-08-01',
          endDate: '2027-08-01',
          monthlyRent: 8000,
          dueDay: 5,
          advanceMonths: 1,
          depositMonths: 2,
        },
      },
      contract: { completedAt: at, data: { deferred: true } },
      'move-in-payment': { completedAt: at, data: moveInData },
      turnover: { completedAt: at, data: { keysHanded: true, unitInspected: true, utilitiesRead: true } },
    };

    it('reports the translated steps as complete', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        currentStepKey: 'turnover',
        stepsState: legacyState,
        resident: null,
        unit: null,
      });

      const detail = await service.getOnboarding('ob-1');

      expect(detail.completedSteps).toEqual([
        'overview',
        'resident',
        'requirements',
        'lease-terms',
        'deposit',
        'contract',
        'move-in-payment',
        'turnover',
      ]);
      expect(detail.stepsState.overview?.data).toEqual({
        unitId: UNIT_ID,
        startDate: '2026-08-01',
        endDate: '2027-08-01',
      });
    });

    it('completes into the same lease and bills the new flow would produce', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: legacyState });
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      const [[{ data }]] = client.lease.create.mock.calls as [[{ data: { monthlyRent: unknown } }]];
      expect(Number(data.monthlyRent)).toBe(8000);
      expect(billData().map((bill) => Number(bill.amount))).toEqual([8000, 16000]);
    });
  });

  describe('cancelOnboarding', () => {
    it('cancels an in-progress onboarding', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.residentOnboarding.update.mockResolvedValue({
        ...inProgressRow,
        status: OnboardingStatus.CANCELLED,
        resident: null,
        unit: null,
      });

      const result = await service.cancelOnboarding('ob-1');
      expect(result.status).toBe(OnboardingStatus.CANCELLED);
    });

    it('rejects cancelling twice', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, status: OnboardingStatus.CANCELLED });

      await expect(service.cancelOnboarding('ob-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
