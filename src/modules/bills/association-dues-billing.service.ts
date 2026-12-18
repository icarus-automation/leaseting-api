import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BillType, PricingBasis, Prisma, PropertyMode } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { PropertyScope } from '../../core/auth/property-scope';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantClient, withTenantContext } from '../../core/database/tenant-context';
import { NOT_CANCELLED } from './bill-cancellation';
import { ownershipBillSource } from './bill-source';
import { addDaysUtc, candidatePeriods, monthKey, rentDueDate } from './billing-period.util';

export interface AssociationDuesRunResult {
  created: number;
  skipped: number;
}

/** What a dues run started now would do, without doing it. */
export interface AssociationDuesRunPreview {
  /** Association dues bills the run would create. */
  count: number;
}

interface PendingDuesBills {
  rows: Prisma.BillCreateManyInput[];
  skipped: number;
}

const GENERATION_LEAD_DAYS = 7;

@Injectable()
export class AssociationDuesBillingService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AssociationDuesBillingService.name);
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
    void this.runForAllOrganizations('boot');
  }

  @Cron('0 35 2 * * *', { timeZone: 'Asia/Manila' })
  async handleDailyRun(): Promise<void> {
    await this.runForAllOrganizations('cron');
  }

  async runForAllOrganizations(trigger: 'boot' | 'cron'): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const organizations = await this.prisma.organization.findMany({ select: { id: true } });
      let created = 0;
      let skipped = 0;
      for (const organization of organizations) {
        try {
          const result = await this.runForOrganization(organization.id);
          created += result.created;
          skipped += result.skipped;
        } catch (error) {
          this.logger.error(
            `Association dues run failed for organization ${organization.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }
      this.logger.log(
        `Association dues run (${trigger}): ${created} created, ${skipped} skipped across ${organizations.length} organization(s)`,
      );
    } catch (error) {
      this.logger.error(
        'Association dues run could not enumerate organizations',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }

  async runForOrganization(
    organizationId: string,
    scope: PropertyScope = PropertyScope.ALL,
  ): Promise<AssociationDuesRunResult> {
    const db = withTenantContext(this.prisma, organizationId);
    const { rows, skipped } = await this.pendingBills(db, organizationId, scope);
    if (rows.length === 0) return { created: 0, skipped };
    const result = await db.bill.createMany({ data: rows, skipDuplicates: true });
    return { created: result.count, skipped: skipped + (rows.length - result.count) };
  }

  /** How many bills a run started now would create. Reads only, with the run's own selection and skips. */
  async previewForOrganization(
    organizationId: string,
    scope: PropertyScope = PropertyScope.ALL,
  ): Promise<AssociationDuesRunPreview> {
    const { rows } = await this.pendingBills(withTenantContext(this.prisma, organizationId), organizationId, scope);
    return { count: rows.length };
  }

  /** The dues bills due within the lead window that no earlier bill already covers. */
  private async pendingBills(db: TenantClient, organizationId: string, scope: PropertyScope): Promise<PendingDuesBills> {
    const today = dateOnlyToday();
    const horizon = addDaysUtc(today, GENERATION_LEAD_DAYS);
    const periods = candidatePeriods(today);

    const ownerships = await db.unitOwnership.findMany({
      where: scope.ownershipWhere({
        endDate: null,
        startDate: { lte: horizon },
        unit: { isArchived: false, property: { mode: PropertyMode.CONDO, isArchived: false } },
      }),
      select: {
        id: true,
        residentId: true,
        startDate: true,
        unit: {
          select: {
            floorAreaSqm: true,
            property: {
              select: {
                duesPricingBasis: true,
                duesAmount: true,
                duesRatePerSqm: true,
                duesDueDay: true,
              },
            },
          },
        },
      },
    });
    if (ownerships.length === 0) return { rows: [], skipped: 0 };

    const existing = await db.bill.findMany({
      where: {
        type: BillType.ASSOCIATION_DUES,
        ownershipId: { in: ownerships.map((ownership) => ownership.id) },
        billingPeriod: { in: periods },
        // A cancelled bill frees its month, so the run raises a corrected bill.
        ...NOT_CANCELLED,
      },
      select: { ownershipId: true, billingPeriod: true },
    });
    const billedMonths = new Set(
      existing.flatMap((bill) =>
        bill.ownershipId && bill.billingPeriod ? [monthKey(bill.ownershipId, bill.billingPeriod)] : [],
      ),
    );

    const rows: Prisma.BillCreateManyInput[] = [];
    let skipped = 0;
    for (const ownership of ownerships) {
      const settings = ownership.unit.property;
      const amount = this.amountFor(
        settings.duesPricingBasis,
        settings.duesAmount,
        settings.duesRatePerSqm,
        ownership.unit.floorAreaSqm,
      );
      if (amount == null) continue;

      for (const period of periods) {
        const dueDate = rentDueDate(period, settings.duesDueDay);
        if (dueDate > horizon || dueDate < ownership.startDate) continue;
        if (billedMonths.has(monthKey(ownership.id, period))) {
          skipped += 1;
          continue;
        }
        rows.push({
          organizationId,
          ...ownershipBillSource(ownership),
          type: BillType.ASSOCIATION_DUES,
          amount,
          dueDate,
          billingPeriod: period,
        });
      }
    }

    return { rows, skipped };
  }

  private amountFor(
    basis: PricingBasis,
    fixed: Prisma.Decimal | null,
    rate: Prisma.Decimal | null,
    floorArea: Prisma.Decimal | null,
  ): Prisma.Decimal | null {
    if (basis === PricingBasis.FIXED) return fixed;
    return rate && floorArea ? rate.mul(floorArea) : null;
  }
}
