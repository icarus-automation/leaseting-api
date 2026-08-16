import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BillStatus, BillType, OnboardingStatus, Prisma, TenantOnboarding } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateOnboardingDTO } from './dto/create-onboarding.dto';
import { FilterOnboardingsDTO } from './dto/filter-onboardings.dto';
import {
  ContractStepDTO,
  LeaseTermsStepDTO,
  MoveInPaymentStepDTO,
  ONBOARDING_STEP_DTOS,
  ONBOARDING_STEP_KEYS,
  OnboardingStepKey,
  TenantStepDTO,
} from './dto/onboarding-step.dto';

interface StepEntry {
  completedAt: string;
  data: Record<string, unknown>;
}

type StepsState = Partial<Record<OnboardingStepKey, StepEntry>>;

export interface OnboardingListItem {
  id: string;
  status: OnboardingStatus;
  currentStepKey: string;
  completedSteps: OnboardingStepKey[];
  totalSteps: number;
  tenant: { id: string; firstName: string; lastName: string } | null;
  unit: { id: string; unitNo: string; property: { id: string; name: string } } | null;
  leaseId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OnboardingDetail extends OnboardingListItem {
  stepsState: StepsState;
}

type OnboardingWithRelations = TenantOnboarding & {
  tenant: { id: string; firstName: string; lastName: string } | null;
  unit: { id: string; unitNo: string; property: { id: string; name: string } } | null;
};

const onboardingRelationsSelect = {
  tenant: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
} as const;

/**
 * Drives the resumable move-in wizard. Steps persist into stepsState as they
 * are filled; the lease — and its opening bills and payments — only exist once
 * completeOnboarding's transaction runs, so a half-done onboarding never flips
 * a unit to occupied or leaves orphaned financial rows.
 */
@Injectable()
export class OnboardingsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
  ) {}

  async createOnboarding(body: CreateOnboardingDTO): Promise<OnboardingDetail> {
    const stepsState: StepsState = {};

    if (body.tenantId) {
      const tenant = await this.tenantPrisma.client.tenant.findFirst({
        where: { id: body.tenantId, isArchived: false },
        select: { id: true },
      });
      if (!tenant) throw new NotFoundException('Tenant not found');
      stepsState.tenant = { completedAt: new Date().toISOString(), data: { tenantId: body.tenantId } };
    }
    if (body.unitId) {
      const unit = await this.tenantPrisma.client.unit.findFirst({
        where: { id: body.unitId, isArchived: false },
        select: { id: true },
      });
      if (!unit) throw new NotFoundException('Unit not found');
    }

    const onboarding = await this.tenantPrisma.client.tenantOnboarding.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        tenantId: body.tenantId,
        unitId: body.unitId,
        currentStepKey: this.nextStepKey(stepsState),
        stepsState: stepsState as Prisma.InputJsonValue,
      },
      include: onboardingRelationsSelect,
    });
    return this.toDetail(onboarding);
  }

  async getAllOnboardings(query: FilterOnboardingsDTO): Promise<OnboardingListItem[]> {
    const onboardings = await this.tenantPrisma.client.tenantOnboarding.findMany({
      where: { ...(query.status && { status: query.status }) },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: onboardingRelationsSelect,
    });
    return onboardings.map((onboarding) => this.toListItem(onboarding));
  }

  async getOnboarding(id: string): Promise<OnboardingDetail> {
    const onboarding = await this.tenantPrisma.client.tenantOnboarding.findFirst({
      where: { id },
      include: onboardingRelationsSelect,
    });
    if (!onboarding) throw new NotFoundException('Onboarding not found');
    return this.toDetail(onboarding);
  }

  async updateOnboardingStep(id: string, stepKey: string, data: Record<string, unknown>): Promise<OnboardingDetail> {
    if (!this.isStepKey(stepKey)) throw new NotFoundException(`Unknown onboarding step: ${stepKey}`);

    const onboarding = await this.tenantPrisma.client.tenantOnboarding.findFirst({ where: { id } });
    if (!onboarding) throw new NotFoundException('Onboarding not found');
    if (onboarding.status !== OnboardingStatus.IN_PROGRESS) {
      throw new ConflictException(`Onboarding is already ${onboarding.status.toLowerCase().replace('_', ' ')}`);
    }

    const stepData = await this.validateStepData(stepKey, data);
    const rowPatch = await this.applyStepSideEffects(onboarding, stepKey, stepData);

    const stepsState = (onboarding.stepsState ?? {}) as StepsState;
    stepsState[stepKey] = {
      completedAt: new Date().toISOString(),
      data: stepData as unknown as Record<string, unknown>,
    };

    const updated = await this.tenantPrisma.client.tenantOnboarding.update({
      where: { id },
      data: {
        ...rowPatch,
        stepsState: stepsState as Prisma.InputJsonValue,
        currentStepKey: this.nextStepKey(stepsState),
      },
      include: onboardingRelationsSelect,
    });
    return this.toDetail(updated);
  }

  /**
   * The point of no return: creates the lease, posts the opening bills (rent
   * advance + security deposit) and the move-in payments against them, then
   * marks the onboarding COMPLETED — all in one transaction.
   */
  async completeOnboarding(id: string): Promise<OnboardingDetail> {
    const completed = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const onboarding = await tx.tenantOnboarding.findFirst({ where: { id } });
      if (!onboarding) throw new NotFoundException('Onboarding not found');
      if (onboarding.status !== OnboardingStatus.IN_PROGRESS) {
        throw new ConflictException(`Onboarding is already ${onboarding.status.toLowerCase().replace('_', ' ')}`);
      }

      const stepsState = (onboarding.stepsState ?? {}) as StepsState;
      const missing = ONBOARDING_STEP_KEYS.filter((key) => !stepsState[key]?.completedAt);
      if (missing.length > 0) {
        throw new ConflictException(`Steps not yet completed: ${missing.join(', ')}`);
      }

      const terms = plainToInstance(LeaseTermsStepDTO, stepsState['lease-terms']!.data);
      const moveIn = plainToInstance(MoveInPaymentStepDTO, stepsState['move-in-payment']!.data);
      const tenantId = onboarding.tenantId;
      if (!tenantId) throw new ConflictException('Tenant is no longer attached — redo the tenant step');

      const [unit, tenant] = await Promise.all([
        tx.unit.findFirst({ where: { id: terms.unitId, isArchived: false }, select: { id: true } }),
        tx.tenant.findFirst({ where: { id: tenantId, isArchived: false }, select: { id: true } }),
      ]);
      if (!unit) throw new ConflictException('The chosen unit no longer exists — redo the lease terms step');
      if (!tenant) throw new ConflictException('The tenant no longer exists — redo the tenant step');

      const startDate = new Date(terms.startDate);
      const endDate = new Date(terms.endDate);
      await this.assertNoOverlappingLease(tx, terms.unitId, startDate, endDate);

      const lease = await tx.lease.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          unitId: terms.unitId,
          tenantId,
          startDate,
          endDate,
          monthlyRent: terms.monthlyRent,
          dueDay: terms.dueDay,
          notes: 'Created by tenant onboarding',
        },
      });

      const rent = new Prisma.Decimal(terms.monthlyRent);
      await this.postOpeningBill(tx, lease.id, {
        type: BillType.RENT,
        months: terms.advanceMonths,
        total: rent.times(terms.advanceMonths),
        label: `Move-in advance (${terms.advanceMonths} month${terms.advanceMonths === 1 ? '' : 's'} rent)`,
        paidAmount: new Prisma.Decimal(moveIn.advanceAmount),
        startDate,
        moveIn,
      });
      await this.postOpeningBill(tx, lease.id, {
        type: BillType.OTHER,
        months: terms.depositMonths,
        total: rent.times(terms.depositMonths),
        label: `Security deposit (${terms.depositMonths} month${terms.depositMonths === 1 ? '' : 's'} rent)`,
        paidAmount: new Prisma.Decimal(moveIn.depositAmount),
        startDate,
        moveIn,
      });

      return tx.tenantOnboarding.update({
        where: { id },
        data: { status: OnboardingStatus.COMPLETED, leaseId: lease.id },
        include: onboardingRelationsSelect,
      });
    });
    return this.toDetail(completed);
  }

  async cancelOnboarding(id: string): Promise<OnboardingDetail> {
    const onboarding = await this.tenantPrisma.client.tenantOnboarding.findFirst({ where: { id } });
    if (!onboarding) throw new NotFoundException('Onboarding not found');
    if (onboarding.status !== OnboardingStatus.IN_PROGRESS) {
      throw new ConflictException(`Onboarding is already ${onboarding.status.toLowerCase().replace('_', ' ')}`);
    }

    // Uploaded documents stay on the tenant profile on purpose — they are real
    // records (IDs, contracts) regardless of whether this move-in fell through.
    const cancelled = await this.tenantPrisma.client.tenantOnboarding.update({
      where: { id },
      data: { status: OnboardingStatus.CANCELLED },
      include: onboardingRelationsSelect,
    });
    return this.toDetail(cancelled);
  }

  /** Runs each step's schema DTO (the endpoint is shared, so not the global pipe). */
  private async validateStepData(stepKey: OnboardingStepKey, data: Record<string, unknown>): Promise<object> {
    const instance = plainToInstance(ONBOARDING_STEP_DTOS[stepKey], data);
    const errors = await validate(instance, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) {
      const messages = errors.flatMap((error) => Object.values(error.constraints ?? {}));
      throw new BadRequestException(messages.length > 0 ? messages : 'Invalid step data');
    }
    return instance;
  }

  /** Cross-record checks + row column updates that individual steps demand. */
  private async applyStepSideEffects(
    onboarding: TenantOnboarding,
    stepKey: OnboardingStepKey,
    stepData: object,
  ): Promise<Prisma.TenantOnboardingUpdateInput> {
    const stepsState = (onboarding.stepsState ?? {}) as StepsState;

    if (stepKey === 'tenant') {
      const { tenantId } = stepData as TenantStepDTO;
      const tenant = await this.tenantPrisma.client.tenant.findFirst({
        where: { id: tenantId, isArchived: false },
        select: { id: true },
      });
      if (!tenant) throw new NotFoundException('Tenant not found');
      return { tenant: { connect: { id: tenantId } } };
    }

    if (stepKey === 'requirements' || stepKey === 'contract') {
      if (!onboarding.tenantId) throw new ConflictException('Complete the tenant step first');
    }

    if (stepKey === 'contract') {
      const contract = stepData as ContractStepDTO;
      if (!contract.documentId && contract.deferred !== true) {
        throw new BadRequestException('Upload the signed contract or mark it as deferred');
      }
      if (contract.documentId) {
        const document = await this.tenantPrisma.client.tenantDocument.findFirst({
          where: { id: contract.documentId, tenantId: onboarding.tenantId! },
          select: { id: true },
        });
        if (!document) throw new NotFoundException('Contract document not found on this tenant');
      }
    }

    if (stepKey === 'lease-terms') {
      const terms = stepData as LeaseTermsStepDTO;
      const unit = await this.tenantPrisma.client.unit.findFirst({
        where: { id: terms.unitId, isArchived: false },
        select: { id: true },
      });
      if (!unit) throw new NotFoundException('Unit not found');

      const startDate = new Date(terms.startDate);
      const endDate = new Date(terms.endDate);
      if (endDate <= startDate) throw new BadRequestException('endDate must be after startDate');
      // Early warning; completion re-checks atomically before creating the lease.
      await this.assertNoOverlappingLease(this.tenantPrisma.client, terms.unitId, startDate, endDate);
      return { unit: { connect: { id: terms.unitId } } };
    }

    if (stepKey === 'move-in-payment') {
      const termsEntry = stepsState['lease-terms'];
      if (!termsEntry) throw new ConflictException('Complete the lease terms step first');
      const terms = plainToInstance(LeaseTermsStepDTO, termsEntry.data);
      const moveIn = stepData as MoveInPaymentStepDTO;
      const rent = new Prisma.Decimal(terms.monthlyRent);

      this.assertWithinBill('Advance', new Prisma.Decimal(moveIn.advanceAmount), rent.times(terms.advanceMonths));
      this.assertWithinBill('Deposit', new Prisma.Decimal(moveIn.depositAmount), rent.times(terms.depositMonths));
    }

    return {};
  }

  /** Opening bill + the money captured against it; skipped when months = 0. */
  private async postOpeningBill(
    tx: Prisma.TransactionClient,
    leaseId: string,
    posting: {
      type: BillType;
      months: number;
      total: Prisma.Decimal;
      label: string;
      paidAmount: Prisma.Decimal;
      startDate: Date;
      moveIn: MoveInPaymentStepDTO;
    },
  ): Promise<void> {
    if (posting.months <= 0) return;

    const covered = posting.paidAmount.gte(posting.total);
    const bill = await tx.bill.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        leaseId,
        type: posting.type,
        amount: posting.total,
        dueDate: posting.startDate,
        notes: posting.label,
        ...(covered && { status: BillStatus.PAID, paidAt: new Date() }),
      },
    });

    if (posting.paidAmount.gt(0)) {
      await tx.payment.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          billId: bill.id,
          amount: posting.paidAmount,
          paidOn: new Date(posting.moveIn.paidOn),
          method: posting.moveIn.method,
          referenceNo: posting.moveIn.referenceNo?.trim() || null,
          notes: posting.moveIn.notes?.trim() || null,
        },
      });
    }
  }

  private assertWithinBill(label: string, paid: Prisma.Decimal, billTotal: Prisma.Decimal): void {
    if (paid.gt(billTotal)) {
      throw new BadRequestException(`${label} payment exceeds the billed amount of ${billTotal.toFixed(2)}`);
    }
  }

  // Same rule LeasesService enforces: one lease per unit per period, with
  // terminated leases ignored. Duplicated here so it can run on this module's
  // transaction handle without exporting Leases internals.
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

  private isStepKey(value: string): value is OnboardingStepKey {
    return (ONBOARDING_STEP_KEYS as readonly string[]).includes(value);
  }

  /** First unfinished step in walk order; the last step once everything is done. */
  private nextStepKey(stepsState: StepsState): OnboardingStepKey {
    return (
      ONBOARDING_STEP_KEYS.find((key) => !stepsState[key]?.completedAt) ??
      ONBOARDING_STEP_KEYS[ONBOARDING_STEP_KEYS.length - 1]
    );
  }

  private toListItem(onboarding: OnboardingWithRelations): OnboardingListItem {
    const stepsState = (onboarding.stepsState ?? {}) as StepsState;
    return {
      id: onboarding.id,
      status: onboarding.status,
      currentStepKey: onboarding.currentStepKey,
      completedSteps: ONBOARDING_STEP_KEYS.filter((key) => Boolean(stepsState[key]?.completedAt)),
      totalSteps: ONBOARDING_STEP_KEYS.length,
      tenant: onboarding.tenant,
      unit: onboarding.unit,
      leaseId: onboarding.leaseId,
      createdAt: onboarding.createdAt,
      updatedAt: onboarding.updatedAt,
    };
  }

  private toDetail(onboarding: OnboardingWithRelations): OnboardingDetail {
    return {
      ...this.toListItem(onboarding),
      stepsState: (onboarding.stepsState ?? {}) as StepsState,
    };
  }
}
