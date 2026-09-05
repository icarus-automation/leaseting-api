import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BillType, KitEventStatus, KitEventType, KitSeverity, Prisma } from '@prisma/client';

import { activeLeaseFilter, overdueBillFilter } from '../../common/utils/lease-filters.util';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../../common/constants/confirmed-payment.const';
import { AiService } from '../../core/ai/ai.service';
import { FLAVOR_PROMPT, MAX_FLAVOR_CHARS, flavorSchema } from './kit-flavor.prompt';
import { PrismaService } from '../../core/database/prisma.service';
import { withTenantContext } from '../../core/database/tenant-context';
import { dateOnlyToday } from '../../common/utils/date.util';
// Pure date helpers, with no billing behaviour coming along with them.
import { addDaysUtc, diffDaysUtc } from '../bills/billing-period.util';
import {
  groupOverdueRentByTenant, leaseExpiringKey, unitVacantKey,
  type OverdueRentBill,
} from './kit-event.util';
import { leaseExpiringMessage, rentOverdueMessage, unitVacantMessage } from './kit-message.util';

/** Lease warnings fire as the term crosses each of these, soonest first. */
const LEASE_EXPIRY_STAGES = [15, 30, 60] as const;
/** A unit has to sit empty this long before it is worth mentioning. */
const VACANT_THRESHOLD_DAYS = 30;
/**
 * Kit shows one item at a time, so only the top slice ever gets an LLM line.
 * Bounds nightly spend to a constant regardless of portfolio size.
 */
const FLAVOR_BUDGET = 10;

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

/**
 * One thing Kit has noticed, before it meets the database.
 *
 * entityType/entityId name what the card should *open*, which is not always
 * the record the rule fired on: an overdue bill is best acted on from the
 * tenant's page, an idle unit from its property's floor plan. dedupeKey still
 * keys on the underlying record, so identity and destination stay independent.
 */
interface DetectedEvent {
  dedupeKey: string;
  type: KitEventType;
  severity: KitSeverity;
  entityType: string;
  entityId: string;
  message: string;
  rank: number;
}

type TenantDb = ReturnType<typeof withTenantContext>;

