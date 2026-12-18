import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BillType, KitEventStatus, KitEventType, KitSeverity, Prisma } from '@prisma/client';

import { activeLeaseFilter, overdueBillFilter } from '../../leases/lease-filters.util';
import { billSourceUnit, billSourceUnitSelect } from '../../bills/bill-source';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../../bills/confirmed-payment.const';
import { AiService } from '../../../core/ai/ai.service';
import { FLAVOR_PROMPT, MAX_FLAVOR_CHARS, flavorSchema } from './kit-flavor.prompt';
import { PrismaService } from '../../../core/database/prisma.service';
import { withTenantContext } from '../../../core/database/tenant-context';
import { dateOnlyToday } from '../../../common/utils/date.util';
import { addDaysUtc, diffDaysUtc } from '../../bills/billing-period.util';
import {
  groupOverdueRentByResident, leaseExpiringKey, unitVacantKey,
  type OverdueRentBill,
} from './kit-event.util';
import { leaseExpiringMessage, rentOverdueMessage, unitVacantMessage } from './kit-message.util';

const LEASE_EXPIRY_STAGES = [15, 30, 60] as const;
const VACANT_THRESHOLD_DAYS = 30;
const FLAVOR_BUDGET = 10;
/** A one-line flavor may still think first: no output cap, and time for it. */
const FLAVOR_TIMEOUT_MS = 30_000;

const SEVERITY_BAND: Record<KitSeverity, number> = {
  [KitSeverity.INFO]: 100_000,
  [KitSeverity.WARNING]: 200_000,
  [KitSeverity.URGENT]: 300_000,
};
const MAX_URGENCY = 9_999;

export interface KitRunResult {
  created: number;
  refreshed: number;
  resolved: number;
  flavored: number;
}

interface DetectedEvent {
  dedupeKey: string;
  type: KitEventType;
  severity: KitSeverity;
  entityType: string;
  entityId: string;
  message: string;
  rank: number;
  /** What staff with property limits filter on: see PropertyScope.kitEventWhere. */
  propertyIds: string[];
}

type TenantDb = ReturnType<typeof withTenantContext>;

