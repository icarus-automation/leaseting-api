import { BadRequestException, Injectable } from '@nestjs/common';
import { BillStatus, Prisma } from '@prisma/client';

import { NOT_CANCELLED } from '../bills/bill-cancellation';
import { billSourceUnit, billSourceUnitSelect, billSourceUnitWhere } from '../bills/bill-source';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT, CONFIRMED_PAYMENT_WHERE } from '../bills/confirmed-payment.const';

import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { PropertyScope } from '../../core/auth/property-scope';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CollectionsQueryDTO } from './dto/collections-query.dto';
import { RevenueBasis, RevenueByResidentQueryDTO } from './dto/revenue-by-resident-query.dto';
import {
  billMemo,
  billTypeLabel,
  fullName,
  paymentMemo,
  paymentMethodWithDestination,
  toDateOnly,
  unitLabel,
} from './report-format.util';
import { RevenueByResidentReport, ResidentRow, groupByResident, totalsOf } from './revenue-by-resident.util';

export interface CollectionsMonth {
  month: string;
  total: string;
  count: number;
}

export interface AgingBucket {
  bucket: string;
  count: number;
  amount: string;
}

export interface PropertyOccupancy {
  propertyId: string;
  propertyName: string;
  totalUnits: number;
  occupiedUnits: number;
  rate: number;
}

const AGING_BUCKETS = [
  { label: '1-30', min: 1, max: 30 },
  { label: '31-60', min: 31, max: 60 },
  { label: '61-90', min: 61, max: 90 },
  { label: '90+', min: 91, max: Number.POSITIVE_INFINITY },
] as const;

@Injectable()
export class ReportsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getCollections(query: CollectionsQueryDTO): Promise<CollectionsMonth[]> {
    const today = dateOnlyToday();
    const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - (query.months - 1), 1));
    const scope = await this.propertyScope.resolve();

    const payments = await this.tenantPrisma.client.payment.findMany({
      // A paid deposit is held for the tenant, not collected revenue.
      where: scope.paymentWhere({ paidOn: { gte: from }, ...CONFIRMED_PAYMENT_WHERE, bill: { isDeposit: false } }),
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

  async getAging(): Promise<AgingBucket[]> {
    const today = dateOnlyToday();
    const scope = await this.propertyScope.resolve();
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: scope.billWhere({ status: BillStatus.UNPAID, dueDate: { lt: today } }),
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

  async getOccupancy(): Promise<PropertyOccupancy[]> {
    const today = dateOnlyToday();
    const scope = await this.propertyScope.resolve();
    const properties = await this.tenantPrisma.client.property.findMany({
      where: scope.propertyWhere({ isArchived: false }),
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

  async getRevenueByResident(query: RevenueByResidentQueryDTO): Promise<RevenueByResidentReport> {
    const { from, to } = resolveWindow(query);
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const rows =
      query.basis === RevenueBasis.COLLECTED
        ? await this.collectedRows(from, to, scope, query.propertyId)
        : await this.billedRows(from, to, scope, query.propertyId);

    const groups = groupByResident(rows, query.basis);
    return {
      basis: query.basis,
      from: toDateOnly(from),
      to: toDateOnly(to),
      groups,
      ...totalsOf(groups, query.basis),
    };
  }

  private async billedRows(from: Date, to: Date, scope: PropertyScope, propertyId?: string): Promise<ResidentRow[]> {
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: scope.billWhere({
        dueDate: { gte: from, lte: to },
        // Deposits are a liability the lease holds, never revenue. They stay on Bills and AR.
        isDeposit: false,
        ...NOT_CANCELLED,
        ...(propertyId ? billSourceUnitWhere({ propertyId }) : {}),
      }),
      select: {
        id: true,
        type: true,
        amount: true,
        dueDate: true,
        notes: true,
        billingPeriod: true,
        payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
        resident: { select: { id: true, firstName: true, lastName: true } },
        ...billSourceUnitSelect({ unitNo: true, property: { select: { name: true } } }),
      },
    });

    return bills.map((bill) => {
      const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
      const unit = billSourceUnit(bill);
      return {
        residentId: bill.resident.id,
        residentName: fullName(bill.resident),
        row: {
          id: bill.id,
          date: toDateOnly(bill.dueDate),
          kind: billTypeLabel(bill.type),
          memo: billMemo(bill.type, bill.billingPeriod, bill.notes),
          unitLabel: unitLabel(unit.unitNo, unit.property.name),
          amount: bill.amount.toFixed(2),
          paid: paid.toFixed(2),
          balance: bill.amount.minus(paid).toFixed(2),
          referenceNo: null,
        },
      };
    });
  }

  private async collectedRows(from: Date, to: Date, scope: PropertyScope, propertyId?: string): Promise<ResidentRow[]> {
    const payments = await this.tenantPrisma.client.payment.findMany({
      where: scope.paymentWhere({
        paidOn: { gte: from, lte: to },
        ...CONFIRMED_PAYMENT_WHERE,
        // Held deposits are left out; a deposit applied to a bill counts here, as that bill's payment.
        bill: { isDeposit: false, ...(propertyId ? billSourceUnitWhere({ propertyId }) : {}) },
      }),
      select: {
        id: true,
        amount: true,
        paidOn: true,
        method: true,
        destination: { select: { displayName: true } },
        referenceNo: true,
        notes: true,
        bill: {
          select: {
            type: true,
            billingPeriod: true,
            resident: { select: { id: true, firstName: true, lastName: true } },
            ...billSourceUnitSelect({ unitNo: true, property: { select: { name: true } } }),
          },
        },
      },
    });

    return payments.map((payment) => {
      const unit = billSourceUnit(payment.bill);
      return {
        residentId: payment.bill.resident.id,
        residentName: fullName(payment.bill.resident),
        row: {
          id: payment.id,
          date: toDateOnly(payment.paidOn),
          kind: paymentMethodWithDestination(payment.method, payment.destination?.displayName),
          memo: paymentMemo(payment.notes, payment.bill.type, payment.bill.billingPeriod),
          unitLabel: unitLabel(unit.unitNo, unit.property.name),
          amount: payment.amount.toFixed(2),
          paid: null,
          balance: null,
          referenceNo: payment.referenceNo,
        },
      };
    });
  }
}

function resolveWindow(query: RevenueByResidentQueryDTO): { from: Date; to: Date } {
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
