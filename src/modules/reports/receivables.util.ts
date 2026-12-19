import { BillType, Prisma } from '@prisma/client';

import { daysBetweenUtc } from '../../common/utils/date.util';
import { billMemo, billTypeLabel, toDateOnly, unitLabel } from './report-format.util';

export type AgingBucketKey = 'current' | '1-30' | '31-60' | '61-90' | '90+';

export interface AgingBucketDef {
  key: AgingBucketKey;
  label: string;
  minDays: number;
  maxDays: number;
}

export const AGING_BUCKETS: readonly AgingBucketDef[] = [
  { key: 'current', label: 'Not yet due', minDays: Number.NEGATIVE_INFINITY, maxDays: 0 },
  { key: '1-30', label: '1-30 days', minDays: 1, maxDays: 30 },
  { key: '31-60', label: '31-60 days', minDays: 31, maxDays: 60 },
  { key: '61-90', label: '61-90 days', minDays: 61, maxDays: 90 },
  { key: '90+', label: '90+ days', minDays: 91, maxDays: Number.POSITIVE_INFINITY },
] as const;

export const OVERDUE_BUCKETS = AGING_BUCKETS.filter((bucket) => bucket.key !== 'current');

export type AgingBucketTotals = Record<AgingBucketKey, string>;

export interface OutstandingBill {
  billId: string;
  residentId: string;
  residentName: string;
  contactNo: string;
  /** The bill's lease source; null for a bill from another source kind. */
  leaseId: string | null;
  ownershipId: string | null;
  unitId: string;
  unitNo: string;
  propertyName: string;
  /** Set by [fetchOutstandingBills]; optional so report fixtures need not carry it. */
  propertyId?: string;
  type: BillType;
  /** The bill's snapshotted charge name. Set by [fetchOutstandingBills]. */
  chargeName?: string | null;
  /** A refundable deposit, owed until paid and then held. Set by [fetchOutstandingBills]. */
  isDeposit?: boolean;
  dueDate: Date;
  amount: Prisma.Decimal;
  paid: Prisma.Decimal;
  billingPeriod: Date | null;
  notes: string | null;
}

export interface AgingBillRow {
  billId: string;
  leaseId: string | null;
  ownershipId: string | null;
  unitId: string;
  dueDate: string;
  daysOverdue: number;
  bucket: AgingBucketKey;
  typeLabel: string;
  memo: string;
  unitLabel: string;
  amount: string;
  paid: string;
  balance: string;
}

interface AgingGroupBase {
  residentId: string;
  residentName: string;
  contactNo: string;
  buckets: AgingBucketTotals;
  total: string;
  overdue: string;
  oldestDaysOverdue: number;
  billCount: number;
}

export type AgingSummaryGroup = AgingGroupBase;

export interface AgingDetailGroup extends AgingGroupBase {
  rows: AgingBillRow[];
}

interface AgingReportBase {
  asOf: string;
  buckets: AgingBucketTotals;
  total: string;
  overdue: string;
  billCount: number;
  residentCount: number;
}

export interface ArAgingSummary extends AgingReportBase {
  groups: AgingSummaryGroup[];
}

export interface ArAgingDetail extends AgingReportBase {
  groups: AgingDetailGroup[];
}

export function bucketFor(daysOverdue: number): AgingBucketKey {
  const match = AGING_BUCKETS.find((bucket) => daysOverdue >= bucket.minDays && daysOverdue <= bucket.maxDays);
  return match?.key ?? 'current';
}

export function bucketLabel(key: AgingBucketKey): string {
  return AGING_BUCKETS.find((bucket) => bucket.key === key)?.label ?? key;
}

