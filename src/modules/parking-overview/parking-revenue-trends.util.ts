import { BadRequestException } from '@nestjs/common';
import { ParkingSessionStatus, Prisma } from '@prisma/client';

import { manilaDateOnly } from '../../common/utils/date.util';
import { ParkingRevenueGranularity } from './dto/filter-parking-revenue-trends.dto';

const ZERO = new Prisma.Decimal(0);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Buckets when the caller does not name a start date. The current period is included. */
const DEFAULT_BUCKETS: Record<ParkingRevenueGranularity, number> = {
  [ParkingRevenueGranularity.DAILY]: 30,
  [ParkingRevenueGranularity.WEEKLY]: 12,
  [ParkingRevenueGranularity.MONTHLY]: 12,
};

/** Hard stop so a typo in `from` cannot ask for decades of points. */
const MAX_BUCKETS: Record<ParkingRevenueGranularity, number> = {
  [ParkingRevenueGranularity.DAILY]: 366,
  [ParkingRevenueGranularity.WEEKLY]: 104,
  [ParkingRevenueGranularity.MONTHLY]: 36,
};

export interface ParkingRevenueTrendEvent {
  at: Date;
  /** Positive for money taken, negative for a pass refund. */
  amount: Prisma.Decimal;
  source: 'session' | 'pass';
}

export interface ParkingRevenueTrendPoint {
  /** `YYYY-MM-DD` for a day or the Monday a week starts on, `YYYY-MM` for a month. */
  bucket: string;
  /** First Manila date of this bucket that falls inside the requested window. */
  startsOn: string;
  /** Last Manila date of this bucket that falls inside the requested window. */
  endsOn: string;
  /** Paid exit fees. Open and voided stays contribute nothing. */
  sessionRevenue: string;
  /** Pass payments recorded in the bucket, minus refunds recorded in the bucket. */
  passRevenue: string;
  /** `sessionRevenue` plus `passRevenue`. */
  revenue: string;
}

export interface ParkingRevenueTrends {
  granularity: ParkingRevenueGranularity;
  from: string;
  to: string;
  points: ParkingRevenueTrendPoint[];
  /** Sum of `points[].revenue`. */
  total: string;
}

export interface ParkingRevenueTrendWindow {
  granularity: ParkingRevenueGranularity;
  from: string;
  to: string;
}

/**
 * The Manila dates the chart covers. Weeks start on Monday. An omitted `from`
 * reaches back a fixed number of buckets so the dashboard can load the chart
 * with no query string. An omitted `to` is Manila today.
 */
export function resolveParkingRevenueTrendWindow(
  query: { granularity?: ParkingRevenueGranularity; from?: string; to?: string },
  today: string,
): ParkingRevenueTrendWindow {
  const granularity = query.granularity ?? ParkingRevenueGranularity.DAILY;
  const to = query.to ?? today;
  assertCalendarDate(to, 'to');
  const from = query.from ?? defaultFrom(granularity, to);
  assertCalendarDate(from, 'from');
  if (from > to) {
    throw new BadRequestException('The start of the range must fall on or before its end');
  }

  const count = countBuckets(granularity, from, to);
  const max = MAX_BUCKETS[granularity];
  if (count > max) throw new BadRequestException(tooManyBuckets(granularity, max));
  return { granularity, from, to };
}

/**
 * Fee of a stay that was collected. Open stays are not paid yet, and a void
 * never took the money, so both stay out of the chart even if a query returns them.
 */
export function collectedSessionFee(session: {
  status: ParkingSessionStatus;
  feeAmount: Prisma.Decimal | null;
}): Prisma.Decimal | null {
  if (session.status !== ParkingSessionStatus.PAID) return null;
  return session.feeAmount ?? ZERO;
}

/**
 * One point per bucket in the window, including days, weeks, and months with
 * no money. A pass-covered exit adds only its gate fee (often zero): the sale
 * itself is a pass event on the day it was recorded, so it is not counted twice.
 * A refund reduces the bucket of the day it was recorded, which is how the
 * parking revenue report dates the same money.
 */
export function buildParkingRevenueTrends(
  events: readonly ParkingRevenueTrendEvent[],
  window: ParkingRevenueTrendWindow,
): ParkingRevenueTrends {
  const buckets = bucketsFor(window);
  const byKey = new Map(buckets.map((bucket) => [bucket.key, bucket]));

  for (const event of events) {
    const day = manilaDateOnly(event.at);
    if (day < window.from || day > window.to) continue;
    const bucket = byKey.get(bucketKey(window.granularity, day));
    if (!bucket) continue;
    if (event.source === 'session') bucket.session = bucket.session.plus(event.amount);
    else bucket.pass = bucket.pass.plus(event.amount);
  }

  let sessionTotal = ZERO;
  let passTotal = ZERO;
  const points = buckets.map((bucket) => {
    sessionTotal = sessionTotal.plus(bucket.session);
    passTotal = passTotal.plus(bucket.pass);
    return {
      bucket: bucket.key,
      startsOn: bucket.startsOn,
      endsOn: bucket.endsOn,
      sessionRevenue: bucket.session.toFixed(2),
      passRevenue: bucket.pass.toFixed(2),
      revenue: bucket.session.plus(bucket.pass).toFixed(2),
    };
  });

  return {
    granularity: window.granularity,
    from: window.from,
    to: window.to,
    points,
    total: sessionTotal.plus(passTotal).toFixed(2),
  };
}

