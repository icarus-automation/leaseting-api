import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { BillStatus, BillType, ChargeItemSystemKey, Prisma } from '@prisma/client';

import { remainingBalance } from '../bills/bill-balance';
import { billSourceOf } from '../bills/bill-source';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../bills/confirmed-payment.const';
import { dateOnlyToday } from '../../common/utils/date.util';
import { PropertyScope } from '../../core/auth/property-scope';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantClient, withTenantContext } from '../../core/database/tenant-context';
import { addDaysUtc } from '../bills/billing-period.util';
import { ensureSystemChargeItem } from '../charge-items/charge-item.defaults';
import { LateFeePolicy, leaseLateFeePolicy } from './late-fee-policy';
import { lateFeeFor } from './late-fee.util';

export interface LateFeeRunResult {
  posted: number;
  skipped: number;
}

/** Bill types a late fee can follow. */
const LATE_FEE_SOURCE_TYPES = [BillType.RENT, BillType.ASSOCIATION_DUES];

const CANDIDATE_SELECT = {
  id: true,
  residentId: true,
  leaseId: true,
  ownershipId: true,
  amount: true,
  dueDate: true,
  payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
} satisfies Prisma.BillSelect;

type Candidate = Prisma.BillGetPayload<{ select: typeof CANDIDATE_SELECT }>;

interface PlannedFees {
  rows: Omit<Prisma.BillCreateManyInput, 'type' | 'chargeName'>[];
  skipped: number;
}

/**
 * Posts late fees on overdue bills, once per bill. A lease bill follows the policy locked
 * on its lease, and only while that lease has automatic late fees on. An ownership bill
 * (condo association dues) follows Settings › Late fees while it is on.
 */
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
    const today = dateOnlyToday();
    const lease = await this.planLeaseFees(db, organizationId, scope, today);
    const ownership = await this.planOwnershipFees(db, organizationId, scope, today);
    const rows = [...lease.rows, ...ownership.rows];
    const skipped = lease.skipped + ownership.skipped;
    if (rows.length === 0) return { posted: 0, skipped };

    const item = await ensureSystemChargeItem(db, organizationId, ChargeItemSystemKey.LATE_FEE);
    const result = await db.bill.createMany({
      data: rows.map((row) => ({ ...row, type: item.billType, chargeName: item.name })),
      skipDuplicates: true,
    });
    return { posted: result.count, skipped: skipped + (rows.length - result.count) };
  }

  /** Lease bills: each lease's own locked policy, only on leases with automatic late fees on. */
  private async planLeaseFees(
    db: TenantClient,
    organizationId: string,
    scope: PropertyScope,
    today: Date,
  ): Promise<PlannedFees> {
    const candidates = await db.bill.findMany({
      where: scope.billWhere({
        ...overdueWithoutFee(addDaysUtc(today, -1)),
        lease: { autoLateFeesEnabled: true },
      }),
      select: {
        ...CANDIDATE_SELECT,
        lease: {
          select: {
            lateFeeSource: true,
            lateFeeGraceDays: true,
            lateFeeBasis: true,
            lateFeeFixedAmount: true,
            lateFeePercentRate: true,
          },
        },
      },
    });
    return planFees(organizationId, today, candidates, (bill) => (bill.lease ? leaseLateFeePolicy(bill.lease) : null));
  }

  /** Ownership bills (condo dues): the organization's policy, while it is on. */
  private async planOwnershipFees(
    db: TenantClient,
    organizationId: string,
    scope: PropertyScope,
    today: Date,
  ): Promise<PlannedFees> {
    const rule = await db.lateFeeRule.findUnique({
      where: { organizationId },
      select: { isEnabled: true, graceDays: true, basis: true, fixedAmount: true, percentRate: true },
    });
    if (!rule?.isEnabled) return { rows: [], skipped: 0 };

    const candidates = await db.bill.findMany({
      where: scope.billWhere({
        ...overdueWithoutFee(graceCutoff(today, rule.graceDays)),
        ownershipId: { not: null },
      }),
      select: CANDIDATE_SELECT,
    });
    return planFees(organizationId, today, candidates, () => rule);
  }
}

function overdueWithoutFee(dueOnOrBefore: Date): Prisma.BillWhereInput {
  return {
    type: { in: LATE_FEE_SOURCE_TYPES },
    status: BillStatus.UNPAID,
    isDeposit: false,
    dueDate: { lte: dueOnOrBefore },
    lateFeeBill: { is: null },
  };
}

/** The last due date that is past its grace period today. A bill is never late on its due date. */
export function graceCutoff(today: Date, graceDays: number): Date {
  return addDaysUtc(today, -Math.max(graceDays, 1));
}

function planFees<T extends Candidate>(
  organizationId: string,
  today: Date,
  candidates: T[],
  policyOf: (bill: T) => LateFeePolicy | null,
): PlannedFees {
  const planned: PlannedFees = { rows: [], skipped: 0 };
  for (const bill of candidates) {
    const policy = policyOf(bill);
    if (!policy || bill.dueDate > graceCutoff(today, policy.graceDays)) continue;
    const fee = lateFeeFor(policy, remainingBalance(bill));
    if (fee == null) {
      planned.skipped += 1;
      continue;
    }
    planned.rows.push({
      organizationId,
      ...billSourceOf(bill),
      amount: fee,
      dueDate: today,
      billingPeriod: null,
      sourceRentBillId: bill.id,
    });
  }
  return planned;
}
