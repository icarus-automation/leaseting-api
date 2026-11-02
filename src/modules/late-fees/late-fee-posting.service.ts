import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { billSourceOf } from '../bills/bill-source';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../bills/confirmed-payment.const';
import { dateOnlyToday } from '../../common/utils/date.util';
import { PropertyScope } from '../../core/auth/property-scope';
import { PrismaService } from '../../core/database/prisma.service';
import { withTenantContext } from '../../core/database/tenant-context';
import { addDaysUtc } from '../bills/billing-period.util';
import { lateFeeFor, remainingBalance } from './late-fee.util';

export interface LateFeeRunResult {
  posted: number;
  skipped: number;
}

@Injectable()
export class LateFeePostingService implements OnApplicationBootstrap {
  private readonly logger = new Logger(LateFeePostingService.name);
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
    void this.runForAllOrganizations('boot');
  }

  @Cron('0 45 2 * * *', { timeZone: 'Asia/Manila' })
  async handleDailyRun(): Promise<void> {
    await this.runForAllOrganizations('cron');
  }

  async runForAllOrganizations(trigger: 'boot' | 'cron'): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const organizations = await this.prisma.organization.findMany({ select: { id: true } });
      let posted = 0;
      let skipped = 0;
      for (const organization of organizations) {
        try {
          const result = await this.runForOrganization(organization.id);
          posted += result.posted;
          skipped += result.skipped;
        } catch (error) {
          this.logger.error(
            `Late-fee run failed for organization ${organization.id}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }
      this.logger.log(
        `Late-fee run (${trigger}): ${posted} posted, ${skipped} skipped across ${organizations.length} organization(s)`,
      );
    } catch (error) {
      this.logger.error(
        'Late-fee run could not enumerate organizations',
        error instanceof Error ? error.stack : String(error),
      );
    } finally {
      this.running = false;
    }
  }

  /** `scope` narrows a run someone starts by hand to their own properties. */
  async runForOrganization(organizationId: string, scope: PropertyScope = PropertyScope.ALL): Promise<LateFeeRunResult> {
    const db = withTenantContext(this.prisma, organizationId);
    const rule = await db.lateFeeRule.findUnique({
      where: { organizationId },
      select: {
        isEnabled: true,
        graceDays: true,
        basis: true,
        fixedAmount: true,
        percentRate: true,
        chargeItem: { select: { name: true, billType: true } },
      },
    });
    if (!rule?.isEnabled || !rule.chargeItem) return { posted: 0, skipped: 0 };

    const today = dateOnlyToday();
    const cutoff = addDaysUtc(today, -Math.max(rule.graceDays, 1));
    const candidates = await db.bill.findMany({
      where: scope.billWhere({
        type: { in: [BillType.RENT, BillType.ASSOCIATION_DUES] },
        status: BillStatus.UNPAID,
        dueDate: { lte: cutoff },
        lateFeeBill: { is: null },
      }),
      select: {
        id: true,
        residentId: true,
        leaseId: true,
        ownershipId: true,
        amount: true,
        payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
      },
    });

    const rows: Prisma.BillCreateManyInput[] = [];
    let skipped = 0;
    for (const bill of candidates) {
      const fee = lateFeeFor(rule, remainingBalance(bill));
      if (fee == null) {
        skipped += 1;
        continue;
      }
      rows.push({
        organizationId,
        ...billSourceOf(bill),
        type: rule.chargeItem.billType,
        chargeName: rule.chargeItem.name,
        amount: fee,
        dueDate: today,
        billingPeriod: null,
        sourceRentBillId: bill.id,
      });
    }

    if (rows.length === 0) return { posted: 0, skipped };
    const result = await db.bill.createMany({ data: rows, skipDuplicates: true });
    return { posted: result.count, skipped: skipped + (rows.length - result.count) };
  }
}
