import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, ParkingBillingBasis, Prisma } from '@prisma/client';

import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { sortLookupRows } from '../../common/utils/lookup-order.util';
import { ratePlanIncrementMinutes } from './rate-plan-increment.util';
import { sortRatePlans } from './rate-plan-order.util';
import { assertParkingWindowPair } from './parking-window.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateRatePlanDTO, RatePlanAmountDTO, RatePlanDurationTierDTO } from './dto/create-rate-plan.dto';
import { UpdateRatePlanDTO } from './dto/update-rate-plan.dto';

export interface RatePlanAmountResponse {
  vehicleTypeId: string;
  vehicleTypeName: string;
  vehicleTypeIsArchived: boolean;
  amount: string;
}

export interface RatePlanDurationTierResponse {
  incrementCount: number;
  amounts: RatePlanAmountResponse[];
}

export interface RatePlanResponse {
  id: string;
  name: string;
  billingBasis: ParkingBillingBasis;
  increment: number;
  incrementMinutes: number;
  windowStartMinute: number | null;
  windowEndMinute: number | null;
  isArchived: boolean;
  /** Never priced a parking stay and is not the gate default, so it can be deleted for good. */
  deletable: boolean;
  amounts: RatePlanAmountResponse[];
  durationTiers: RatePlanDurationTierResponse[];
  overtimeAmounts: RatePlanAmountResponse[];
  createdAt: Date;
  updatedAt: Date;
}

const vehicleTypeSelect = { select: { id: true, name: true, isArchived: true } } as const;

const amountInclude = {
  amounts: { include: { vehicleType: vehicleTypeSelect } },
  durationTiers: {
    orderBy: { sortOrder: 'asc' as const },
    include: { amounts: { include: { vehicleType: vehicleTypeSelect } } },
  },
  overtimeAmounts: { include: { vehicleType: vehicleTypeSelect } },
  _count: { select: { defaultForParkingRules: true } },
} as const;

/**
 * Prices for a live vehicle type. A save rewrites only these: an archived type's stored prices
 * stay, so restoring the type brings them back.
 */
const LIVE_TYPE = { vehicleType: { isArchived: false } } as const;

type RatePlanWithAmounts = Prisma.RatePlanGetPayload<{ include: typeof amountInclude }>;

type PricedAmount = { vehicleTypeId: string; amount: Prisma.Decimal };

const usedPlanMessage = (name: string) => `${name} has priced parking stays, so it can only be archived.`;
const gateDefaultMessage = (name: string) =>
  `${name} is the default plan at the gate. Choose another default in Parking rules first.`;

@Injectable()
export class RatePlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  async createRatePlan(body: CreateRatePlanDTO, actor: AuditActor | null = null): Promise<RatePlanResponse> {
    const windowStartMinute = body.windowStartMinute ?? null;
    const windowEndMinute = body.windowEndMinute ?? null;
    this.assertWindowConfig(windowStartMinute, windowEndMinute, (body.overtimeAmounts ?? []).length);

    const amounts = await this.resolveAmounts(body.amounts);
    const durationTiers = await this.resolveDurationTiers(body.durationTiers ?? []);
    const overtimeAmounts = await this.resolveAmounts(body.overtimeAmounts ?? [], {
      allowEmpty: true,
    });

