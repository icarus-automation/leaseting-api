import { BadRequestException, Injectable } from '@nestjs/common';
import { BillStatus, Prisma } from '@prisma/client';

import { CONFIRMED_PAYMENT_AMOUNT_SELECT, CONFIRMED_PAYMENT_WHERE } from '../../common/constants/confirmed-payment.const';

import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../../common/utils/lease-filters.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CollectionsQueryDTO } from './dto/collections-query.dto';
import { RevenueBasis, RevenueByTenantQueryDTO } from './dto/revenue-by-tenant-query.dto';
import {
  billMemo,
  billTypeLabel,
  fullName,
  paymentMemo,
  paymentMethodLabel,
  toDateOnly,
  unitLabel,
} from './report-format.util';
import { RevenueByTenantReport, TenantRow, groupByTenant, totalsOf } from './revenue-by-tenant.util';

export interface CollectionsMonth {
  /** yyyy-MM. */
  month: string;
  total: string;
  count: number;
}

export interface AgingBucket {
  /** e.g. "1-30" or "90+" (days overdue). */
  bucket: string;
  count: number;
  /** Outstanding balance, not face value. */
  amount: string;
}

export interface PropertyOccupancy {
  propertyId: string;
  propertyName: string;
  totalUnits: number;
  occupiedUnits: number;
  /** 0–100, one decimal. */
  rate: number;
}

const AGING_BUCKETS = [
  { label: '1-30', min: 1, max: 30 },
  { label: '31-60', min: 31, max: 60 },
  { label: '61-90', min: 61, max: 90 },
  { label: '90+', min: 91, max: Number.POSITIVE_INFINITY },
] as const;