export function buildAgingDetail(bills: OutstandingBill[], asOf: Date): ArAgingDetail {
  const groups = new Map<string, { bill: OutstandingBill; rows: AgingBillRow[] }>();

  for (const bill of bills) {
    const daysOverdue = daysBetweenUtc(bill.dueDate, asOf);
    const group = groups.get(bill.residentId) ?? { bill, rows: [] };
    group.rows.push({
      billId: bill.billId,
      leaseId: bill.leaseId,
      ownershipId: bill.ownershipId,
      unitId: bill.unitId,
      dueDate: toDateOnly(bill.dueDate),
      daysOverdue,
      bucket: bucketFor(daysOverdue),
      typeLabel: billTypeLabel(bill.type),
      memo: billMemo(bill.type, bill.billingPeriod, bill.notes),
      unitLabel: unitLabel(bill.unitNo, bill.propertyName),
      amount: bill.amount.toFixed(2),
      paid: bill.paid.toFixed(2),
      balance: bill.amount.minus(bill.paid).toFixed(2),
    });
    groups.set(bill.residentId, group);
  }

  const shaped = [...groups.entries()]
    .map(([residentId, group]) => {
      const rows = [...group.rows].sort(compareRows);
      const buckets = sumBuckets(rows);
      return {
        residentId,
        residentName: group.bill.residentName,
        contactNo: group.bill.contactNo,
        rows,
        buckets: fixBuckets(buckets),
        total: totalOf(buckets).toFixed(2),
        overdue: overdueOf(buckets).toFixed(2),
        oldestDaysOverdue: Math.max(0, ...rows.map((row) => row.daysOverdue)),
        billCount: rows.length,
      };
    })
    .sort(compareGroups);

  return { asOf: toDateOnly(asOf), groups: shaped, ...rollUp(shaped) };
}

export function buildAgingSummary(bills: OutstandingBill[], asOf: Date): ArAgingSummary {
  const detail = buildAgingDetail(bills, asOf);
  return {
    ...detail,
    groups: detail.groups.map((group) => ({
      residentId: group.residentId,
      residentName: group.residentName,
      contactNo: group.contactNo,
      buckets: group.buckets,
      total: group.total,
      overdue: group.overdue,
      oldestDaysOverdue: group.oldestDaysOverdue,
      billCount: group.billCount,
    })),
  };
}

function compareGroups(a: AgingGroupBase, b: AgingGroupBase): number {
  const byOverdue = Number(b.overdue) - Number(a.overdue);
  if (byOverdue !== 0) return byOverdue;
  const byAge = b.oldestDaysOverdue - a.oldestDaysOverdue;
  if (byAge !== 0) return byAge;
  return a.residentName.localeCompare(b.residentName);
}

function compareRows(a: AgingBillRow, b: AgingBillRow): number {
  if (a.daysOverdue !== b.daysOverdue) return b.daysOverdue - a.daysOverdue;
  return a.billId.localeCompare(b.billId);
}

function zeroBuckets(): Record<AgingBucketKey, Prisma.Decimal> {
  return {
    current: new Prisma.Decimal(0),
    '1-30': new Prisma.Decimal(0),
    '31-60': new Prisma.Decimal(0),
    '61-90': new Prisma.Decimal(0),
    '90+': new Prisma.Decimal(0),
  };
}

function sumBuckets(rows: AgingBillRow[]): Record<AgingBucketKey, Prisma.Decimal> {
  const buckets = zeroBuckets();
  for (const row of rows) {
    buckets[row.bucket] = buckets[row.bucket].plus(new Prisma.Decimal(row.balance));
  }
  return buckets;
}

function totalOf(buckets: Record<AgingBucketKey, Prisma.Decimal>): Prisma.Decimal {
  return AGING_BUCKETS.reduce((sum, bucket) => sum.plus(buckets[bucket.key]), new Prisma.Decimal(0));
}

function overdueOf(buckets: Record<AgingBucketKey, Prisma.Decimal>): Prisma.Decimal {
  return OVERDUE_BUCKETS.reduce((sum, bucket) => sum.plus(buckets[bucket.key]), new Prisma.Decimal(0));
}

function fixBuckets(buckets: Record<AgingBucketKey, Prisma.Decimal>): AgingBucketTotals {
  return {
    current: buckets.current.toFixed(2),
    '1-30': buckets['1-30'].toFixed(2),
    '31-60': buckets['31-60'].toFixed(2),
    '61-90': buckets['61-90'].toFixed(2),
    '90+': buckets['90+'].toFixed(2),
  };
}

function rollUp(groups: AgingGroupBase[]): Omit<AgingReportBase, 'asOf'> {
  const buckets = zeroBuckets();
  for (const group of groups) {
    for (const bucket of AGING_BUCKETS) {
      buckets[bucket.key] = buckets[bucket.key].plus(new Prisma.Decimal(group.buckets[bucket.key]));
    }
  }

  return {
    buckets: fixBuckets(buckets),
    total: totalOf(buckets).toFixed(2),
    overdue: overdueOf(buckets).toFixed(2),
    billCount: groups.reduce((count, group) => count + group.billCount, 0),
    residentCount: groups.length,
  };
}
