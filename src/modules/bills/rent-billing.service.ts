import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BillType, Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { PropertyScope } from '../../core/auth/property-scope';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantClient, withTenantContext } from '../../core/database/tenant-context';
import { NOT_CANCELLED } from './bill-cancellation';
import { leaseBillSource } from './bill-source';
import { addDaysUtc, candidatePeriods, monthKey, rentDueDate } from './billing-period.util';

export interface RentRunResult {
  created: number;
  skipped: number;
}

/** What a rent run started now would do, without doing it. */
export interface RentRunPreview {
  /** Rent bills the run would create. */
  count: number;
}

interface PendingRentBills {
  rows: Prisma.BillCreateManyInput[];
  skipped: number;
}

const GENERATION_LEAD_DAYS = 7;

@Injectable()
export class RentBillingService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RentBillingService.name);
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
    void this.runForAllOrganizations('boot');
  }

  @Cron('0 30 2 * * *', { timeZone: 'Asia/Manila' })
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
            `Rent run failed for organization ${organization.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }
      this.logger.log(
        `Rent run (${trigger}): ${created} created, ${skipped} skipped across ${organizations.length} organization(s)`,
      );
    } catch (error) {
      this.logger.error(
        'Rent run could not enumerate organizations',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }

  /** `scope` narrows a run someone starts by hand to their own properties. */
  async runForOrganization(organizationId: string, scope: PropertyScope = PropertyScope.ALL): Promise<RentRunResult> {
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
  ): Promise<RentRunPreview> {
    const { rows } = await this.pendingBills(withTenantContext(this.prisma, organizationId), organizationId, scope);
    return { count: rows.length };
  }

  /** The rent bills due within the lead window that no earlier bill already covers. */
  private async pendingBills(db: TenantClient, organizationId: string, scope: PropertyScope): Promise<PendingRentBills> {
    const today = dateOnlyToday();
    const horizon = addDaysUtc(today, GENERATION_LEAD_DAYS);
    const periods = candidatePeriods(today);

    const leases = await db.lease.findMany({
      where: scope.leaseWhere(activeLeaseFilter(today)),
      select: { id: true, residentId: true, monthlyRent: true, dueDay: true, startDate: true, endDate: true },
    });
    if (leases.length === 0) return { rows: [], skipped: 0 };

    const existing = await db.bill.findMany({
      where: {
        type: BillType.RENT,
        leaseId: { in: leases.map((lease) => lease.id) },
        // A cancelled bill frees its month, so the run raises a corrected bill.
        ...NOT_CANCELLED,
        dueDate: { gte: periods[0], lt: addDaysUtc(rentDueDate(periods[2], 31), 1) },
      },
      select: { leaseId: true, dueDate: true },
    });
    const billedMonths = new Set(
      existing.flatMap((bill) => (bill.leaseId ? [monthKey(bill.leaseId, bill.dueDate)] : [])),
    );

    const rows: Prisma.BillCreateManyInput[] = [];
    let skipped = 0;
    for (const lease of leases) {
      for (const period of periods) {
        const dueDate = rentDueDate(period, lease.dueDay);
        if (dueDate > horizon) continue;
        if (dueDate < lease.startDate || dueDate > lease.endDate) continue;
        if (billedMonths.has(monthKey(lease.id, dueDate))) {
          skipped += 1;
          continue;
        }
        rows.push({
          organizationId,
          ...leaseBillSource(lease),
          type: BillType.RENT,
          amount: lease.monthlyRent,
          dueDate,
          billingPeriod: period,
        });
      }
    }

    return { rows, skipped };
  }
}