interface MutableBucket {
  key: string;
  startsOn: string;
  endsOn: string;
  session: Prisma.Decimal;
  pass: Prisma.Decimal;
}

function bucketsFor(window: ParkingRevenueTrendWindow): MutableBucket[] {
  if (window.granularity === ParkingRevenueGranularity.WEEKLY) return weeklyBuckets(window.from, window.to);
  if (window.granularity === ParkingRevenueGranularity.MONTHLY) return monthlyBuckets(window.from, window.to);
  return dailyBuckets(window.from, window.to);
}

function dailyBuckets(from: string, to: string): MutableBucket[] {
  const buckets: MutableBucket[] = [];
  for (let day = from; day <= to; day = addIsoDays(day, 1)) {
    buckets.push(emptyBucket(day, day, day));
  }
  return buckets;
}

function weeklyBuckets(from: string, to: string): MutableBucket[] {
  const buckets: MutableBucket[] = [];
  for (let monday = mondayOnOrBefore(from); monday <= to; monday = addIsoDays(monday, 7)) {
    const sunday = addIsoDays(monday, 6);
    buckets.push(emptyBucket(monday, laterDate(monday, from), earlierDate(sunday, to)));
  }
  return buckets;
}

function monthlyBuckets(from: string, to: string): MutableBucket[] {
  const buckets: MutableBucket[] = [];
  const last = monthIndex(monthOf(to));
  for (let index = monthIndex(monthOf(from)); index <= last; index += 1) {
    const { year, month } = fromMonthIndex(index);
    const key = formatMonth(year, month);
    const start = `${key}-01`;
    buckets.push(emptyBucket(key, laterDate(start, from), earlierDate(monthEnd(year, month), to)));
  }
  return buckets;
}

function emptyBucket(key: string, startsOn: string, endsOn: string): MutableBucket {
  return { key, startsOn, endsOn, session: ZERO, pass: ZERO };
}

function bucketKey(granularity: ParkingRevenueGranularity, day: string): string {
  if (granularity === ParkingRevenueGranularity.WEEKLY) return mondayOnOrBefore(day);
  if (granularity === ParkingRevenueGranularity.MONTHLY) return day.slice(0, 7);
  return day;
}

function defaultFrom(granularity: ParkingRevenueGranularity, to: string): string {
  const span = DEFAULT_BUCKETS[granularity] - 1;
  if (granularity === ParkingRevenueGranularity.DAILY) return addIsoDays(to, -span);
  if (granularity === ParkingRevenueGranularity.WEEKLY) return addIsoDays(mondayOnOrBefore(to), -7 * span);
  const start = fromMonthIndex(monthIndex(monthOf(to)) - span);
  return `${formatMonth(start.year, start.month)}-01`;
}

function countBuckets(granularity: ParkingRevenueGranularity, from: string, to: string): number {
  if (granularity === ParkingRevenueGranularity.DAILY) return daysBetween(from, to) + 1;
  if (granularity === ParkingRevenueGranularity.WEEKLY) {
    return daysBetween(mondayOnOrBefore(from), mondayOnOrBefore(to)) / 7 + 1;
  }
  return monthIndex(monthOf(to)) - monthIndex(monthOf(from)) + 1;
}

function tooManyBuckets(granularity: ParkingRevenueGranularity, max: number): string {
  if (granularity === ParkingRevenueGranularity.DAILY) return `A daily revenue chart covers at most ${max} days`;
  if (granularity === ParkingRevenueGranularity.WEEKLY) return `A weekly revenue chart covers at most ${max} weeks`;
  return `A monthly revenue chart covers at most ${max} months`;
}

function assertCalendarDate(value: string, name: string): void {
  if (!isCalendarDate(value)) {
    throw new BadRequestException(`${name} must be a calendar date (YYYY-MM-DD)`);
  }
}

function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** Monday on or before `iso`, on the calendar date itself (no clock, no offset). */
function mondayOnOrBefore(iso: string): string {
  const [year, month, day] = isoParts(iso);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const sinceMonday = weekday === 0 ? 6 : weekday - 1;
  return addIsoDays(iso, -sinceMonday);
}

function monthOf(iso: string): { year: number; month: number } {
  return { year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) };
}

function monthIndex(parts: { year: number; month: number }): number {
  return parts.year * 12 + (parts.month - 1);
}

function fromMonthIndex(index: number): { year: number; month: number } {
  const year = Math.floor(index / 12);
  return { year, month: index - year * 12 + 1 };
}

function formatMonth(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

/** Last calendar day of a 1-based month. `Date.UTC` day 0 is the last day of the previous month. */
function monthEnd(year: number, month: number): string {
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function addIsoDays(iso: string, days: number): string {
  const [year, month, day] = isoParts(iso);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  const [fromYear, fromMonth, fromDay] = isoParts(from);
  const [toYear, toMonth, toDay] = isoParts(to);
  return (Date.UTC(toYear, toMonth - 1, toDay) - Date.UTC(fromYear, fromMonth - 1, fromDay)) / DAY_MS;
}

function isoParts(iso: string): [number, number, number] {
  return [Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
}

function laterDate(left: string, right: string): string {
  return left > right ? left : right;
}

function earlierDate(left: string, right: string): string {
  return left < right ? left : right;
}
