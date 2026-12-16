import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  AuditAction,
  AuditTargetType,
  BillStatus,
  BillType,
  ChargeItemSystemKey,
  OnboardingStatus,
  PaymentMethod,
  PricingBasis,
  Prisma,
  ResidentOnboarding,
} from '@prisma/client';

import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { RESIDENT_ROLE } from '../../core/auth/organization-roles';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { createCredentialUser } from '../../core/auth/provisioning';
import { sendTenantInvite } from '../../core/auth/set-password-link';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateOnboardingDTO } from './dto/create-onboarding.dto';
import { FilterOnboardingsDTO } from './dto/filter-onboardings.dto';
import {
  ChargeLineDTO,
  ConsentStepDTO,
  ContractStepDTO,
  DepositStepDTO,
  LateFeesStepDTO,
  LeaseTermsStepDTO,
  MoveInPaymentStepDTO,
  ONBOARDING_GOVERNMENT_ID_DOCUMENT_LABEL,
  ONBOARDING_STEP_DTOS,
  ONBOARDING_STEP_KEYS,
  OPTIONAL_ONBOARDING_STEP_KEYS,
  OnboardingStepKey,
  OverviewStepDTO,
  ResidentStepDTO,
} from './dto/onboarding-step.dto';
import { normalizeLegacyStepsState } from './legacy-steps.util';
import { priceOnboardingCharges, type UnitPricingInput } from '../properties/rent-pricing';
import { allocateAcknowledgementNo } from '../bills/acknowledgement-number';
import { leaseBillSource } from '../bills/bill-source';
import { emailPaymentReceipt } from '../bills/payment-email';
import { PROPERTY_UTILITY_DEFAULTS_SELECT, resolveLeaseUtilityBilling } from '../leases/lease-utility-billing.util';
import { assertLeaseAllowed } from '../properties/property-mode.util';
import { ensureSystemChargeItem } from '../charge-items/charge-item.defaults';
import {
  assertMonthlyChargeLines,
  depositChargeItemIds,
  resolveOneTimeChargeLines,
  type OneTimeChargeLine,
} from '../charge-items/charge-item.rules';
import { holdDepositPayment, toDepositActor } from '../deposits/deposit-ledger';
import {
  defaultLateFeePolicy,
  leaseLateFeeColumns,
  resolveLeaseLateFeeChoice,
  sameLateFeePolicy,
  toLateFeePolicyResponse,
  type LateFeePolicyResponse,
} from '../late-fees/late-fee-policy';
import { lateFeeAuditWords } from '../leases/lease-late-fees';
import {
  PaymentDestinationsService,
  type ResolvedPaymentMethod,
} from '../payment-destinations/payment-destinations.service';
import { OnboardingPrivacy, PrivacyConsentsService } from '../privacy/privacy-consents.service';

interface StepEntry {
  completedAt: string;
  data: Record<string, unknown>;
}

type StepsState = Partial<Record<OnboardingStepKey, StepEntry>>;

/** What is billed at move-in: the advance, the security deposit, and each one-time charge. */
interface OpeningAmounts {
  advanceDue: Prisma.Decimal;
  depositDue: Prisma.Decimal;
  oneTimeCharges: OneTimeChargeLine[];
}

interface NestedValidationError {
  constraints?: Record<string, string>;
  children?: NestedValidationError[];
}