    try {
      const ratePlan = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const created = await tx.ratePlan.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          name: body.name.trim(),
          billingBasis: body.billingBasis,
          increment: body.increment,
          windowStartMinute,
          windowEndMinute,
          amounts: {
            create: amounts.map((amount) => ({
              organizationId: this.tenantPrisma.organizationId,
              vehicleTypeId: amount.vehicleTypeId,
              amount: amount.amount,
            })),
          },
          durationTiers: {
            create: durationTiers.map((tier, sortOrder) => ({
              organizationId: this.tenantPrisma.organizationId,
              sortOrder,
              incrementCount: tier.incrementCount,
              amounts: {
                create: tier.amounts.map((amount) => ({
                  organizationId: this.tenantPrisma.organizationId,
                  vehicleTypeId: amount.vehicleTypeId,
                  amount: amount.amount,
                })),
              },
            })),
          },
          overtimeAmounts: {
            create: overtimeAmounts.map((amount) => ({
              organizationId: this.tenantPrisma.organizationId,
              vehicleTypeId: amount.vehicleTypeId,
              amount: amount.amount,
            })),
          },
        },
        include: amountInclude,
        });
        await this.recordPlan(tx, actor, AuditAction.RATE_PLAN_CREATED, created, null, { name: created.name });
        return created;
      });
      return this.toRatePlanResponse(ratePlan, false);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Rate plan name already in use');
    }
  }

  async getAllRatePlans(): Promise<RatePlanResponse[]> {
    const [ratePlans, withStays] = await Promise.all([
      this.tenantPrisma.client.ratePlan.findMany({ include: amountInclude }),
      this.findIdsWithStays(),
    ]);
    return sortRatePlans(ratePlans).map((ratePlan) => this.toRatePlanResponse(ratePlan, withStays.has(ratePlan.id)));
  }

  async updateRatePlan(id: string, body: UpdateRatePlanDTO, actor: AuditActor | null = null): Promise<RatePlanResponse> {
    const existing = await this.getRatePlanHeader(id);

    const amounts = body.amounts === undefined ? null : await this.resolveAmounts(body.amounts);
    const durationTiers =
      body.durationTiers === undefined ? null : await this.resolveDurationTiers(body.durationTiers);
    const overtimeExplicit =
      body.overtimeAmounts === undefined
        ? null
        : await this.resolveAmounts(body.overtimeAmounts, { allowEmpty: true });

    const windowStartMinute =
      body.windowStartMinute !== undefined ? body.windowStartMinute : existing.windowStartMinute;
    const windowEndMinute =
      body.windowEndMinute !== undefined ? body.windowEndMinute : existing.windowEndMinute;
    const clearingWindow =
      existing.windowStartMinute !== null &&
      existing.windowEndMinute !== null &&
      windowStartMinute === null &&
      windowEndMinute === null;
    const overtimeAmounts = overtimeExplicit ?? (clearingWindow ? [] : null);
    const overtimeCount = overtimeAmounts?.length ?? existing.overtimeCount;
    this.assertWindowConfig(windowStartMinute, windowEndMinute, overtimeCount);

    const header = {
      ...(body.name !== undefined && { name: body.name.trim() }),
      ...(body.billingBasis !== undefined && { billingBasis: body.billingBasis }),
      ...(body.increment !== undefined && { increment: body.increment }),
      ...(body.windowStartMinute !== undefined && { windowStartMinute: body.windowStartMinute }),
      ...(body.windowEndMinute !== undefined && { windowEndMinute: body.windowEndMinute }),
    };

    const rewriteNested =
      amounts !== null || durationTiers !== null || overtimeAmounts !== null;

    try {
      if (!rewriteNested) {
        const ratePlan = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
          const updated = await tx.ratePlan.update({
            where: { id },
            data: header,
            include: amountInclude,
          });
          if (existing.name !== updated.name) {
            await this.recordPlan(tx, actor, AuditAction.RATE_PLAN_EDITED, updated, { name: existing.name }, { name: updated.name });
          }
          return updated;
        });
        return this.toRatePlanResponse(ratePlan, await this.hasStays(id));
      }

      const ratePlan = await runInTenantTransaction(
        this.prisma,
        this.tenantPrisma.organizationId,
        async (tx) => {
          await tx.ratePlan.update({ where: { id }, data: header });
          if (amounts !== null) {
            await tx.ratePlanAmount.deleteMany({
              where: { ratePlanId: id, organizationId: this.tenantPrisma.organizationId, ...LIVE_TYPE },
            });
            await tx.ratePlanAmount.createMany({
              data: amounts.map((amount) => ({
                organizationId: this.tenantPrisma.organizationId,
                ratePlanId: id,
                vehicleTypeId: amount.vehicleTypeId,
                amount: amount.amount,
              })),
            });
          }
          if (durationTiers !== null) {
            const keptByLength = await this.archivedTypeTierPrices(tx, id);
            await tx.ratePlanDurationTier.deleteMany({
              where: { ratePlanId: id, organizationId: this.tenantPrisma.organizationId },
            });
            for (const [sortOrder, tier] of durationTiers.entries()) {
              const kept = keptByLength.get(tier.incrementCount) ?? [];
              keptByLength.delete(tier.incrementCount);
              await tx.ratePlanDurationTier.create({
                data: {
                  organizationId: this.tenantPrisma.organizationId,
                  ratePlanId: id,
                  sortOrder,
                  incrementCount: tier.incrementCount,
                  amounts: {
                    create: [...tier.amounts, ...kept].map((amount) => ({
                      organizationId: this.tenantPrisma.organizationId,
                      vehicleTypeId: amount.vehicleTypeId,
                      amount: amount.amount,
                    })),
                  },
                },
              });
            }
          }
          if (overtimeAmounts !== null) {
            // Without a window no overtime price applies, an archived type's included.
            const keepsWindow = windowStartMinute !== null && windowEndMinute !== null;
            await tx.ratePlanOvertimeAmount.deleteMany({
              where: {
                ratePlanId: id,
                organizationId: this.tenantPrisma.organizationId,
                ...(keepsWindow ? LIVE_TYPE : {}),
              },
            });
            if (overtimeAmounts.length > 0) {
              await tx.ratePlanOvertimeAmount.createMany({
                data: overtimeAmounts.map((amount) => ({
                  organizationId: this.tenantPrisma.organizationId,
                  ratePlanId: id,
                  vehicleTypeId: amount.vehicleTypeId,
                  amount: amount.amount,
                })),
              });
            }
          }
          const updated = await tx.ratePlan.findFirstOrThrow({ where: { id }, include: amountInclude });
          const nameChanged = existing.name !== updated.name;
          await this.recordPlan(
            tx,
            actor,
            AuditAction.RATE_PLAN_EDITED,
            updated,
            nameChanged ? { name: existing.name } : {},
            nameChanged ? { name: updated.name, rates: 'Updated' } : { rates: 'Updated' },
          );
          return updated;
        },
      );
      return this.toRatePlanResponse(ratePlan, await this.hasStays(id));
    } catch (error) {
      throw mapPrismaWriteError(error, 'Rate plan name already in use');
    }
  }

  async archiveRatePlan(id: string, actor: AuditActor | null = null): Promise<RatePlanResponse> {
    return this.setArchived(id, true, actor);
  }

  async restoreRatePlan(id: string): Promise<RatePlanResponse> {
    return this.setArchived(id, false);
  }

  private async setArchived(id: string, isArchived: boolean, actor: AuditActor | null = null): Promise<RatePlanResponse> {
    const header = await this.getRatePlanHeader(id);
    if (isArchived) await this.assertNotGateDefault(header);

    const ratePlan = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.ratePlan.update({
        where: { id },
        data: { isArchived },
        include: amountInclude,
      });
      if (isArchived) {
        await this.recordPlan(
          tx,
          actor,
          AuditAction.RATE_PLAN_ARCHIVED,
          updated,
          { status: 'Active' },
          { status: 'Archived' },
        );
      }
      return updated;
    });
    return this.toRatePlanResponse(ratePlan, await this.hasStays(id));
  }

  /** Deletes a plan for good, only when no stay was priced with it and the gate does not default to it. */
  async deleteRatePlan(id: string, actor: AuditActor | null = null): Promise<{ id: string }> {
    const plan = await this.tenantPrisma.client.ratePlan.findFirst({
      where: { id },
      select: {
        id: true,
        name: true,
        isArchived: true,
        _count: { select: { defaultForParkingRules: true } },
      },
    });
    if (!plan) throw new NotFoundException('Rate plan not found');
    if (await this.hasStays(id)) throw new ConflictException(usedPlanMessage(plan.name));
    if (plan._count.defaultForParkingRules > 0) throw new ConflictException(gateDefaultMessage(plan.name));

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.ratePlan.delete({ where: { id } });
      await this.recordPlan(
        tx,
        actor,
        AuditAction.RATE_PLAN_DELETED,
        plan,
        { status: plan.isArchived ? 'Archived' : 'Active' },
        { status: 'Deleted' },
      );
    });
    return { id };
  }

  /** Opening-band prices of archived types, keyed by band length, to carry over a save. */
  private async archivedTypeTierPrices(
    tx: Prisma.TransactionClient,
    ratePlanId: string,
  ): Promise<Map<number, PricedAmount[]>> {
    const rows = await tx.ratePlanDurationTierAmount.findMany({
      where: { durationTier: { ratePlanId }, vehicleType: { isArchived: true } },
      select: { vehicleTypeId: true, amount: true, durationTier: { select: { incrementCount: true, sortOrder: true } } },
      orderBy: { durationTier: { sortOrder: 'asc' } },
    });
    const byLength = new Map<number, { sortOrder: number; amounts: PricedAmount[] }>();
    for (const row of rows) {
      const { incrementCount, sortOrder } = row.durationTier;
      const band = byLength.get(incrementCount) ?? { sortOrder, amounts: [] };
      // Two bands of one length: the first keeps its prices, as it is the one a save matches.
      if (band.sortOrder !== sortOrder) continue;
      band.amounts.push({ vehicleTypeId: row.vehicleTypeId, amount: row.amount });
      byLength.set(incrementCount, band);
    }
    return new Map([...byLength].map(([length, band]) => [length, band.amounts]));
  }

  private async recordPlan(
    tx: Prisma.TransactionClient,
    actor: AuditActor | null,
    action: AuditAction,
    plan: { id: string; name: string },
    before: Prisma.InputJsonObject | null,
    after: Prisma.InputJsonObject,
  ): Promise<void> {
    await this.audit.record(tx, {
      organizationId: this.tenantPrisma.organizationId,
      action,
      actor,
      target: { type: AuditTargetType.RATE_PLAN, id: plan.id, label: plan.name },
      propertyId: null,
      ...(before ? { before } : {}),
      after,
    });
  }

  private async resolveDurationTiers(
    tiers: RatePlanDurationTierDTO[],
  ): Promise<{ incrementCount: number; amounts: PricedAmount[] }[]> {
    const resolved: { incrementCount: number; amounts: PricedAmount[] }[] = [];
    for (const tier of tiers) {
      resolved.push({
        incrementCount: tier.incrementCount,
        amounts: await this.resolveAmounts(tier.amounts),
      });
    }
    return resolved;
  }

  private async resolveAmounts(
    amounts: RatePlanAmountDTO[],
    options: { allowEmpty?: boolean } = {},
  ): Promise<PricedAmount[]> {
    if (amounts.length === 0) {
      if (options.allowEmpty) return [];
      throw new BadRequestException('Set a price for at least one vehicle type');
    }

    const ids = amounts.map((amount) => amount.vehicleTypeId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Each vehicle type can only appear once on a rate plan');
    }

    const vehicleTypes = await this.tenantPrisma.client.vehicleType.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, isArchived: true },
    });
    if (vehicleTypes.length !== ids.length) {
      throw new BadRequestException('One or more vehicle types were not found');
    }
    const archived = vehicleTypes.filter((type) => type.isArchived).map((type) => type.name);
    if (archived.length > 0) {
      throw new BadRequestException(
        `${archived.join(', ')} ${archived.length === 1 ? 'is' : 'are'} archived. Restore it in Vehicle types to set a price.`,
      );
    }

    return amounts.map((amount) => ({
      vehicleTypeId: amount.vehicleTypeId,
      amount: new Prisma.Decimal(amount.amount),
    }));
  }

  private assertWindowConfig(
    windowStartMinute: number | null,
    windowEndMinute: number | null,
    overtimeCount: number,
  ): void {
    try {
      assertParkingWindowPair(windowStartMinute, windowEndMinute);
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : 'Enter a valid time window.');
    }
    const hasWindow = windowStartMinute !== null && windowEndMinute !== null;
    if (hasWindow && overtimeCount === 0) {
      throw new BadRequestException('Set an overtime price for at least one vehicle type');
    }
    if (!hasWindow && overtimeCount > 0) {
      throw new BadRequestException('Overtime prices need a time window');
    }
  }

  /**
   * The gate charges the cheapest live plan, so it needs at least one: the default plan cannot be
   * archived or deleted, which keeps one live plan for every organization.
   */
  private async assertNotGateDefault(plan: { id: string; name: string }): Promise<void> {
    const defaults = await this.tenantPrisma.client.parkingRules.count({
      where: { defaultTransientRatePlanId: plan.id },
    });
    if (defaults > 0) throw new ConflictException(gateDefaultMessage(plan.name));
  }

  private async hasStays(id: string): Promise<boolean> {
    return (await this.findIdsWithStays(id)).has(id);
  }

  /** The plans that priced a stay. Each stops at its first stay: counting them would read every stay ever made. */
  private async findIdsWithStays(id?: string): Promise<Set<string>> {
    const used = await this.tenantPrisma.client.ratePlan.findMany({
      where: { ...(id && { id }), parkingSessions: { some: {} } },
      select: { id: true },
    });
    return new Set(used.map((ratePlan) => ratePlan.id));
  }

  private async getRatePlanHeader(id: string): Promise<{
    id: string;
    name: string;
    windowStartMinute: number | null;
    windowEndMinute: number | null;
    overtimeCount: number;
  }> {
    const existing = await this.tenantPrisma.client.ratePlan.findFirst({
      where: { id },
      select: {
        id: true,
        name: true,
        windowStartMinute: true,
        windowEndMinute: true,
        _count: { select: { overtimeAmounts: { where: LIVE_TYPE } } },
      },
    });
    if (!existing) throw new NotFoundException('Rate plan not found');
    return {
      id: existing.id,
      name: existing.name,
      windowStartMinute: existing.windowStartMinute,
      windowEndMinute: existing.windowEndMinute,
      overtimeCount: existing._count.overtimeAmounts,
    };
  }

  toRatePlanResponse(ratePlan: RatePlanWithAmounts, hasStays: boolean): RatePlanResponse {
    return {
      id: ratePlan.id,
      name: ratePlan.name,
      billingBasis: ratePlan.billingBasis,
      increment: ratePlan.increment,
      incrementMinutes: ratePlanIncrementMinutes(ratePlan.billingBasis, ratePlan.increment),
      windowStartMinute: ratePlan.windowStartMinute,
      windowEndMinute: ratePlan.windowEndMinute,
      isArchived: ratePlan.isArchived,
      deletable: !hasStays && ratePlan._count.defaultForParkingRules === 0,
      amounts: this.toAmountResponses(ratePlan.amounts),
      durationTiers: ratePlan.durationTiers.map((tier) => ({
        incrementCount: tier.incrementCount,
        amounts: this.toAmountResponses(tier.amounts),
      })),
      overtimeAmounts: this.toAmountResponses(ratePlan.overtimeAmounts),
      createdAt: ratePlan.createdAt,
      updatedAt: ratePlan.updatedAt,
    };
  }

  private toAmountResponses(
    rows: {
      amount: Prisma.Decimal;
      vehicleType: { id: string; name: string; isArchived: boolean };
    }[],
  ): RatePlanAmountResponse[] {
    return sortLookupRows(
      rows.map((row) => ({
        name: row.vehicleType.name,
        isArchived: row.vehicleType.isArchived,
        vehicleTypeId: row.vehicleType.id,
        vehicleTypeName: row.vehicleType.name,
        vehicleTypeIsArchived: row.vehicleType.isArchived,
        amount: row.amount.toFixed(2),
      })),
    ).map((row) => ({
      vehicleTypeId: row.vehicleTypeId,
      vehicleTypeName: row.vehicleTypeName,
      vehicleTypeIsArchived: row.vehicleTypeIsArchived,
      amount: row.amount,
    }));
  }
}