/**
 * Portfolio reports, aggregated in JS: volumes are small (one org's rows) and
 * raw SQL would bypass the RLS tenant extension.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  /** Payments received per month, zero-filled so charts have no gaps. */
  async getCollections(query: CollectionsQueryDTO): Promise<CollectionsMonth[]> {
    const today = dateOnlyToday();
    const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - (query.months - 1), 1));

    const payments = await this.tenantPrisma.client.payment.findMany({
      where: { paidOn: { gte: from }, ...CONFIRMED_PAYMENT_WHERE },
      select: { amount: true, paidOn: true },
    });

    const totals = new Map<string, { total: Prisma.Decimal; count: number }>();
    for (const payment of payments) {
      const key = monthLabel(payment.paidOn);
      const entry = totals.get(key) ?? { total: new Prisma.Decimal(0), count: 0 };
      entry.total = entry.total.plus(payment.amount);
      entry.count += 1;
      totals.set(key, entry);
    }

    const months: CollectionsMonth[] = [];
    for (let i = 0; i < query.months; i += 1) {
      const month = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + i, 1));
      const key = monthLabel(month);
      const entry = totals.get(key);
      months.push({ month: key, total: (entry?.total ?? new Prisma.Decimal(0)).toFixed(2), count: entry?.count ?? 0 });
    }
    return months;
  }

  /** Outstanding unpaid amounts bucketed by how long they're overdue. */
  async getAging(): Promise<AgingBucket[]> {
    const today = dateOnlyToday();
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: { status: BillStatus.UNPAID, dueDate: { lt: today } },
      select: { amount: true, dueDate: true, payments: CONFIRMED_PAYMENT_AMOUNT_SELECT },
    });

    const buckets = AGING_BUCKETS.map((bucket) => ({
      bucket: bucket.label,
      count: 0,
      amount: new Prisma.Decimal(0),
    }));

    for (const bill of bills) {
      const daysOverdue = Math.round((today.getTime() - bill.dueDate.getTime()) / (24 * 60 * 60 * 1000));
      const index = AGING_BUCKETS.findIndex((bucket) => daysOverdue >= bucket.min && daysOverdue <= bucket.max);
      if (index === -1) continue;
      const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
      const outstanding = bill.amount.minus(paid);
      if (outstanding.lessThanOrEqualTo(0)) continue;
      buckets[index].count += 1;
      buckets[index].amount = buckets[index].amount.plus(outstanding);
    }

    return buckets.map((bucket) => ({ ...bucket, amount: bucket.amount.toFixed(2) }));
  }

  /** Units under an active lease vs total, per property. */
  async getOccupancy(): Promise<PropertyOccupancy[]> {
    const today = dateOnlyToday();
    const properties = await this.tenantPrisma.client.property.findMany({
      where: { isArchived: false },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        units: {
          where: { isArchived: false },
          select: { leases: { where: activeLeaseFilter(today), take: 1, select: { id: true } } },
        },
      },
    });

    return properties.map((property) => {
      const totalUnits = property.units.length;
      const occupiedUnits = property.units.filter((unit) => unit.leases.length > 0).length;
      return {
        propertyId: property.id,
        propertyName: property.name,
        totalUnits,
        occupiedUnits,
        rate: totalUnits === 0 ? 0 : Math.round((occupiedUnits / totalUnits) * 1000) / 10,
      };
    });
  }

  /**
   * Every revenue transaction in a window, grouped under the tenant it came
   * from. `basis` picks which ledger is being read: BILLED reports the bills
   * raised, COLLECTED reports the payments received against them.
   */
  async getRevenueByTenant(query: RevenueByTenantQueryDTO): Promise<RevenueByTenantReport> {
    const { from, to } = resolveWindow(query);
    const rows =
      query.basis === RevenueBasis.COLLECTED
        ? await this.collectedRows(from, to, query.propertyId)
        : await this.billedRows(from, to, query.propertyId);

    const groups = groupByTenant(rows, query.basis);
    return {
      basis: query.basis,
      from: toDateOnly(from),
      to: toDateOnly(to),
      groups,
      ...totalsOf(groups, query.basis),
    };
  }

  /** Bills raised in the window, dated by due date. */
  private async billedRows(from: Date, to: Date, propertyId?: string): Promise<TenantRow[]> {
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: {
        dueDate: { gte: from, lte: to },
        ...(propertyId ? { lease: { unit: { propertyId } } } : {}),
      },
      select: {
        id: true,
        type: true,
        amount: true,
        dueDate: true,
        notes: true,
        billingPeriod: true,
        payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
        lease: {
          select: {
            tenant: { select: { id: true, firstName: true, lastName: true } },
            unit: { select: { unitNo: true, property: { select: { name: true } } } },
          },
        },
      },
    });

    return bills.map((bill) => {
      const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
      return {
        tenantId: bill.lease.tenant.id,
        tenantName: fullName(bill.lease.tenant),
        row: {
          id: bill.id,
          date: toDateOnly(bill.dueDate),
          kind: billTypeLabel(bill.type),
          memo: billMemo(bill.type, bill.billingPeriod, bill.notes),
          unitLabel: unitLabel(bill.lease.unit.unitNo, bill.lease.unit.property.name),
          amount: bill.amount.toFixed(2),
          paid: paid.toFixed(2),
          balance: bill.amount.minus(paid).toFixed(2),
          referenceNo: null,
        },
      };
    });
  }

  /** Payments received in the window, dated by when the money landed. */
  private async collectedRows(from: Date, to: Date, propertyId?: string): Promise<TenantRow[]> {
    const payments = await this.tenantPrisma.client.payment.findMany({
      where: {
        paidOn: { gte: from, lte: to },
        ...CONFIRMED_PAYMENT_WHERE,
        ...(propertyId ? { bill: { lease: { unit: { propertyId } } } } : {}),
      },
      select: {
        id: true,
        amount: true,
        paidOn: true,
        method: true,
        referenceNo: true,
        notes: true,
        bill: {
          select: {
            type: true,
            billingPeriod: true,
            lease: {
              select: {
                tenant: { select: { id: true, firstName: true, lastName: true } },
                unit: { select: { unitNo: true, property: { select: { name: true } } } },
              },
            },
          },
        },
      },
    });

    return payments.map((payment) => ({
      tenantId: payment.bill.lease.tenant.id,
      tenantName: fullName(payment.bill.lease.tenant),
      row: {
        id: payment.id,
        date: toDateOnly(payment.paidOn),
        kind: paymentMethodLabel(payment.method),
        memo: paymentMemo(payment.notes, payment.bill.type, payment.bill.billingPeriod),
        unitLabel: unitLabel(payment.bill.lease.unit.unitNo, payment.bill.lease.unit.property.name),
        amount: payment.amount.toFixed(2),
        paid: null,
        balance: null,
        referenceNo: payment.referenceNo,
      },
    }));
  }
}

/** Defaults to the current month to date — the window a manager opens this for. */
function resolveWindow(query: RevenueByTenantQueryDTO): { from: Date; to: Date } {
  const today = dateOnlyToday();
  const from = query.from
    ? new Date(query.from)
    : new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
  const to = query.to ? new Date(query.to) : today;

  if (from > to) {
    throw new BadRequestException('The start of the range must fall on or before its end');
  }
  return { from, to };
}

function monthLabel(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}