export interface OnboardingListItem {
  id: string;
  status: OnboardingStatus;
  currentStepKey: string;
  completedSteps: OnboardingStepKey[];
  totalSteps: number;
  resident: { id: string; firstName: string; lastName: string } | null;
  unit: { id: string; unitNo: string; property: { id: string; name: string } } | null;
  leaseId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OnboardingDetail extends OnboardingListItem {
  stepsState: StepsState;
  /** What "Use the default" on the late fees step locks for the chosen unit, or null when there is none. */
  lateFeeDefault: LateFeePolicyResponse | null;
  /** The notice the consent step links, and the attestation recorded here for the current tenant. */
  privacy: OnboardingPrivacy;
}

type OnboardingWithRelations = ResidentOnboarding & {
  resident: { id: string; firstName: string; lastName: string } | null;
  unit: { id: string; unitNo: string; property: { id: string; name: string } } | null;
};

const onboardingRelationsSelect = {
  resident: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
} as const;

const onboardingUnitPropertySelect = { unit: { select: { propertyId: true } } } as const;

const REDO_MOVE_IN_PAYMENT = 'Redo the move-in payment step.';
const REDO_LATE_FEES = 'Redo the late fees step.';
const TENANT_EMAIL_REQUIRED = 'Add an email address for this tenant before continuing.';

export const CONSENT_REQUIRED_MESSAGE = "Record the tenant's privacy consent before requirements.";

@Injectable()
export class OnboardingsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly destinations: PaymentDestinationsService,
    private readonly audit: AuditEventsService,
    private readonly privacyConsents: PrivacyConsentsService,
  ) {}

  async createOnboarding(body: CreateOnboardingDTO): Promise<OnboardingDetail> {
    const stepsState: StepsState = {};

    if (body.residentId) {
      const resident = await this.tenantPrisma.client.resident.findFirst({
        where: { id: body.residentId, isArchived: false },
        select: { id: true },
      });
      if (!resident) throw new NotFoundException('Tenant not found');
      await this.propertyScope.assertResident(body.residentId);
      stepsState.resident = { completedAt: new Date().toISOString(), data: { residentId: body.residentId } };
    }
    if (body.unitId) {
      const unit = await this.tenantPrisma.client.unit.findFirst({
        where: { id: body.unitId, isArchived: false },
        select: { id: true, propertyId: true, property: { select: { mode: true } } },
      });
      if (!unit) throw new NotFoundException('Unit not found');
      await this.propertyScope.assertProperty(unit.propertyId);
      assertLeaseAllowed(unit.property.mode);
    }

    const onboarding = await this.tenantPrisma.client.residentOnboarding.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        residentId: body.residentId,
        unitId: body.unitId,
        currentStepKey: this.nextStepKey(stepsState),
        stepsState: stepsState as Prisma.InputJsonValue,
      },
      include: onboardingRelationsSelect,
    });
    return this.detail(onboarding);
  }

  async getAllOnboardings(query: FilterOnboardingsDTO): Promise<OnboardingListItem[]> {
    const scope = await this.propertyScope.resolve();
    const onboardings = await this.tenantPrisma.client.residentOnboarding.findMany({
      where: scope.onboardingWhere({ ...(query.status && { status: query.status }) }),
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: onboardingRelationsSelect,
    });
    return onboardings.map((onboarding) => this.toListItem(onboarding));
  }

  async getOnboarding(id: string): Promise<OnboardingDetail> {
    const onboarding = await this.tenantPrisma.client.residentOnboarding.findFirst({
      where: { id },
      include: onboardingRelationsSelect,
    });
    if (!onboarding) throw new NotFoundException('Onboarding not found');
    await this.assertOnboardingInScope(onboarding.unit?.property.id);
    return this.detail(onboarding);
  }

  async updateOnboardingStep(
    id: string,
    stepKey: string,
    data: Record<string, unknown>,
    actor: AuditActor | null = null,
  ): Promise<OnboardingDetail> {
    if (!this.isStepKey(stepKey)) throw new NotFoundException(`Unknown onboarding step: ${stepKey}`);

    const onboarding = await this.tenantPrisma.client.residentOnboarding.findFirst({
      where: { id },
      include: onboardingUnitPropertySelect,
    });
    if (!onboarding) throw new NotFoundException('Onboarding not found');
    await this.assertOnboardingInScope(onboarding.unit?.propertyId);
    if (onboarding.status !== OnboardingStatus.IN_PROGRESS) {
      throw new ConflictException(`Onboarding is already ${onboarding.status.toLowerCase().replace('_', ' ')}`);
    }

    const stepData = await this.validateStepData(stepKey, data);
    const stepsState = this.readStepsState(onboarding);
    const rowPatch = await this.applyStepSideEffects(onboarding, stepsState, stepKey, stepData);

    // Consent recorded for one tenant does not carry over to another.
    if (stepKey === 'resident' && (stepData as ResidentStepDTO).residentId !== onboarding.residentId) {
      delete stepsState.consent;
    }

    stepsState[stepKey] = {
      completedAt: new Date().toISOString(),
      data: stepData as unknown as Record<string, unknown>,
    };

    const write = {
      where: { id },
      data: {
        ...rowPatch,
        stepsState: stepsState as Prisma.InputJsonValue,
        currentStepKey: this.nextStepKey(stepsState),
      },
      include: onboardingRelationsSelect,
    } satisfies Prisma.ResidentOnboardingUpdateArgs;

    // The consent record, its audit row, and the step land together or not at all.
    const updated =
      stepKey === 'consent'
        ? await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
            await this.attestConsent(tx, onboarding, stepData as ConsentStepDTO, actor);
            return tx.residentOnboarding.update(write);
          })
        : await this.tenantPrisma.client.residentOnboarding.update(write);
    return this.detail(updated);
  }

  async completeOnboarding(id: string, actor: AuditActor | null = null): Promise<OnboardingDetail> {
    const completed = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const onboarding = await tx.residentOnboarding.findFirst({ where: { id }, include: onboardingUnitPropertySelect });
      if (!onboarding) throw new NotFoundException('Onboarding not found');
      await this.assertOnboardingInScope(onboarding.unit?.propertyId);
      if (onboarding.status !== OnboardingStatus.IN_PROGRESS) {
        throw new ConflictException(`Onboarding is already ${onboarding.status.toLowerCase().replace('_', ' ')}`);
      }

      const stepsState = this.readStepsState(onboarding);
      const missing = ONBOARDING_STEP_KEYS.filter(
        (key) => !stepsState[key]?.completedAt && !OPTIONAL_ONBOARDING_STEP_KEYS.includes(key),
      );
      if (missing.length > 0) {
        throw new ConflictException(`Steps not yet completed: ${missing.join(', ')}`);
      }

      const overview = plainToInstance(OverviewStepDTO, stepsState.overview!.data);
      const terms = plainToInstance(LeaseTermsStepDTO, stepsState['lease-terms']!.data);
      const deposit = plainToInstance(DepositStepDTO, stepsState.deposit!.data);
      const moveIn = plainToInstance(MoveInPaymentStepDTO, stepsState['move-in-payment']!.data);
      const residentId = onboarding.residentId;
      if (!residentId) throw new ConflictException('This tenant is no longer attached. Redo the tenant step.');
      if (!(await this.privacyConsents.hasAttestation(id, residentId))) {
        throw new ConflictException("This tenant's privacy consent is not on record. Redo the consent step.");
      }

      await this.assertGovernmentIdOnFile(tx, residentId);

      const [unit, resident] = await Promise.all([
        tx.unit.findFirst({
          where: { id: overview.unitId, isArchived: false },
          select: {
            id: true,
            propertyId: true,
            pricingBasis: true,
            floorAreaSqm: true,
            ratePerSqmOverride: true,
            unitNo: true,
            property: { select: { name: true, mode: true, defaultRatePerSqm: true, ...PROPERTY_UTILITY_DEFAULTS_SELECT } },
          },
        }),
        tx.resident.findFirst({
          where: { id: residentId, isArchived: false },
          select: { id: true, firstName: true, lastName: true, email: true },
        }),
      ]);
      if (!unit) throw new ConflictException('The chosen unit no longer exists. Redo the overview step.');
      if (!resident) throw new ConflictException('The tenant no longer exists. Redo the tenant step.');
      if (!resident.email?.trim()) throw new UnprocessableEntityException(TENANT_EMAIL_REQUIRED);
      await this.propertyScope.assertProperty(unit.propertyId);
      assertLeaseAllowed(unit.property.mode);

      const startDate = new Date(overview.startDate);
      const endDate = new Date(overview.endDate);
      await this.assertNoOverlappingLease(tx, overview.unitId, startDate, endDate);

      await this.assertStillMonthly(tx, terms);
      const pricedAgain = priceOnboardingCharges(this.pricingInput(unit), terms.charges);
      const rentChanged = pricedAgain.charges.some(
        (line, index) =>
          line.billType !== terms.charges[index]?.billType || line.amount !== terms.charges[index]?.amount,
      );
      if (rentChanged) {
        throw new ConflictException(
          'Per-sqm rent changed after lease terms. Redo lease terms and the move-in payment.',
        );
      }

      this.assertMoveInStillFits(moveIn, stepsState);
      const collected = await this.resolveMoveInMethod(unit.propertyId, moveIn);
      const monthlyRent = pricedAgain.snapshot.monthlyRent;
      const lateFeeColumns = await this.lateFeeColumnsAtCompletion(tx, unit.propertyId, stepsState);
      const lease = await tx.lease.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          unitId: overview.unitId,
          residentId,
          startDate,
          endDate,
          monthlyRent,
          dueDay: terms.dueDay,
          rentCharges: pricedAgain.charges as unknown as Prisma.InputJsonValue,
          rentPricingBasis: pricedAgain.snapshot.rentPricingBasis,
          rentFloorAreaSqm: pricedAgain.snapshot.rentFloorAreaSqm,
          rentRatePerSqm: pricedAgain.snapshot.rentRatePerSqm,
          notes: 'Created by tenant onboarding',
          ...resolveLeaseUtilityBilling(unit.property, terms),
          ...lateFeeColumns,
        },
      });
      if (lease.autoLateFeesEnabled) {
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.LEASE_LATE_FEES_CHANGED,
          actor,
          target: {
            type: AuditTargetType.LEASE,
            id: lease.id,
            label: `${resident.firstName} ${resident.lastName}`.trim() + ` · ${unit.unitNo}`,
          },
          propertyId: unit.propertyId,
          after: { ...lateFeeAuditWords(lease), legalConfirmed: 'Yes' },
        });
      }

      const advanceMonths = this.advanceMonths(deposit);
      const depositMonths = this.depositMonths(deposit);

      await this.postOpeningBill(tx, lease, {
        type: BillType.RENT,
        total: monthlyRent.times(advanceMonths),
        label: `Move-in advance (${this.monthsLabel(advanceMonths)} rent)`,
        paidAmount: new Prisma.Decimal(moveIn.advanceAmount),
        startDate,
        moveIn,
        collected,
        actor,
      });
      const securityDeposit =
        depositMonths > 0
          ? await ensureSystemChargeItem(tx, this.tenantPrisma.organizationId, ChargeItemSystemKey.SECURITY_DEPOSIT)
          : null;
      await this.postOpeningBill(tx, lease, {
        type: securityDeposit?.billType ?? BillType.OTHER,
        total: monthlyRent.times(depositMonths),
        label: `Security deposit (${this.monthsLabel(depositMonths)} rent)`,
        chargeName: securityDeposit?.name,
        isDeposit: securityDeposit?.isDeposit ?? false,
        paidAmount: new Prisma.Decimal(moveIn.depositAmount),
        startDate,
        moveIn,
        collected,
        actor,
      });

      // Each one-time charge is its own bill, named after its charge item. An item tracked
      // as a refundable deposit (such as a key deposit) is read now, not from the saved step.
      const oneTimeCharges = deposit.oneTimeCharges ?? [];
      const depositItems = await depositChargeItemIds(tx, oneTimeCharges.map((charge) => charge.chargeItemId));
      const oneTimeReceived = moveIn.oneTimeAmounts ?? [];
      for (const [index, charge] of oneTimeCharges.entries()) {
        await this.postOpeningBill(tx, lease, {
          type: charge.billType,
          total: new Prisma.Decimal(charge.amount),
          label: charge.description ?? null,
          chargeName: charge.name,
          isDeposit: depositItems.has(charge.chargeItemId) && charge.billType === BillType.OTHER,
          paidAmount: new Prisma.Decimal(oneTimeReceived[index] ?? 0),
          startDate,
          moveIn,
          collected,
          actor,
        });
      }

      await this.inviteTenantIfNeeded(tx, resident, unit);
      const updated = await tx.residentOnboarding.update({
        where: { id },
        data: { status: OnboardingStatus.COMPLETED, leaseId: lease.id, unitId: overview.unitId },
        include: onboardingRelationsSelect,
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.ONBOARDING_COMPLETED,
        actor,
        target: { type: AuditTargetType.ONBOARDING, id: updated.id, label: onboardingLabel(updated) },
        propertyId: updated.unit?.property.id ?? null,
        before: { status: 'In progress' },
        after: { status: 'Completed' },
      });
      return updated;
    });
    return this.detail(completed);
  }

  async cancelOnboarding(id: string, actor: AuditActor | null = null): Promise<OnboardingDetail> {
    const onboarding = await this.tenantPrisma.client.residentOnboarding.findFirst({
      where: { id },
      include: onboardingUnitPropertySelect,
    });
    if (!onboarding) throw new NotFoundException('Onboarding not found');
    await this.assertOnboardingInScope(onboarding.unit?.propertyId);
    if (onboarding.status !== OnboardingStatus.IN_PROGRESS) {
      throw new ConflictException(`Onboarding is already ${onboarding.status.toLowerCase().replace('_', ' ')}`);
    }

    const cancelled = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.residentOnboarding.update({
        where: { id },
        data: { status: OnboardingStatus.CANCELLED },
        include: onboardingRelationsSelect,
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.ONBOARDING_CANCELLED,
        actor,
        target: { type: AuditTargetType.ONBOARDING, id: updated.id, label: onboardingLabel(updated) },
        propertyId: updated.unit?.property.id ?? null,
        before: { status: 'In progress' },
        after: { status: 'Cancelled' },
      });
      return updated;
    });
    return this.detail(cancelled);
  }

  private async validateStepData(stepKey: OnboardingStepKey, data: Record<string, unknown>): Promise<object> {
    const instance = plainToInstance(ONBOARDING_STEP_DTOS[stepKey], data);
    const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) {
      const messages = this.flattenValidationMessages(errors);
      throw new BadRequestException(messages.length > 0 ? messages : 'Invalid step data');
    }
    return instance;
  }

  private flattenValidationMessages(errors: NestedValidationError[]): string[] {
    return errors.flatMap((error) => [
      ...Object.values(error.constraints ?? {}),
      ...this.flattenValidationMessages(error.children ?? []),
    ]);
  }

  private async applyStepSideEffects(
    onboarding: ResidentOnboarding,
    stepsState: StepsState,
    stepKey: OnboardingStepKey,
    stepData: object,
  ): Promise<Prisma.ResidentOnboardingUpdateInput> {
    if (stepKey === 'overview') {
      const overview = stepData as OverviewStepDTO;
      const unit = await this.tenantPrisma.client.unit.findFirst({
        where: { id: overview.unitId, isArchived: false },
        select: { id: true, propertyId: true, property: { select: { mode: true } } },
      });
      if (!unit) throw new NotFoundException('Unit not found');
      await this.propertyScope.assertProperty(unit.propertyId);
      assertLeaseAllowed(unit.property.mode);

      const startDate = new Date(overview.startDate);
      const endDate = new Date(overview.endDate);
      if (endDate <= startDate) throw new BadRequestException('The end date must be after the start date.');
      await this.assertNoOverlappingLease(this.tenantPrisma.client, overview.unitId, startDate, endDate);
      return { unit: { connect: { id: overview.unitId } } };
    }

    if (stepKey === 'resident') {
      const { residentId } = stepData as ResidentStepDTO;
      const resident = await this.tenantPrisma.client.resident.findFirst({
        where: { id: residentId, isArchived: false },
        select: { id: true, email: true },
      });
      if (!resident) throw new NotFoundException('Tenant not found');
      if (!resident.email?.trim()) throw new UnprocessableEntityException(TENANT_EMAIL_REQUIRED);
      await this.propertyScope.assertResident(residentId);
      return { resident: { connect: { id: residentId } } };
    }

    if (stepKey === 'consent' || stepKey === 'requirements' || stepKey === 'contract') {
      if (!onboarding.residentId) throw new ConflictException('Complete the tenant step first');
    }

    if (stepKey === 'requirements') {
      // The wizard's gate: no requirements until this tenant's consent is on record.
      const consented =
        Boolean(stepsState.consent?.completedAt) &&
        (await this.privacyConsents.hasAttestation(onboarding.id, onboarding.residentId!));
      if (!consented) throw new ConflictException(CONSENT_REQUIRED_MESSAGE);
      await this.assertGovernmentIdOnFile(this.tenantPrisma.client, onboarding.residentId!);
    }

    if (stepKey === 'contract') {
      const contract = stepData as ContractStepDTO;
      if (!contract.documentId && contract.deferred !== true) {
        throw new BadRequestException('Upload the signed contract or mark it as deferred');
      }
      if (contract.documentId) {
        const document = await this.tenantPrisma.client.residentDocument.findFirst({
          where: { id: contract.documentId, residentId: onboarding.residentId! },
          select: { id: true },
        });
        if (!document) throw new NotFoundException('Contract document not found on this tenant');
      }
    }

    if (stepKey === 'lease-terms') {
      const terms = stepData as LeaseTermsStepDTO;
      const overview = stepsState.overview?.data as OverviewStepDTO | undefined;
      if (!overview?.unitId) throw new ConflictException('Choose a unit before lease terms.');
      await assertMonthlyChargeLines(this.tenantPrisma.client, terms.charges);

      const unit = await this.tenantPrisma.client.unit.findFirst({
        where: { id: overview.unitId, isArchived: false },
        select: {
          pricingBasis: true,
          floorAreaSqm: true,
          ratePerSqmOverride: true,
          property: { select: { defaultRatePerSqm: true } },
        },
      });
      if (!unit) throw new NotFoundException('Unit not found');

      const priced = priceOnboardingCharges(this.pricingInput(unit), terms.charges);
      if (priced.snapshot.monthlyRent.lte(0)) {
        throw new BadRequestException('The rent charges must add up to more than zero');
      }
      terms.charges = priced.charges;
    }

    if (stepKey === 'deposit') {
      const deposit = stepData as DepositStepDTO;
      if (deposit.collectsAdvance && deposit.advanceMonths < 1) {
        throw new BadRequestException('Advance rent must be at least 1 month, or answer "No"');
      }
      if (deposit.holdsDeposit && deposit.depositMonths < 1) {
        throw new BadRequestException('The security deposit must be at least 1 month, or answer "No"');
      }
      if ((deposit.collectsAdvance || deposit.holdsDeposit) && !stepsState['lease-terms']) {
        throw new ConflictException('Complete the lease terms step first');
      }
      deposit.oneTimeCharges = await resolveOneTimeChargeLines(this.tenantPrisma.client, deposit.oneTimeCharges ?? []);
    }

    if (stepKey === 'late-fees') {
      // Checked now, so a missing default or a bad fee shows on this step rather than at completion.
      const choice = stepData as LateFeesStepDTO;
      const policy = await resolveLeaseLateFeeChoice(
        this.tenantPrisma.client,
        await this.overviewPropertyId(stepsState, 'late fees'),
        choice,
      );
      choice.confirmedPolicy = choice.enabled ? toLateFeePolicyResponse(policy) : null;
    }

    if (stepKey === 'move-in-payment') {
      const due = this.openingAmounts(stepsState);
      if (!due) throw new ConflictException('Complete the lease terms and deposit steps first');
      const moveIn = stepData as MoveInPaymentStepDTO;

      this.assertMoveInWithinBills(moveIn, due);
      await this.destinations.resolvePaymentMethod(await this.overviewPropertyId(stepsState, 'the move-in payment'), moveIn);
    }

    return {};
  }

  /** Records the consent step's attestation for the onboarding's tenant. */
  private async attestConsent(
    tx: Prisma.TransactionClient,
    onboarding: ResidentOnboarding & { unit: { propertyId: string } | null },
    consent: ConsentStepDTO,
    actor: AuditActor | null,
  ): Promise<void> {
    const resident = await tx.resident.findFirst({
      where: { id: onboarding.residentId!, isArchived: false },
      select: { id: true, firstName: true, lastName: true },
    });
    if (!resident) throw new ConflictException('The tenant no longer exists. Redo the tenant step.');
    await this.privacyConsents.attestInOnboarding(tx, {
      organizationId: this.tenantPrisma.organizationId,
      onboardingId: onboarding.id,
      resident,
      noticeVersionId: consent.noticeVersionId,
      actor,
      propertyId: onboarding.unit?.propertyId ?? null,
    });
  }

  private async postOpeningBill(
    tx: Prisma.TransactionClient,
    lease: { id: string; residentId: string },
    posting: {
      type: BillType;
      total: Prisma.Decimal;
      label: string | null;
      /** The charge item the bill is named after, such as Security Deposit or Key Deposit. */
      chargeName?: string | null;
      /** A refundable deposit: what the tenant pays now is held on the lease's deposit ledger. */
      isDeposit?: boolean;
      paidAmount: Prisma.Decimal;
      startDate: Date;
      moveIn: MoveInPaymentStepDTO;
      collected: ResolvedPaymentMethod | null;
      actor: AuditActor | null;
    },
  ): Promise<void> {
    if (posting.total.lte(0)) return;

    const covered = posting.paidAmount.gte(posting.total);
    const bill = await tx.bill.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        ...leaseBillSource(lease),
        type: posting.type,
        chargeName: posting.chargeName ?? null,
        isDeposit: posting.isDeposit ?? false,
        amount: posting.total,
        dueDate: posting.startDate,
        notes: posting.label,
        ...(covered && { status: BillStatus.PAID, paidAt: new Date() }),
      },
    });

    if (posting.paidAmount.gt(0) && posting.collected) {
      const payment = await tx.payment.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          billId: bill.id,
          amount: posting.paidAmount,
          paidOn: new Date(posting.moveIn.paidOn),
          method: posting.collected.method,
          destinationId: posting.collected.destination?.id ?? null,
          checkNumber: posting.collected.checkNumber,
          checkBank: posting.collected.checkBank,
          checkDate: posting.collected.checkDate,
          referenceNo: posting.moveIn.referenceNo?.trim() || null,
          acknowledgementNo: await allocateAcknowledgementNo(tx, this.tenantPrisma.organizationId),
          notes: posting.moveIn.notes?.trim() || null,
          source: 'ONBOARDING',
        },
      });
      await holdDepositPayment(tx, payment, toDepositActor(posting.actor));
      await emailPaymentReceipt(tx, this.tenantPrisma.organizationId, payment);
    }
  }

  /** A tenant with no login yet gets an account and a set-password email. */
  private async inviteTenantIfNeeded(
    tx: Prisma.TransactionClient,
    resident: { id: string; firstName: string; lastName: string; email: string | null },
    unit: { unitNo: string; property: { name: string } },
  ): Promise<void> {
    const existing = await tx.residentAccount.findUnique({ where: { residentId: resident.id }, select: { id: true } });
    if (existing) return;
    const email = resident.email!.trim();
    const user = await createCredentialUser(tx, {
      name: `${resident.firstName} ${resident.lastName}`.trim(),
      email,
    });
    await tx.member.create({
      data: { userId: user.id, organizationId: this.tenantPrisma.organizationId, role: RESIDENT_ROLE },
    });
    await tx.residentAccount.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        residentId: resident.id,
        userId: user.id,
        status: 'ACTIVE',
      },
    });
    await sendTenantInvite(tx, {
      organizationId: this.tenantPrisma.organizationId,
      userId: user.id,
      email,
      tenantName: `${resident.firstName} ${resident.lastName}`.trim(),
      propertyName: unit.property.name,
      unitNo: unit.unitNo,
    });
  }

  /**
   * The late-fee columns the new lease locks. Off, or an onboarding from before late fees
   * were a step, locks the current default for reference with late fees off. On locks what
   * staff confirmed; a default that changed since must be confirmed again.
   */
  private async lateFeeColumnsAtCompletion(
    tx: Prisma.TransactionClient,
    propertyId: string,
    stepsState: StepsState,
  ): Promise<ReturnType<typeof leaseLateFeeColumns>> {
    const entry = stepsState['late-fees'];
    const choice = entry ? plainToInstance(LateFeesStepDTO, entry.data) : null;
    if (!choice?.enabled) return leaseLateFeeColumns(await defaultLateFeePolicy(tx, propertyId), false);

    let policy: Awaited<ReturnType<typeof resolveLeaseLateFeeChoice>>;
    try {
      policy = await resolveLeaseLateFeeChoice(tx, propertyId, choice);
    } catch (error) {
      if (error instanceof BadRequestException || error instanceof ConflictException) {
        throw new ConflictException(`${error.message} ${REDO_LATE_FEES}`);
      }
      throw error;
    }
    if (!sameLateFeePolicy(toLateFeePolicyResponse(policy), choice.confirmedPolicy ?? null)) {
      throw new ConflictException(`The default late-fee policy changed after the late fees step. ${REDO_LATE_FEES}`);
    }
    return leaseLateFeeColumns(policy, true);
  }

  /** The deposit step may have changed after the move-in payment was entered. */
  private assertMoveInStillFits(moveIn: MoveInPaymentStepDTO, stepsState: StepsState): void {
    const due = this.openingAmounts(stepsState);
    if (!due) return;
    try {
      this.assertMoveInWithinBills(moveIn, due);
    } catch (error) {
      if (error instanceof BadRequestException) throw new ConflictException(`${error.message} ${REDO_MOVE_IN_PAYMENT}`);
      throw error;
    }
  }

  /** A charge item made one-time after lease terms were saved cannot become monthly rent. */
  private async assertStillMonthly(tx: Prisma.TransactionClient, terms: LeaseTermsStepDTO): Promise<void> {
    try {
      await assertMonthlyChargeLines(tx, terms.charges ?? []);
    } catch (error) {
      if (error instanceof BadRequestException) throw new ConflictException(`${error.message} Redo lease terms.`);
      throw error;
    }
  }

  /**
   * Checks the move-in payment again at completion, against the unit's property: the
   * destination may have been disabled since, and drafts saved before payment methods
   * changed may hold a method that no longer exists. Nothing collected needs no method.
   */
  private async resolveMoveInMethod(
    propertyId: string,
    moveIn: MoveInPaymentStepDTO,
  ): Promise<ResolvedPaymentMethod | null> {
    const oneTimeReceived = (moveIn.oneTimeAmounts ?? []).reduce((total, amount) => total + amount, 0);
    if (moveIn.advanceAmount <= 0 && moveIn.depositAmount <= 0 && oneTimeReceived <= 0) return null;
    if (!Object.values(PaymentMethod).includes(moveIn.method)) {
      throw new ConflictException(`${REDO_MOVE_IN_PAYMENT} Payment methods are now Cash, Check, or Online.`);
    }
    try {
      return await this.destinations.resolvePaymentMethod(propertyId, moveIn);
    } catch (error) {
      if (error instanceof BadRequestException) {
        throw new ConflictException(`${error.message} ${REDO_MOVE_IN_PAYMENT}`);
      }
      throw error;
    }
  }

  /** The property of the unit chosen in the overview step, for checks that depend on it. */
  private async overviewPropertyId(stepsState: StepsState, beforeStep: string): Promise<string> {
    const overview = stepsState.overview?.data as OverviewStepDTO | undefined;
    if (!overview?.unitId) throw new ConflictException(`Choose a unit before ${beforeStep}.`);
    const unit = await this.tenantPrisma.client.unit.findFirst({
      where: { id: overview.unitId, isArchived: false },
      select: { propertyId: true },
    });
    if (!unit) throw new NotFoundException('Unit not found');
    return unit.propertyId;
  }

  private openingAmounts(stepsState: StepsState): OpeningAmounts | null {
    const termsEntry = stepsState['lease-terms'];
    const depositEntry = stepsState.deposit;
    if (!termsEntry || !depositEntry) return null;

    const terms = plainToInstance(LeaseTermsStepDTO, termsEntry.data);
    const deposit = plainToInstance(DepositStepDTO, depositEntry.data);
    const monthlyRent = this.sumCharges(terms.charges);
    return {
      advanceDue: monthlyRent.times(this.advanceMonths(deposit)),
      depositDue: monthlyRent.times(this.depositMonths(deposit)),
      oneTimeCharges: deposit.oneTimeCharges ?? [],
    };
  }

  /**
   * What was received can't exceed what is billed, for the advance, the deposit, and each
   * one-time charge. The one-time amounts follow the deposit step's charges in order.
   */
  private assertMoveInWithinBills(moveIn: MoveInPaymentStepDTO, due: OpeningAmounts): void {
    this.assertWithinBill('Advance', new Prisma.Decimal(moveIn.advanceAmount), due.advanceDue);
    this.assertWithinBill('Deposit', new Prisma.Decimal(moveIn.depositAmount), due.depositDue);
    const received = moveIn.oneTimeAmounts ?? [];
    if (received.length > due.oneTimeCharges.length) {
      throw new BadRequestException('The one-time charges changed since this payment was entered. Enter it again.');
    }
    due.oneTimeCharges.forEach((charge, index) => {
      this.assertWithinBill(charge.name, new Prisma.Decimal(received[index] ?? 0), new Prisma.Decimal(charge.amount));
    });
  }

  private advanceMonths(deposit: DepositStepDTO): number {
    return deposit.collectsAdvance ? deposit.advanceMonths : 0;
  }

  private depositMonths(deposit: DepositStepDTO): number {
    return deposit.holdsDeposit ? deposit.depositMonths : 0;
  }

  private monthsLabel(months: number): string {
    return `${months} month${months === 1 ? '' : 's'}`;
  }

  private pricingInput(unit: {
    pricingBasis?: PricingBasis;
    floorAreaSqm?: Prisma.Decimal | null;
    ratePerSqmOverride?: Prisma.Decimal | null;
    property?: { defaultRatePerSqm?: Prisma.Decimal | null } | null;
  }): UnitPricingInput {
    return {
      pricingBasis: unit.pricingBasis ?? PricingBasis.FIXED,
      floorAreaSqm: unit.floorAreaSqm ?? null,
      ratePerSqmOverride: unit.ratePerSqmOverride ?? null,
      defaultRatePerSqm: unit.property?.defaultRatePerSqm ?? null,
    };
  }

  private sumCharges(charges: ChargeLineDTO[] | undefined): Prisma.Decimal {
    return (charges ?? []).reduce(
      (total, charge) => total.plus(new Prisma.Decimal(charge.amount)),
      new Prisma.Decimal(0),
    );
  }

  private assertWithinBill(label: string, paid: Prisma.Decimal, billTotal: Prisma.Decimal): void {
    if (paid.gt(billTotal)) {
      throw new BadRequestException(`${label} payment exceeds the billed amount of ${billTotal.toFixed(2)}`);
    }
  }

  private async assertGovernmentIdOnFile(
    db: { residentDocument: { findFirst(args: Prisma.ResidentDocumentFindFirstArgs): Promise<unknown> } },
    residentId: string,
  ): Promise<void> {
    const document = await db.residentDocument.findFirst({
      where: { residentId, label: ONBOARDING_GOVERNMENT_ID_DOCUMENT_LABEL },
      select: { id: true },
    });
    if (!document) {
      throw new BadRequestException('A valid government ID file is required');
    }
  }

  private async assertNoOverlappingLease(
    db: { lease: { findFirst(args: Prisma.LeaseFindFirstArgs): Promise<unknown> } },
    unitId: string,
    startDate: Date,
    endDate: Date,
  ): Promise<void> {
    const overlapping = await db.lease.findFirst({
      where: { unitId, terminatedAt: null, startDate: { lte: endDate }, endDate: { gte: startDate } },
      select: { id: true },
    });
    if (overlapping) throw new ConflictException('Unit already has a lease overlapping this period');
  }

  /** An onboarding follows its unit's property; before a unit is chosen it is open to anyone who handles leases. */
  private async assertOnboardingInScope(propertyId: string | undefined): Promise<void> {
    if (propertyId) await this.propertyScope.assertProperty(propertyId);
  }

  private isStepKey(value: string): value is OnboardingStepKey {
    return (ONBOARDING_STEP_KEYS as readonly string[]).includes(value);
  }

  private readStepsState(onboarding: ResidentOnboarding): StepsState {
    return normalizeLegacyStepsState((onboarding.stepsState ?? {}) as StepsState);
  }

  private nextStepKey(stepsState: StepsState): OnboardingStepKey {
    return (
      ONBOARDING_STEP_KEYS.find((key) => !stepsState[key]?.completedAt) ??
      ONBOARDING_STEP_KEYS[ONBOARDING_STEP_KEYS.length - 1]
    );
  }

  private toListItem(onboarding: OnboardingWithRelations): OnboardingListItem {
    const stepsState = this.readStepsState(onboarding);
    return {
      id: onboarding.id,
      status: onboarding.status,
      currentStepKey: this.isStepKey(onboarding.currentStepKey)
        ? onboarding.currentStepKey
        : this.nextStepKey(stepsState),
      completedSteps: ONBOARDING_STEP_KEYS.filter((key) => Boolean(stepsState[key]?.completedAt)),
      totalSteps: ONBOARDING_STEP_KEYS.length,
      resident: onboarding.resident,
      unit: onboarding.unit,
      leaseId: onboarding.leaseId,
      createdAt: onboarding.createdAt,
      updatedAt: onboarding.updatedAt,
    };
  }

  private async detail(onboarding: OnboardingWithRelations): Promise<OnboardingDetail> {
    return {
      ...this.toListItem(onboarding),
      stepsState: this.readStepsState(onboarding),
      lateFeeDefault: await this.lateFeeDefault(onboarding),
      privacy: await this.privacyConsents.getOnboardingPrivacy(onboarding.id, onboarding.residentId),
    };
  }

  /** Read only while the onboarding is open: a completed one shows its lease instead. */
  private async lateFeeDefault(onboarding: OnboardingWithRelations): Promise<LateFeePolicyResponse | null> {
    if (onboarding.status !== OnboardingStatus.IN_PROGRESS || !onboarding.unit) return null;
    return toLateFeePolicyResponse(await defaultLateFeePolicy(this.tenantPrisma.client, onboarding.unit.property.id));
  }
}

function onboardingLabel(onboarding: OnboardingWithRelations): string {
  const tenant = onboarding.resident
    ? `${onboarding.resident.firstName} ${onboarding.resident.lastName}`.trim()
    : 'Onboarding';
  return onboarding.unit ? `${tenant} · ${onboarding.unit.unitNo}` : tenant;
}
