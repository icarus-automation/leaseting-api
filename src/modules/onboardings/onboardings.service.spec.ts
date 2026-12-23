import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { BillStatus, LateFeeBasis, OnboardingStatus, PricingBasis, Prisma, PropertyMode } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import {
  ONBOARDING_GOVERNMENT_ID_DOCUMENT_LABEL,
  ONBOARDING_STEP_KEYS,
  OPTIONAL_ONBOARDING_STEP_KEYS,
} from './dto/onboarding-step.dto';
import { LATE_FEE_LEGAL_CONFIRMATION } from '../late-fees/late-fee-policy';
import { CONSENT_REQUIRED_MESSAGE, OnboardingsService } from './onboardings.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { destinationResponse, paymentDestinationsServiceFor } from '../payment-destinations/payment-destinations.fixture';
import { PAYMENT_METHOD_ERRORS } from '../payment-destinations/payment-method.rules';

jest.mock('better-auth/crypto', () => ({
  hashPassword: (password: string) => Promise.resolve(`hashed:${password}`),
}));

describe('OnboardingsService', () => {
  const client = {
    resident: { findFirst: jest.fn() },
    unit: { findFirst: jest.fn() },
    lease: { findFirst: jest.fn(), create: jest.fn() },
    bill: {
      create: jest.fn(),
      findFirst: jest.fn(),
      findFirstOrThrow: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    payment: { create: jest.fn(), aggregate: jest.fn() },
    kitEvent: { updateMany: jest.fn() },
    acknowledgementCounter: { upsert: jest.fn().mockResolvedValue({ value: 1 }) },
    residentAccount: { findUnique: jest.fn() },
    organization: { findUnique: jest.fn() },
    residentDocument: { findFirst: jest.fn() },
    residentOnboarding: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
    chargeItem: { findMany: jest.fn(), findFirst: jest.fn(), upsert: jest.fn() },
    // No property override and Settings › Late fees off: the lease locks no policy.
    property: { findFirst: jest.fn() },
    lateFeeRule: { findFirst: jest.fn() },
  };
  const tx = { ...client, $executeRaw: jest.fn() };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(tx)),
  };

  const NOTICE_V2_ID = 'e1e5e111-1111-4111-8111-111111111111';
  const onboardingPrivacy = {
    notice: { id: NOTICE_V2_ID, version: 2, publishedAt: new Date('2026-07-01T00:00:00Z'), publicUrl: 'http://x/privacy/org' },
    consent: null,
  };
  const privacyConsents = {
    attestInOnboarding: jest.fn(),
    hasAttestation: jest.fn(),
    getOnboardingPrivacy: jest.fn(),
  };
  const staff = { id: 'user-staff', name: 'Leaseting Admin', email: 'admin@leaseting.com' };

  const effectiveDestinations = jest.fn();
  const audit = { record: jest.fn().mockResolvedValue(undefined) };
  const service = new OnboardingsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    prisma as unknown as PrismaService,
    propertyScopeServiceFor(),
    paymentDestinationsServiceFor(effectiveDestinations),
    audit as never,
    privacyConsents as never,
  );

  const UNIT_ID = 'b3b5b111-1111-4111-8111-111111111111';
  const RESIDENT_ID = 'a1a5a111-1111-4111-8111-111111111111';
  const DESTINATION_ID = 'd1d5d111-1111-4111-8111-111111111111';

  const overviewData = { unitId: UNIT_ID, startDate: '2026-08-01', endDate: '2027-08-01' };
  const KEY_DEPOSIT_ID = 'c1c5c111-1111-4111-8111-111111111111';
  /** What assertMonthlyChargeLines reads: the one-time and system items it refuses. */
  const LATE_FEE_ID = 'c1c5c111-2222-4111-8111-111111111111';
  const NON_MONTHLY_ITEMS = [
    { id: KEY_DEPOSIT_ID, name: 'Key Deposit', billType: 'OTHER', frequency: 'ONE_TIME', systemKey: null, isArchived: false },
    { id: LATE_FEE_ID, name: 'Late fee', billType: 'OTHER', frequency: 'ONE_TIME', systemKey: 'LATE_FEE', isArchived: false },
  ];
  const keyDepositLine = { chargeItemId: KEY_DEPOSIT_ID, name: 'Key Deposit', billType: 'OTHER', amount: 1000 };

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
    consent: { completedAt: at, data: { attested: true, noticeVersionId: NOTICE_V2_ID } },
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
    client.resident.findFirst.mockResolvedValue({
      id: RESIDENT_ID,
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
    });
    client.residentAccount.findUnique.mockResolvedValue({ id: 'account-1' });
    mockBillLedger();
    client.residentDocument.findFirst.mockResolvedValue({ id: 'gov-id-doc' });
    client.lease.findFirst.mockResolvedValue(null);
    client.lease.create.mockResolvedValue({ id: 'lease-1', residentId: RESIDENT_ID });
    client.residentOnboarding.update.mockResolvedValue({
      ...inProgressRow,
      status: OnboardingStatus.COMPLETED,
      leaseId: 'lease-1',
      resident: null,
      unit: null,
    });
  };

  /**
   * Opening bills and their payments as completion writes them, so the reads that settle a
   * bill under its lock see what was written, as they would in Postgres.
   */
  const mockBillLedger = (): void => {
    const bills = new Map<string, Record<string, unknown>>();
    const payments: { billId: string; amount: Prisma.Decimal }[] = [];
    client.bill.create.mockImplementation(({ data }: { data: { notes: string } }) => {
      const bill = { id: `bill-${data.notes}`, status: BillStatus.UNPAID, parkingPassId: null, ...data };
      bills.set(bill.id, bill);
      return Promise.resolve(bill);
    });
    client.bill.findFirstOrThrow.mockImplementation(({ where }: { where: { id: string } }) =>
      Promise.resolve(bills.get(where.id)),
    );
    client.bill.update.mockImplementation(({ where, data }: { where: { id: string }; data: object }) =>
      Promise.resolve(Object.assign(bills.get(where.id)!, data)),
    );
    client.bill.count.mockResolvedValue(0);
    client.payment.create.mockImplementation(({ data }: { data: { billId: string; amount: Prisma.Decimal } }) => {
      payments.push(data);
      return Promise.resolve({ id: `pay-${payments.length}`, ...data });
    });
    client.payment.aggregate.mockImplementation(({ where }: { where: { billId: string } }) =>
      Promise.resolve({
        _sum: {
          amount: payments
            .filter((payment) => payment.billId === where.billId)
            .reduce((total, payment) => total.plus(payment.amount), new Prisma.Decimal(0)),
        },
      }),
    );
    client.kitEvent.updateMany.mockResolvedValue({ count: 0 });
  };

  const billData = (): { type: string; amount: unknown; notes: string; status?: BillStatus }[] =>
    client.bill.create.mock.calls.map(([{ data }]: [{ data: never }]) => data);

  /** Each bill row locked, with when it was locked relative to the other mock calls. */
  const billLocks = (): { billId: unknown; order: number }[] =>
    (tx.$executeRaw.mock.calls as [TemplateStringsArray, ...unknown[]][]).flatMap(([sql, billId], index) =>
      sql.join('?') === 'SELECT 1 FROM bills WHERE id = ? FOR UPDATE'
        ? [{ billId, order: tx.$executeRaw.mock.invocationCallOrder[index] }]
        : [],
    );

  /** The opening bills settlement marked PAID, in the order it did. */
  const settledBillIds = (): string[] =>
    (client.bill.update.mock.calls as [{ where: { id: string }; data: { status?: BillStatus } }][])
      .filter(([{ data }]) => data.status === BillStatus.PAID)
      .map(([{ where }]) => where.id);

  beforeEach(() => {
    jest.clearAllMocks();
    effectiveDestinations.mockResolvedValue([destinationResponse({ id: DESTINATION_ID })]);
    client.chargeItem.findMany.mockResolvedValue(NON_MONTHLY_ITEMS);
    client.chargeItem.findFirst.mockResolvedValue({ id: 'deposit-item', name: 'Security Deposit', billType: 'OTHER' });
    privacyConsents.hasAttestation.mockResolvedValue(true);
    privacyConsents.getOnboardingPrivacy.mockResolvedValue(onboardingPrivacy);
  });

  it('asks for consent right after the tenant and before requirements', () => {
    expect(ONBOARDING_STEP_KEYS.slice(1, 4)).toEqual(['resident', 'consent', 'requirements']);
  });

  describe('the consent step', () => {
    const consentData = { attested: true, noticeVersionId: NOTICE_V2_ID };
    const beforeConsent = {
      ...inProgressRow,
      currentStepKey: 'consent',
      stepsState: { overview: completedState.overview, resident: completedState.resident },
      unit: { propertyId: 'property-1' },
    };

    it('refuses to save without the attestation ticked', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(beforeConsent);

      await expect(
        service.updateOnboardingStep('ob-1', 'consent', { attested: false, noticeVersionId: NOTICE_V2_ID }, staff),
      ).rejects.toMatchObject({
        response: {
          message: ['Confirm that the tenant read the privacy notice and signed the printed consent form'],
        },
      });
      expect(privacyConsents.attestInOnboarding).not.toHaveBeenCalled();
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it('records the staff member, the tenant, and the notice version in the same transaction as the step', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(beforeConsent);
      client.resident.findFirst.mockResolvedValue({ id: RESIDENT_ID, firstName: 'Ada', lastName: 'Lovelace' });
      client.residentOnboarding.update.mockResolvedValue({ ...beforeConsent, resident: null, unit: null });

      await service.updateOnboardingStep('ob-1', 'consent', consentData, staff);

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(privacyConsents.attestInOnboarding).toHaveBeenCalledWith(tx, {
        organizationId: 'org-1',
        onboardingId: 'ob-1',
        resident: { id: RESIDENT_ID, firstName: 'Ada', lastName: 'Lovelace' },
        noticeVersionId: NOTICE_V2_ID,
        actor: staff,
        propertyId: 'property-1',
      });
      expect(client.residentOnboarding.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ currentStepKey: 'requirements' }) as object }),
      );
    });

    it('saves nothing when the consent cannot be recorded', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(beforeConsent);
      client.resident.findFirst.mockResolvedValue({ id: RESIDENT_ID, firstName: 'Ada', lastName: 'Lovelace' });
      privacyConsents.attestInOnboarding.mockRejectedValueOnce(new ConflictException('A newer privacy notice was published.'));

      await expect(service.updateOnboardingStep('ob-1', 'consent', consentData, staff)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it('blocks requirements until the consent step is saved', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(beforeConsent);
      client.residentDocument.findFirst.mockResolvedValue({ id: 'gov-id-doc' });

      await expect(service.updateOnboardingStep('ob-1', 'requirements', { validId: true })).rejects.toThrow(
        CONSENT_REQUIRED_MESSAGE,
      );
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it("blocks requirements when this tenant's consent is not on record", async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...beforeConsent,
        stepsState: { ...beforeConsent.stepsState, consent: completedState.consent },
      });
      client.residentDocument.findFirst.mockResolvedValue({ id: 'gov-id-doc' });
      privacyConsents.hasAttestation.mockResolvedValue(false);

      await expect(service.updateOnboardingStep('ob-1', 'requirements', { validId: true })).rejects.toThrow(
        CONSENT_REQUIRED_MESSAGE,
      );
      expect(privacyConsents.hasAttestation).toHaveBeenCalledWith('ob-1', RESIDENT_ID);
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it('asks for consent again when the tenant changes', async () => {
      const OTHER_RESIDENT_ID = 'a2a5a111-1111-4111-8111-111111111111';
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...beforeConsent,
        stepsState: { ...beforeConsent.stepsState, consent: completedState.consent },
      });
      client.resident.findFirst.mockResolvedValue({ id: OTHER_RESIDENT_ID, email: 'other@example.com' });
      client.residentOnboarding.update.mockResolvedValue({ ...beforeConsent, resident: null, unit: null });

      await service.updateOnboardingStep('ob-1', 'resident', { residentId: OTHER_RESIDENT_ID });

      const [[{ data }]] = client.residentOnboarding.update.mock.calls as [
        [{ data: { stepsState: Record<string, unknown>; currentStepKey: string } }],
      ];
      expect(data.stepsState).not.toHaveProperty('consent');
      expect(data.currentStepKey).toBe('consent');
      expect(privacyConsents.attestInOnboarding).not.toHaveBeenCalled();
    });

    it('returns the notice the step links and the recorded attestation with the detail', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({ ...beforeConsent, resident: null, unit: null });

      const detail = await service.getOnboarding('ob-1');

      expect(privacyConsents.getOnboardingPrivacy).toHaveBeenCalledWith('ob-1', RESIDENT_ID);
      expect(detail.privacy).toEqual(onboardingPrivacy);
    });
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
        stepsState: { overview: completedState.overview, resident: completedState.resident, consent: completedState.consent },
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
        stepsState: { overview: completedState.overview, resident: completedState.resident, consent: completedState.consent },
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

    it('refuses a one-time charge item in lease terms, which are billed every month', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(
        service.updateOnboardingStep('ob-1', 'lease-terms', { ...termsData, charges: [...termsData.charges, keyDepositLine] }),
      ).rejects.toThrow('Key Deposit is a one-time charge. Lease terms are billed every month, so bill it on its own.');
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it('refuses the Late fee typed in as a lease line', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(
        service.updateOnboardingStep('ob-1', 'lease-terms', {
          ...termsData,
          charges: [...termsData.charges, { name: 'late fee', billType: 'OTHER', amount: 500 }],
        }),
      ).rejects.toThrow("Late fee is added by late fees when rent is overdue. It can't be part of a lease's monthly charges.");
    });

    it('saves one-time move-in charges with the name and type of their item', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.residentOnboarding.update.mockResolvedValue({ ...inProgressRow, resident: null, unit: null });

      await service.updateOnboardingStep('ob-1', 'deposit', {
        ...depositData,
        oneTimeCharges: [{ chargeItemId: KEY_DEPOSIT_ID, name: 'typed', billType: 'RENT', description: '2 keys', amount: 1000 }],
      });

      const [[update]] = client.residentOnboarding.update.mock.calls as [
        [{ data: { stepsState: Record<string, { data: { oneTimeCharges: unknown[] } }> } }],
      ];
      expect(update.data.stepsState.deposit.data.oneTimeCharges).toEqual([
        { chargeItemId: KEY_DEPOSIT_ID, name: 'Key Deposit', billType: 'OTHER', description: '2 keys', amount: 1000 },
      ]);
    });

    it('refuses the Late fee as a one-time move-in charge', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);

      await expect(
        service.updateOnboardingStep('ob-1', 'deposit', {
          ...depositData,
          oneTimeCharges: [{ chargeItemId: LATE_FEE_ID, name: 'Late fee', billType: 'OTHER', amount: 500 }],
        }),
      ).rejects.toThrow('Late fee is added by late fees when rent is overdue. Pick another charge.');
    });

    it('refuses receiving more for a one-time charge than it bills', async () => {
      const withKey = {
        ...completedState,
        deposit: { completedAt: at, data: { ...depositData, oneTimeCharges: [keyDepositLine] } },
      };
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: withKey });
      client.unit.findFirst.mockResolvedValue({ propertyId: 'property-1' });

      await expect(
        service.updateOnboardingStep('ob-1', 'move-in-payment', { ...moveInData, oneTimeAmounts: [1000.01] }),
      ).rejects.toThrow('Key Deposit payment exceeds the billed amount of 1000.00');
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
        stepsState: { overview: completedState.overview, resident: completedState.resident, consent: completedState.consent },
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

    it("refuses when the tenant's privacy consent is not on record", async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      mockCompletionLookups();
      privacyConsents.hasAttestation.mockResolvedValue(false);

      await expect(service.completeOnboarding('ob-1')).rejects.toThrow("This tenant's privacy consent is not on record.");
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
      client.resident.findFirst.mockResolvedValue({ id: RESIDENT_ID, email: 'ada@example.com' });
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
      expect(audit.record).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          action: 'ONBOARDING_COMPLETED',
        }),
      );
      expect((audit.record.mock.calls[0] as [unknown, { target: { type: string; id: string } }])[1].target).toMatchObject({
        type: 'ONBOARDING',
        id: 'ob-1',
      });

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
      // Raised unpaid; the move-in payments cover both, so settlement marks each PAID.
      expect(bills.every((bill) => bill.status === undefined)).toBe(true);
      expect(settledBillIds()).toEqual(['bill-Move-in advance (1 month rent)', 'bill-Security deposit (2 months rent)']);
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

    it('asks to redo lease terms when one of their items became one-time since', async () => {
      const stale = {
        ...completedState,
        'lease-terms': { completedAt: at, data: { ...termsData, charges: [...termsData.charges, keyDepositLine] } },
      };
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: stale });
      mockCompletionLookups();

      await expect(service.completeOnboarding('ob-1')).rejects.toThrow(
        new ConflictException('Key Deposit is a one-time charge. Lease terms are billed every month, so bill it on its own. Redo lease terms.'),
      );
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('bills each one-time charge on its own, named after its item, with what was received', async () => {
      const withKey = {
        ...completedState,
        deposit: { completedAt: at, data: { ...depositData, oneTimeCharges: [{ ...keyDepositLine, description: '2 keys' }] } },
        'move-in-payment': { completedAt: at, data: { ...moveInData, oneTimeAmounts: [1000] } },
      };
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: withKey });
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      const bills = client.bill.create.mock.calls.map(([{ data }]: [{ data: Record<string, unknown> }]) => data);
      expect(bills).toHaveLength(3);
      expect(bills[1]).toMatchObject({ chargeName: 'Security Deposit', notes: 'Security deposit (2 months rent)' });
      expect(bills[2]).toMatchObject({ type: 'OTHER', chargeName: 'Key Deposit', notes: '2 keys' });
      expect(Number(bills[2].amount)).toBe(1000);
      expect(settledBillIds()).toContain('bill-2 keys');
      expect(client.payment.create).toHaveBeenCalledTimes(3);
    });

    it('asks to redo the move-in payment when the one-time charges changed since', async () => {
      const changed = {
        ...completedState,
        'move-in-payment': { completedAt: at, data: { ...moveInData, oneTimeAmounts: [1000] } },
      };
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: changed });
      mockCompletionLookups();

      await expect(service.completeOnboarding('ob-1')).rejects.toThrow(
        new ConflictException(
          'The one-time charges changed since this payment was entered. Enter it again. Redo the move-in payment step.',
        ),
      );
      expect(client.lease.create).not.toHaveBeenCalled();
    });

    it('confirms each move-in payment like any other: bill locked first, receipt numbered, then settled', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      const locks = billLocks();
      expect(locks.map((lock) => lock.billId)).toEqual([
        'bill-Move-in advance (1 month rent)',
        'bill-Security deposit (2 months rent)',
      ]);
      const [{ order: lockOrder }] = locks;
      const [insertOrder] = client.payment.create.mock.invocationCallOrder;
      const [settleOrder] = client.bill.update.mock.invocationCallOrder;
      expect(lockOrder).toBeLessThan(insertOrder);
      expect(insertOrder).toBeLessThan(settleOrder);
      expect(client.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ billId: 'bill-Move-in advance (1 month rent)', acknowledgementNo: 'AR-2026-000001' }) as object,
        }),
      );
    });

    it('locks no bill and records no payment when nothing was collected at move-in', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: {
          ...completedState,
          'move-in-payment': { completedAt: at, data: { ...moveInData, advanceAmount: 0, depositAmount: 0 } },
        },
      });
      mockCompletionLookups();

      await service.completeOnboarding('ob-1');

      expect(billData()).toHaveLength(2);
      expect(billLocks()).toEqual([]);
      expect(client.payment.create).not.toHaveBeenCalled();
      expect(settledBillIds()).toEqual([]);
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

      expect(settledBillIds()).toEqual(['bill-Move-in advance (1 month rent)']);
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

  describe('the late fees step', () => {
    const orgRule = (fixedAmount: number) => ({
      isEnabled: true,
      graceDays: 5,
      basis: LateFeeBasis.FIXED,
      fixedAmount: new Prisma.Decimal(fixedAmount),
      percentRate: null,
    });
    const orgDefault = { source: 'ORG_DEFAULT', graceDays: 5, fee: { kind: 'FIXED', amount: '500.00' } };
    const confirmedDefault = { enabled: true, policy: 'DEFAULT', confirmLegal: true, confirmedPolicy: orgDefault };
    const savedStep = (): object => {
      const [[write]] = client.residentOnboarding.update.mock.calls as [
        [{ data: { stepsState: Record<string, { data: object }> } }],
      ];
      return write.data.stepsState['late-fees'].data;
    };

    beforeEach(() => {
      client.residentOnboarding.findFirst.mockResolvedValue(inProgressRow);
      client.residentOnboarding.update.mockResolvedValue({ ...inProgressRow, resident: null, unit: null });
      client.unit.findFirst.mockResolvedValue({ propertyId: 'property-1' });
      client.property.findFirst.mockResolvedValue(null);
      client.lateFeeRule.findFirst.mockResolvedValue(orgRule(500));
    });

    it('comes right after the deposit, and an onboarding can complete without it', () => {
      expect(ONBOARDING_STEP_KEYS.slice(5, 7)).toEqual(['deposit', 'late-fees']);
      expect(OPTIONAL_ONBOARDING_STEP_KEYS).toEqual(['late-fees']);
    });

    it('saves late fees off with no confirmation and no policy', async () => {
      await service.updateOnboardingStep('ob-1', 'late-fees', { enabled: false });

      expect(savedStep()).toEqual({ enabled: false, confirmedPolicy: null });
    });

    it('refuses turning late fees on without the legal confirmation', async () => {
      await expect(
        service.updateOnboardingStep('ob-1', 'late-fees', { enabled: true, policy: 'DEFAULT' }),
      ).rejects.toThrow(new BadRequestException(LATE_FEE_LEGAL_CONFIRMATION));
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it('refuses the default when the property has none', async () => {
      client.lateFeeRule.findFirst.mockResolvedValue(null);

      await expect(
        service.updateOnboardingStep('ob-1', 'late-fees', { enabled: true, policy: 'DEFAULT', confirmLegal: true }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it('keeps the default policy staff confirmed', async () => {
      await service.updateOnboardingStep('ob-1', 'late-fees', { enabled: true, policy: 'DEFAULT', confirmLegal: true });

      expect(savedStep()).toMatchObject(confirmedDefault);
    });

    it('refuses a confirmed policy sent in by the client', async () => {
      await expect(service.updateOnboardingStep('ob-1', 'late-fees', confirmedDefault)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(client.residentOnboarding.update).not.toHaveBeenCalled();
    });

    it('needs a unit first', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({ ...inProgressRow, stepsState: {} });

      await expect(service.updateOnboardingStep('ob-1', 'late-fees', { enabled: false })).rejects.toThrow(
        'Choose a unit before late fees.',
      );
    });

    it('offers the default for the chosen unit with the detail', async () => {
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        resident: null,
        unit: { id: UNIT_ID, unitNo: '102', property: { id: 'property-1', name: 'Brickstone' } },
      });

      await expect(service.getOnboarding('ob-1')).resolves.toMatchObject({ lateFeeDefault: orgDefault });
      expect(client.property.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'property-1' } }));
    });

    describe('at completion', () => {
      const arrangeCompletion = (lateFees: Record<string, unknown> | null, rule: object | null = orgRule(500)) => {
        client.residentOnboarding.findFirst.mockResolvedValue({
          ...inProgressRow,
          stepsState: lateFees ? { ...completedState, 'late-fees': { completedAt: at, data: lateFees } } : completedState,
        });
        mockCompletionLookups({ unitNo: '102' });
        client.lateFeeRule.findFirst.mockResolvedValue(rule);
        client.lease.create.mockImplementation(({ data }: { data: object }) =>
          Promise.resolve({ id: 'lease-1', residentId: RESIDENT_ID, ...data }),
        );
      };
      const leaseData = (): Record<string, unknown> => {
        const [[create]] = client.lease.create.mock.calls as [[{ data: Record<string, unknown> }]];
        return create.data;
      };
      const lateFeeAudits = () =>
        (audit.record.mock.calls as [unknown, { action: string }][])
          .map(([, event]) => event)
          .filter((event) => event.action === 'LEASE_LATE_FEES_CHANGED');

      it('turns late fees on with the confirmed default, and audits the confirmation', async () => {
        arrangeCompletion(confirmedDefault);

        await service.completeOnboarding('ob-1');

        expect(leaseData()).toMatchObject({ autoLateFeesEnabled: true, lateFeeSource: 'ORG_DEFAULT', lateFeeGraceDays: 5 });
        expect(Number(leaseData().lateFeeFixedAmount)).toBe(500);
        expect(lateFeeAudits()).toEqual([
          expect.objectContaining({
            target: { type: 'LEASE', id: 'lease-1', label: 'Ada Lovelace · 102' },
            after: expect.objectContaining({
              automaticLateFees: 'On',
              policy: 'Organization default',
              legalConfirmed: 'Yes',
            }) as object,
          }),
        ]);
      });

      it('locks a custom policy as entered, storing a percent as a fraction', async () => {
        arrangeCompletion({
          enabled: true,
          policy: 'CUSTOM',
          graceDays: 3,
          fee: { kind: 'PERCENT', percent: 5 },
          confirmLegal: true,
          confirmedPolicy: { source: 'CUSTOM', graceDays: 3, fee: { kind: 'PERCENT', percent: '5.00' } },
        });

        await service.completeOnboarding('ob-1');

        expect(leaseData()).toMatchObject({ autoLateFeesEnabled: true, lateFeeSource: 'CUSTOM', lateFeeGraceDays: 3 });
        expect(Number(leaseData().lateFeePercentRate)).toBe(0.05);
      });

      it('asks to confirm again when the default changed after the step', async () => {
        arrangeCompletion(confirmedDefault, orgRule(600));

        await expect(service.completeOnboarding('ob-1')).rejects.toThrow(
          'The default late-fee policy changed after the late fees step. Redo the late fees step.',
        );
        expect(client.lease.create).not.toHaveBeenCalled();
      });

      it('asks to redo the step when the default it chose is gone', async () => {
        arrangeCompletion(confirmedDefault, null);

        await expect(service.completeOnboarding('ob-1')).rejects.toThrow('Redo the late fees step.');
        expect(client.lease.create).not.toHaveBeenCalled();
      });

      it('keeps late fees off, locking the default for reference, when the answer was no', async () => {
        arrangeCompletion({ enabled: false, confirmedPolicy: null });

        await service.completeOnboarding('ob-1');

        expect(leaseData()).toMatchObject({ autoLateFeesEnabled: false, lateFeeSource: 'ORG_DEFAULT' });
        expect(lateFeeAudits()).toHaveLength(0);
      });

      it('completes with late fees off when the onboarding started before the step existed', async () => {
        arrangeCompletion(null);

        await service.completeOnboarding('ob-1');

        expect(leaseData()).toMatchObject({ autoLateFeesEnabled: false, lateFeeSource: 'ORG_DEFAULT' });
        expect(lateFeeAudits()).toHaveLength(0);
      });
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
      // Saved before the consent step existed, then given consent.
      client.residentOnboarding.findFirst.mockResolvedValue({
        ...inProgressRow,
        stepsState: { ...legacyState, consent: completedState.consent },
      });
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