/**
 * The nightly sweep behind Kit. Runs at 03:00 Manila — after RentBillingService
 * at 02:30, so the day's rent bills exist before overdue is judged — plus on
 * boot, since the server isn't guaranteed to be up at 3am.
 *
 * Deliberately independent of PaymentRemindersService: Kit's correctness must
 * not depend on whether the SMS gateway is configured.
 *
 * Each org runs in its own try/catch, and detection completes before any write
 * so a failing rule can never leave the resolve pass working from a half-built
 * picture of what is currently true.
 */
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

  /**
   * Cron/boot entry point — no session org here, so the plain client
   * enumerates ids (organizations carries no RLS policy) and every per-org
   * query then runs under withTenantContext.
   */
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
          // One broken org must never block the rest of the portfolio.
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

    // 1. Anything still open that no rule reported is no longer true — rent
    //    got paid, a lease was renewed, a unit was let. Kit going quiet on its
    //    own is what keeps it trustworthy.
    //
    //    DISMISSED rows are swept too, not just ACTIVE ones. They used to be
    //    left alone on the reasoning that a human had already handled them,
    //    which held while dismissal was permanent — but a dismissed row can now
    //    be brought back, and one whose condition cleared months ago would
    //    return as a finding about a bill that has since been paid.
    const open = [KitEventStatus.ACTIVE, KitEventStatus.DISMISSED];
    const resolved = await db.kitEvent.updateMany({
      where:
        detectedKeys.length > 0
          ? { status: { in: open }, dedupeKey: { notIn: detectedKeys } }
          : { status: { in: open } },
      data: { status: KitEventStatus.RESOLVED, resolvedAt: new Date() },
    });

    // 2. Refresh what still holds. "5 days overdue" has to become "6 days
    //    overdue" tomorrow, so message/rank/severity are rewritten — but never
    //    status (a dismissed item stays dismissed) and never flavor.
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
          // Destination is refreshed too: where a finding is best acted on can
          // change as the app grows detail pages, and rows written under the
          // old mapping would otherwise keep linking somewhere useless.
          entityType: event.entityType,
          entityId: event.entityId,
        },
      });
      refreshed += 1;
    }

    // 3. New findings. skipDuplicates + the unique keeps a concurrent run safe.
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

  /**
   * Unpaid RENT past its due date. Scoped to rent on purpose — utilities have
   * their own cadence and would drown the signal Kit exists to carry.
   *
   * Merged per tenant, not per bill: a tenant with two overdue rent bills is
   * one debt, and used to surface as two separate URGENT rows with two
   * different "days overdue" figures for the same underlying problem.
   */
  private async detectOverdueRent(db: TenantDb, today: Date): Promise<DetectedEvent[]> {
    const bills = await db.bill.findMany({
      where: { ...overdueBillFilter(today), type: BillType.RENT },
      select: {
        amount: true,
        dueDate: true,
        payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
        lease: {
          select: {
            tenant: { select: { id: true, firstName: true, lastName: true } },
            unit: { select: { unitNo: true } },
          },
        },
      },
    });

    const facts: OverdueRentBill[] = bills.flatMap((bill) => {
      const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
      const outstanding = bill.amount.minus(paid);
      // Fully covered but not yet flipped to PAID — nothing to chase.
      if (outstanding.lessThanOrEqualTo(0)) return [];

      return [{
        tenantId: bill.lease.tenant.id,
        tenantName: `${bill.lease.tenant.firstName} ${bill.lease.tenant.lastName}`.trim(),
        unitNo: bill.lease.unit.unitNo,
        daysOverdue: diffDaysUtc(bill.dueDate, today),
        outstanding,
      }];
    });

    return groupOverdueRentByTenant(facts).map((group) => ({
      dedupeKey: group.dedupeKey,
      type: KitEventType.RENT_OVERDUE,
      severity: KitSeverity.URGENT,
      // Opens the tenant, not the bill: chasing a payment means seeing
      // their lease, their history, and how to contact them.
      entityType: 'Tenant',
      entityId: group.tenantId,
      message: rentOverdueMessage(
        {
          tenantName: group.tenantName,
          unitNo: group.unitNo,
          daysOverdue: group.daysOverdue,
          outstanding: group.outstanding.toNumber(),
        },
        group.dedupeKey,
      ),
      rank: rankFor(KitSeverity.URGENT, group.daysOverdue),
    }));
  }

  /**
   * Active leases inside the renewal window. The stage lives in the dedupe key,
   * so crossing 30d -> 15d opens a new, louder row while the previous stage
   * falls out of the detected set and auto-resolves.
   */
  private async detectExpiringLeases(db: TenantDb, today: Date): Promise<DetectedEvent[]> {
    const widestStage = LEASE_EXPIRY_STAGES[LEASE_EXPIRY_STAGES.length - 1];
    const leases = await db.lease.findMany({
      where: { ...activeLeaseFilter(today), endDate: { lte: addDaysUtc(today, widestStage) } },
      select: {
        id: true,
        endDate: true,
        tenant: { select: { id: true, firstName: true, lastName: true } },
        unit: { select: { unitNo: true } },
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
          // Renewal is a conversation with a person, so open the tenant.
          entityType: 'Tenant',
          entityId: lease.tenant.id,
          message: leaseExpiringMessage(
            {
              tenantName: `${lease.tenant.firstName} ${lease.tenant.lastName}`.trim(),
              unitNo: lease.unit.unitNo,
              daysLeft,
              endDate: lease.endDate,
            },
            dedupeKey,
          ),
          // Closer to expiry outranks further away, within the same band.
          rank: rankFor(severity, widestStage - daysLeft),
        },
      ];
    });
  }

  /**
   * Units with no lease in force. Occupancy is never stored in this schema, so
   * "vacant since" is derived: the latest end/termination across the unit's
   * leases, or the unit's own creation date if it has never been let.
   */
  private async detectVacantUnits(db: TenantDb, today: Date): Promise<DetectedEvent[]> {
    const units = await db.unit.findMany({
      // `none` pushes the occupancy test into SQL, so only genuinely empty
      // units come back and the lease lists stay small. A unit whose next
      // tenant has already signed is excluded too: it is empty today, but
      // telling a manager to fill it is telling them to solve a solved problem.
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
          // Opens the property so the floor plan shows the empty room in
          // context — there is no standalone unit page to land on.
          entityType: 'Property',
          entityId: unit.property.id,
          message: unitVacantMessage(
            { unitNo: unit.unitNo, propertyName: unit.property.name, daysVacant },
            dedupeKey,
          ),
          rank: rankFor(KitSeverity.WARNING, daysVacant),
        },
      ];
    });
  }

  /**
   * Commentary for the highest-ranked rows that don't have any yet. Picking up
   * flavour-less rows (rather than only just-created ones) means a night when
   * the provider was down is retried on the next sweep for free.
   */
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
      // Decorative output, so this resolves to null rather than throwing — the
      // card renders complete without it and the sweep must not stop here.
      const result = await this.ai.optionalObject({
        role: 'flavor',
        organizationId,
        system: FLAVOR_PROMPT,
        messages: [{ role: 'user', content: candidate.message }],
        schema: flavorSchema,
        maxOutputTokens: 120,
        timeoutMs: 15_000,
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

/** Severity decides the band; urgency only orders rows inside it. */
function rankFor(severity: KitSeverity, urgency: number): number {
  return SEVERITY_BAND[severity] + Math.min(Math.max(urgency, 0), MAX_URGENCY);
}

/** Floor a timestamp to UTC midnight so day maths matches @db.Date columns. */
function dateOnly(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}
