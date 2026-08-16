import { BillType, Prisma } from '@prisma/client';

import { daysBetweenUtc } from '../../common/utils/date.util';
import { billMemo, billTypeLabel, toDateOnly, unitLabel } from './report-format.util';

/**
 * Accounts-receivable aging.
 *
 * Aging is a *point-in-time* question — "what was owed on this date?" — not a
 * period one, which is what separates it from every other report in this
 * module. Everything below therefore takes an `asOf` date and answers as of
 * that instant: a payment recorded after `asOf` has not happened yet, and a
 * bill raised after `asOf` does not exist. Run it for month-end and the
 * figures tie to the books; run it for today and it reduces to "what is open
 * right now".
 */

export type AgingBucketKey = 'current' | '1-30' | '31-60' | '61-90' | '90+';

export interface AgingBucketDef {
  key: AgingBucketKey;
  label: string;
  /** Inclusive days-overdue span. `current` catches everything not yet due. */
  minDays: number;
  maxDays: number;
}

/**
 * Ordered oldest-money-last, the way an aging report is always read. `current`
 * leads because it is the one column that is not a problem — keeping it in the
 * same table is what lets one report answer both "how much are we owed" and
 * "how much of it is late".
 */
export const AGING_BUCKETS: readonly AgingBucketDef[] = [
  { key: 'current', label: 'Not yet due', minDays: Number.NEGATIVE_INFINITY, maxDays: 0 },
  { key: '1-30', label: '1–30 days', minDays: 1, maxDays: 30 },
  { key: '31-60', label: '31–60 days', minDays: 31, maxDays: 60 },
  { key: '61-90', label: '61–90 days', minDays: 61, maxDays: 90 },
  { key: '90+', label: '90+ days', minDays: 91, maxDays: Number.POSITIVE_INFINITY },
] as const;

/** Every bucket except `current` — the portion that is actually late. */
export const OVERDUE_BUCKETS = AGING_BUCKETS.filter((bucket) => bucket.key !== 'current');

export type AgingBucketTotals = Record<AgingBucketKey, string>;

/** One open bill, already netted against payments made on or before `asOf`. */
export interface OutstandingBill {
  billId: string;
  tenantId: string;
  tenantName: string;
  contactNo: string;
  leaseId: string;
  unitId: string;
  unitNo: string;
  propertyName: string;
  type: BillType;
  dueDate: Date;
  amount: Prisma.Decimal;
  /** Settled on or before `asOf`, never after. */
  paid: Prisma.Decimal;
  billingPeriod: Date | null;
  notes: string | null;
}

export interface AgingBillRow {
  billId: string;
  leaseId: string;
  unitId: string;
  /** yyyy-MM-dd. */
  dueDate: string;
  /** Negative while the bill is still within terms. */
  daysOverdue: number;
  bucket: AgingBucketKey;
  typeLabel: string;
  memo: string;
  unitLabel: string;
  /** Face value of the bill. */
  amount: string;
  paid: string;
  /** What is still owed as of the report date — the figure that ages. */
  balance: string;
}

interface AgingGroupBase {
  tenantId: string;
  tenantName: string;
  contactNo: string;
  buckets: AgingBucketTotals;
  total: string;
  /** `total` less the `current` bucket. */
  overdue: string;
  /** 0 when nothing has passed its due date yet. */
  oldestDaysOverdue: number;
  billCount: number;
}

export type AgingSummaryGroup = AgingGroupBase;

export interface AgingDetailGroup extends AgingGroupBase {
  rows: AgingBillRow[];
}

interface AgingReportBase {
  /** yyyy-MM-dd the figures are stated as of. */
  asOf: string;
  buckets: AgingBucketTotals;
  total: string;
  overdue: string;
  billCount: number;
  tenantCount: number;
}

export interface ArAgingSummary extends AgingReportBase {
  groups: AgingSummaryGroup[];
}

export interface ArAgingDetail extends AgingReportBase {
  groups: AgingDetailGroup[];
}

/** Which column a bill falls in. Anything not yet due is `current`. */
export function bucketFor(daysOverdue: number): AgingBucketKey {
  const match = AGING_BUCKETS.find((bucket) => daysOverdue >= bucket.minDays && daysOverdue <= bucket.maxDays);
  // The bucket list spans -Infinity..+Infinity, so a miss is impossible; the
  // fallback exists to keep the return type honest rather than to be reached.
  return match?.key ?? 'current';
}

export function bucketLabel(key: AgingBucketKey): string {
  return AGING_BUCKETS.find((bucket) => bucket.key === key)?.label ?? key;
}

/**
 * The full aging report, one row per open bill under the tenant who owes it.
 *
 * Groups lead with the largest overdue exposure rather than the alphabet: this
 * report is a worklist, and the first name on it should be the first call of
 * the day. Ties fall back to age then name so two identical runs match exactly.
 */
export function buildAgingDetail(bills: OutstandingBill[], asOf: Date): ArAgingDetail {
  const groups = new Map<string, { bill: OutstandingBill; rows: AgingBillRow[] }>();

  for (const bill of bills) {
    const daysOverdue = daysBetweenUtc(bill.dueDate, asOf);
    const group = groups.get(bill.tenantId) ?? { bill, rows: [] };
    group.rows.push({
      billId: bill.billId,
      leaseId: bill.leaseId,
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
    groups.set(bill.tenantId, group);
  }

  const shaped = [...groups.entries()]
    .map(([tenantId, group]) => {
      const rows = [...group.rows].sort(compareRows);
      const buckets = sumBuckets(rows);
      return {
        tenantId,
        tenantName: group.bill.tenantName,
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

/**
 * The same report with the individual bills dropped.
 *
 * Derived from the detail rather than computed separately on purpose — a
 * summary whose grand total disagrees with the detail it summarises is worse
 * than no summary at all, and deriving it makes that class of bug impossible.
 */
export function buildAgingSummary(bills: OutstandingBill[], asOf: Date): ArAgingSummary {
  const detail = buildAgingDetail(bills, asOf);
  return {
    ...detail,
    // Listed field by field rather than spread-minus-rows so the wire shape is
    // visible here, and so adding a group field fails the type check until it
    // has been considered for both reports.
    groups: detail.groups.map((group) => ({
      tenantId: group.tenantId,
      tenantName: group.tenantName,
      contactNo: group.contactNo,
      buckets: group.buckets,
      total: group.total,
      overdue: group.overdue,
      oldestDaysOverdue: group.oldestDaysOverdue,
      billCount: group.billCount,
    })),
  };
}

/** Largest overdue exposure first; age, then name, break the ties. */
function compareGroups(a: AgingGroupBase, b: AgingGroupBase): number {
  const byOverdue = Number(b.overdue) - Number(a.overdue);
  if (byOverdue !== 0) return byOverdue;
  const byAge = b.oldestDaysOverdue - a.oldestDaysOverdue;
  if (byAge !== 0) return byAge;
  return a.tenantName.localeCompare(b.tenantName);
}

/** Oldest debt first within a tenant; bill id breaks same-day ties. */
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

/** Column totals across every tenant, plus the header counts. */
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
    tenantCount: groups.length,
  };
}
