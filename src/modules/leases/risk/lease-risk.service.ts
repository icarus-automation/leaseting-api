import { Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { CONFIRMED_PAYMENT_WHERE } from '../../../common/constants/confirmed-payment.const';
import { dateOnlyToday, daysBetweenUtc } from '../../../common/utils/date.util';
import { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { fetchTenantArrears } from '../../reports/tenant-arrears.query';
import {
  ConsumptionEvent,
  ConsumptionSignals,
  PaymentSignals,
  RentEvent,
  readConsumptionSignals,
  readPaymentSignals,
} from './payment-behaviour.util';
import {
  BandedPayment,
  BandedRetention,
  RENEWAL_WINDOW_DAYS,
  bandPayment,
  bandRetention,
} from './risk-band.util';

/**
 * How far back the payment record is read.
 *
 * Twelve rent charges is a year for a monthly lease — long enough for a trend
 * to mean something, short enough that a tenant who had a bad patch two years
 * ago is not still being judged on it.
 */
const RENT_HISTORY_LIMIT = 12;
/** Utility periods read for the abandonment signal. */
const CONSUMPTION_HISTORY_LIMIT = 6;

export interface TenantRiskProfile {
  tenantId: string;
  /** null when the tenant has never held a lease. */
  leaseId: string | null;
  payment: BandedPayment;
  /** null outside the renewal window — see RENEWAL_WINDOW_DAYS. */
  retention: BandedRetention | null;
  /**
   * The arithmetic behind the bands, surfaced so the profile can show its work.
   *
   * This is the difference between a badge a manager trusts and one they
   * ignore: "last four rents were 2, 7, 14 and 21 days late" is checkable
   * against the bills listed on the same page, and a band that disagrees with
   * them is visibly wrong rather than mysteriously wrong.
   */
  signals: {
    payment: PaymentSignals;
    consumption: ConsumptionSignals;
    outstandingBalance: string;
    maxDaysOverdue: number;
    monthlyRent: string;
    tenureMonths: number;
    priorLeaseCount: number;
  };
  /** When this was computed, so a stale badge can say so. */
  asOf: Date;
}

/**
 * What a tenant's payment record says about them, as arithmetic.
 *
 * Every band here is decided by {@link bandPayment} and {@link bandRetention}
 * from thresholds in code. Nothing on this path calls a model: a score that
 * changes how a manager treats a real person has to be reproducible and
 * explainable, and under the Data Privacy Act it has to stay advisory with a
 * human in the loop. Kit's contribution is the sentence that describes a band
 * already chosen, written where the badge is rendered — never the band itself.
 */
@Injectable()
export class LeaseRiskService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async getTenantRisk(tenantId: string): Promise<TenantRiskProfile> {
    const today = dateOnlyToday();

    const tenant = await this.tenantPrisma.client.tenant.findFirst({
      where: { id: tenantId },
      select: {
        id: true,
        leases: {
          orderBy: { startDate: 'desc' },
          select: {
            id: true,
            startDate: true,
            endDate: true,
            monthlyRent: true,
            terminatedAt: true,
          },
        },
      },
    });
    if (!tenant) throw new NotFoundException('Tenant not found');

    const current = currentLease(tenant.leases, today);
    const arrears = await fetchTenantArrears(this.tenantPrisma.client, {
      asOf: today,
      tenantIds: [tenantId],
    });
    const owed = arrears.get(tenantId);
    const outstandingBalance = owed?.balance ?? new Prisma.Decimal(0);

    const [rentEvents, consumptionEvents] = await Promise.all([
      this.readRentHistory(tenantId),
      this.readConsumptionHistory(tenantId),
    ]);

    const paymentSignals = readPaymentSignals(rentEvents, today);
    const consumptionSignals = readConsumptionSignals(consumptionEvents);

    const payment = bandPayment(
      {
        signals: paymentSignals,
        maxDaysOverdue: owed?.maxDaysOverdue ?? 0,
        outstandingBalance: outstandingBalance.toNumber(),
        monthlyRent: current ? current.monthlyRent.toNumber() : 0,
      },
      consumptionSignals,
    );

    // Prior leases are the renewal habit: a tenant on their third term behaves
    // differently from one on their first, and the count is the only clean
    // record of that this schema keeps.
    const priorLeaseCount = current
      ? tenant.leases.filter((lease) => lease.startDate < current.startDate).length
      : 0;

    const retention = current
      ? bandRetention({
          daysToLeaseEnd: daysBetweenUtc(today, current.endDate),
          paymentBand: payment.band,
          priorLeaseCount,
          tenureMonths: monthsBetween(current.startDate, today),
          abandonmentWatch: payment.abandonmentWatch,
        })
      : null;

    return {
      tenantId,
      leaseId: current?.id ?? null,
      payment,
      retention,
      signals: {
        payment: paymentSignals,
        consumption: consumptionSignals,
        outstandingBalance: outstandingBalance.toFixed(2),
        maxDaysOverdue: owed?.maxDaysOverdue ?? 0,
        monthlyRent: current ? current.monthlyRent.toFixed(2) : '0.00',
        tenureMonths: current ? monthsBetween(current.startDate, today) : 0,
        priorLeaseCount,
      },
      asOf: today,
    };
  }

  /**
   * Rent charges and when each was actually settled.
   *
   * Only RENT is read. Utilities arrive on the provider's schedule rather than
   * the tenant's, so a late electricity bill often measures the meter reader
   * rather than the payer — and mixing the two would make every tenant in a
   * building drift together whenever a provider was slow.
   */
  private async readRentHistory(tenantId: string): Promise<RentEvent[]> {
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: { lease: { tenantId }, type: BillType.RENT },
      orderBy: { dueDate: 'desc' },
      take: RENT_HISTORY_LIMIT,
      select: {
        dueDate: true,
        status: true,
        payments: { where: CONFIRMED_PAYMENT_WHERE, orderBy: { paidOn: 'desc' }, take: 1, select: { paidOn: true } },
      },
    });

    return bills.map((bill) => ({
      dueDate: bill.dueDate,
      // The last payment is the one that closed it. A part payment leaves the
      // bill open, and an open bill is late until it is not.
      settledOn: bill.status === BillStatus.PAID ? (bill.payments[0]?.paidOn ?? null) : null,
    }));
  }

  /**
   * Metered consumption per period, newest first, across both utilities.
   *
   * Readings are stored as strings inside a JSON column, so anything
   * unreadable is skipped rather than coerced: a NaN here would land in a mean
   * and turn the whole abandonment signal into noise.
   */
  private async readConsumptionHistory(tenantId: string): Promise<ConsumptionEvent[]> {
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: {
        lease: { tenantId },
        type: { in: [BillType.ELECTRICITY, BillType.WATER] },
        utilityDetail: { not: Prisma.DbNull },
      },
      orderBy: { dueDate: 'desc' },
      take: CONSUMPTION_HISTORY_LIMIT,
      select: { dueDate: true, utilityDetail: true },
    });

    return bills.flatMap((bill) => {
      const consumption = readConsumption(bill.utilityDetail);
      return consumption === null ? [] : [{ periodStart: bill.dueDate, consumption }];
    });
  }
}

/** The lease in force today, or the most recent one when none is. */
function currentLease<T extends { startDate: Date; endDate: Date; terminatedAt: Date | null }>(
  leases: T[],
  today: Date,
): T | null {
  const active = leases.find(
    (lease) => lease.terminatedAt === null && lease.startDate <= today && lease.endDate >= today,
  );
  return active ?? leases[0] ?? null;
}

function monthsBetween(from: Date, to: Date): number {
  const months =
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  return Math.max(0, to.getUTCDate() >= from.getUTCDate() ? months : months - 1);
}

/** Present minus previous reading, or null when the pair is unusable. */
function readConsumption(detail: Prisma.JsonValue): number | null {
  if (typeof detail !== 'object' || detail === null || Array.isArray(detail)) return null;

  const record = detail as Record<string, unknown>;
  const previous = Number(record.previousReading);
  const present = Number(record.presentReading);
  if (!Number.isFinite(previous) || !Number.isFinite(present)) return null;

  // A meter that rolled over or was replaced reads as negative. That is a
  // reading problem, not a consumption of zero, so it is dropped entirely.
  const consumed = present - previous;
  return consumed < 0 ? null : consumed;
}

export { RENEWAL_WINDOW_DAYS };
