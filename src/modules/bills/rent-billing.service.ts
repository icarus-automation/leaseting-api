import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BillType, Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../../common/utils/lease-filters.util';
import { PrismaService } from '../../core/database/prisma.service';
import { withTenantContext } from '../../core/database/tenant-context';
import { addDaysUtc, candidatePeriods, monthKey, rentDueDate } from './billing-period.util';

export interface RentRunResult {
  created: number;
  /** Candidates that already had a rent bill for their month. */
  skipped: number;
}

/** Rent bills appear this many days before their due date. */
const GENERATION_LEAD_DAYS = 7;

/**
 * Creates each active lease's monthly RENT bill automatically. Runs daily and
 * on boot (the server isn't guaranteed to run 24/7, so boot is the catch-up).
 * Idempotency is layered: a month-key check skips months already billed —
 * including manual/onboarding rent bills without a billingPeriod — and the
 * (leaseId, type, billingPeriod) unique makes concurrent runs race-free.
 */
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

  /**
   * Cron/boot entry point — runs outside any request, so there is no session
   * org. The organizations table carries no RLS policy, so the plain client
   * can enumerate ids; each org's queries then run under withTenantContext.
   */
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
          // One broken org must never block the rest of the portfolio.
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

  async runForOrganization(organizationId: string): Promise<RentRunResult> {
    const db = withTenantContext(this.prisma, organizationId);
    const today = dateOnlyToday();
    const horizon = addDaysUtc(today, GENERATION_LEAD_DAYS);
    const periods = candidatePeriods(today);

    const leases = await db.lease.findMany({
      where: activeLeaseFilter(today),
      select: { id: true, monthlyRent: true, dueDay: true, startDate: true, endDate: true },
    });
    if (leases.length === 0) return { created: 0, skipped: 0 };

    // Months already billed — by this job or by hand. Manual and onboarding
    // rent bills carry no billingPeriod, so the unique constraint alone can't
    // see them; matching on due-date month prevents double-charging a month
    // the staff already entered.
    const existing = await db.bill.findMany({
      where: {
        type: BillType.RENT,
        leaseId: { in: leases.map((lease) => lease.id) },
        dueDate: { gte: periods[0], lt: addDaysUtc(rentDueDate(periods[2], 31), 1) },
      },
      select: { leaseId: true, dueDate: true },
    });
    const billedMonths = new Set(existing.map((bill) => monthKey(bill.leaseId, bill.dueDate)));

    const rows: Prisma.BillCreateManyInput[] = [];
    let skipped = 0;
    for (const lease of leases) {
      for (const period of periods) {
        const dueDate = rentDueDate(period, lease.dueDay);
        if (dueDate > horizon) continue; // outside the 7-day lead — next run's job
        if (dueDate < lease.startDate || dueDate > lease.endDate) continue; // outside the term
        if (billedMonths.has(monthKey(lease.id, dueDate))) {
          skipped += 1;
          continue;
        }
        rows.push({
          organizationId,
          leaseId: lease.id,
          type: BillType.RENT,
          amount: lease.monthlyRent,
          dueDate,
          billingPeriod: period,
        });
      }
    }

    if (rows.length === 0) return { created: 0, skipped };
    const result = await db.bill.createMany({ data: rows, skipDuplicates: true });
    return { created: result.count, skipped: skipped + (rows.length - result.count) };
  }
}