@Injectable()
export class KitRulesService implements OnApplicationBootstrap {
  private readonly logger = new Logger(KitRulesService.name);
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiService,
  ) {}

  onApplicationBootstrap(): void {
    void this.runForAllOrganizations('boot');
  }

  @Cron('0 0 3 * * *', { timeZone: 'Asia/Manila' })
  async handleDailyRun(): Promise<void> {
    await this.runForAllOrganizations('cron');
  }

  async runForAllOrganizations(trigger: 'boot' | 'cron'): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const organizations = await this.prisma.organization.findMany({ select: { id: true } });
      const totals: KitRunResult = { created: 0, refreshed: 0, resolved: 0, flavored: 0 };
      for (const organization of organizations) {
        try {
          const result = await this.runForOrganization(organization.id);
          totals.created += result.created;
          totals.refreshed += result.refreshed;
          totals.resolved += result.resolved;
          totals.flavored += result.flavored;
        } catch (error) {
          this.logger.error(
            `Kit sweep failed for organization ${organization.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }
      this.logger.log(
        `Kit sweep (${trigger}): ${totals.created} created, ${totals.refreshed} refreshed, ` +
          `${totals.resolved} resolved, ${totals.flavored} flavored across ${organizations.length} organization(s)`,
      );
    } catch (error) {
      this.logger.error(
        'Kit sweep could not enumerate organizations',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }

  async runForOrganization(organizationId: string): Promise<KitRunResult> {
    const db = withTenantContext(this.prisma, organizationId);
    const today = dateOnlyToday();

    const detected = [
      ...(await this.detectOverdueRent(db, today)),
      ...(await this.detectExpiringLeases(db, today)),
      ...(await this.detectVacantUnits(db, today)),
    ];
    const detectedKeys = detected.map((event) => event.dedupeKey);

    const open = [KitEventStatus.ACTIVE, KitEventStatus.DISMISSED];
    const resolved = await db.kitEvent.updateMany({
      where:
        detectedKeys.length > 0
          ? { status: { in: open }, dedupeKey: { notIn: detectedKeys } }
          : { status: { in: open } },
      data: { status: KitEventStatus.RESOLVED, resolvedAt: new Date() },
    });

    const existing = await db.kitEvent.findMany({
      where: { dedupeKey: { in: detectedKeys } },
      select: { dedupeKey: true },
    });
    const existingKeys = new Set(existing.map((event) => event.dedupeKey));

    let refreshed = 0;
    for (const event of detected) {
      if (!existingKeys.has(event.dedupeKey)) continue;
      await db.kitEvent.update({
        where: { organizationId_dedupeKey: { organizationId, dedupeKey: event.dedupeKey } },
        data: {
          message: event.message,
          rank: event.rank,
          severity: event.severity,
          entityType: event.entityType,
          entityId: event.entityId,
          propertyIds: event.propertyIds,
        },
      });
      refreshed += 1;
    }

    const fresh = detected.filter((event) => !existingKeys.has(event.dedupeKey));
    const created = fresh.length
      ? (
          await db.kitEvent.createMany({
            data: fresh.map((event) => ({ ...event, organizationId })),
            skipDuplicates: true,
          })
        ).count
      : 0;

    const flavored = await this.applyFlavor(db, organizationId);
    return { created, refreshed, resolved: resolved.count, flavored };
  }

  private async detectOverdueRent(db: TenantDb, today: Date): Promise<DetectedEvent[]> {
    const bills = await db.bill.findMany({
      where: { ...overdueBillFilter(today), type: BillType.RENT },
      select: {
        amount: true,
        dueDate: true,
        payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
        resident: { select: { id: true, firstName: true, lastName: true } },
        ...billSourceUnitSelect({ unitNo: true, propertyId: true }),
      },
    });

    const facts: OverdueRentBill[] = bills.flatMap((bill) => {
      const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
      const outstanding = bill.amount.minus(paid);
      if (outstanding.lessThanOrEqualTo(0)) return [];

      const unit = billSourceUnit(bill);
      return [{
        residentId: bill.resident.id,
        residentName: `${bill.resident.firstName} ${bill.resident.lastName}`.trim(),
        unitNo: unit.unitNo,
        propertyId: unit.propertyId,
        daysOverdue: diffDaysUtc(bill.dueDate, today),
        outstanding,
      }];
    });

    return groupOverdueRentByResident(facts).map((group) => ({
      dedupeKey: group.dedupeKey,
      type: KitEventType.RENT_OVERDUE,
      severity: KitSeverity.URGENT,
      entityType: 'Resident',
      entityId: group.residentId,
      message: rentOverdueMessage(
        {
          residentName: group.residentName,
          unitNo: group.unitNo,
          daysOverdue: group.daysOverdue,
          outstanding: group.outstanding.toNumber(),
        },
        group.dedupeKey,
      ),
      rank: rankFor(KitSeverity.URGENT, group.daysOverdue),
      propertyIds: group.propertyIds,
    }));
  }

  private async detectExpiringLeases(db: TenantDb, today: Date): Promise<DetectedEvent[]> {
    const widestStage = LEASE_EXPIRY_STAGES[LEASE_EXPIRY_STAGES.length - 1];
    const leases = await db.lease.findMany({
      where: { ...activeLeaseFilter(today), endDate: { lte: addDaysUtc(today, widestStage) } },
      select: {
        id: true,
        endDate: true,
        resident: { select: { id: true, firstName: true, lastName: true } },
        unit: { select: { unitNo: true, propertyId: true } },
      },
    });

    return leases.flatMap((lease) => {
      const daysLeft = diffDaysUtc(today, lease.endDate);
      const stage = LEASE_EXPIRY_STAGES.find((threshold) => daysLeft <= threshold);
      if (stage === undefined) return [];

      const severity = stage === widestStage ? KitSeverity.INFO : KitSeverity.WARNING;
      const dedupeKey = leaseExpiringKey(lease.id, stage);
      return [
        {
          dedupeKey,
          type: KitEventType.LEASE_EXPIRING,
          severity,
          entityType: 'Resident',
          entityId: lease.resident.id,
          message: leaseExpiringMessage(
            {
              residentName: `${lease.resident.firstName} ${lease.resident.lastName}`.trim(),
              unitNo: lease.unit.unitNo,
              daysLeft,
              endDate: lease.endDate,
            },
            dedupeKey,
          ),
          rank: rankFor(severity, widestStage - daysLeft),
          propertyIds: [lease.unit.propertyId],
        },
      ];
    });
  }

  private async detectVacantUnits(db: TenantDb, today: Date): Promise<DetectedEvent[]> {
    const units = await db.unit.findMany({
      where: {
        isArchived: false,
        leases: { none: activeLeaseFilter(today) },
        NOT: { leases: { some: { terminatedAt: null, startDate: { gt: today } } } },
      },
      select: {
        id: true,
        unitNo: true,
        createdAt: true,
        property: { select: { id: true, name: true } },
        leases: { select: { endDate: true, terminatedAt: true } },
      },
    });

    return units.flatMap((unit) => {
      const vacantSince = unit.leases.reduce(
        (latest, lease) => {
          const ended = dateOnly(lease.terminatedAt ?? lease.endDate);
          return ended > latest ? ended : latest;
        },
        unit.leases.length > 0 ? new Date(0) : dateOnly(unit.createdAt),
      );

      const daysVacant = diffDaysUtc(vacantSince, today);
      if (daysVacant <= VACANT_THRESHOLD_DAYS) return [];

      const dedupeKey = unitVacantKey(unit.id);
      return [
        {
          dedupeKey,
          type: KitEventType.UNIT_VACANT,
          severity: KitSeverity.WARNING,
          entityType: 'Property',
          entityId: unit.property.id,
          message: unitVacantMessage(
            { unitNo: unit.unitNo, propertyName: unit.property.name, daysVacant },
            dedupeKey,
          ),
          rank: rankFor(KitSeverity.WARNING, daysVacant),
          propertyIds: [unit.property.id],
        },
      ];
    });
  }

  private async applyFlavor(db: TenantDb, organizationId: string): Promise<number> {
    if (!this.ai.isConfigured('flavor')) return 0;

    const candidates = await db.kitEvent.findMany({
      where: { status: KitEventStatus.ACTIVE, flavor: null },
      orderBy: { rank: 'desc' },
      take: FLAVOR_BUDGET,
      select: { id: true, message: true },
    });

    let flavored = 0;
    for (const candidate of candidates) {
      const result = await this.ai.optionalObject({
        role: 'flavor',
        organizationId,
        system: FLAVOR_PROMPT,
        messages: [{ role: 'user', content: candidate.message }],
        schema: flavorSchema,
        timeoutMs: FLAVOR_TIMEOUT_MS,
        temperature: 1,
      });
      if (!result) continue;

      const flavor = result.flavor.trim().slice(0, MAX_FLAVOR_CHARS);
      if (!flavor) continue;
      await db.kitEvent.update({ where: { id: candidate.id }, data: { flavor } });
      flavored += 1;
    }
    return flavored;
  }
}

function rankFor(severity: KitSeverity, urgency: number): number {
  return SEVERITY_BAND[severity] + Math.min(Math.max(urgency, 0), MAX_URGENCY);
}

function dateOnly(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}
