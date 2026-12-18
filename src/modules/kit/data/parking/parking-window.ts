import { z } from 'zod';

import { manilaDateOnly, manilaDayRange, manilaDayStart } from '../../../../common/utils/date.util';
import type { ParkingInstantWindow } from '../../../parking-overview/parking-collections.util';
import { formatValue } from '../dataset-format.util';
import { dateSchema, idSchema } from '../dataset.types';

export const PARKING_PERIODS = ['today', 'yesterday', 'this_week', 'this_month', 'custom'] as const;
export type ParkingPeriod = (typeof PARKING_PERIODS)[number];

/** The longest custom range Kit reads, so a typo cannot ask for years of stays. */
const MAX_CUSTOM_DAYS = 366;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The router's filters every parking dataset shares. */
export const parkingWindowParams = {
  period: z.enum(PARKING_PERIODS).optional().catch(undefined),
  from: dateSchema,
  to: dateSchema,
  propertyId: idSchema,
};

export const PARKING_WINDOW_DOC =
  'period (today | yesterday | this_week | this_month | custom; defaults to today), ' +
  'from and to (yyyy-mm-dd, for custom), property (property name)';

export interface ParkingWindowParams {
  period?: ParkingPeriod;
  from?: string;
  to?: string;
  propertyId?: string;
}

/** Whole Manila days, `from` to `to`, and the instants they cover. */
export interface ParkingWindow {
  period: ParkingPeriod;
  from: string;
  to: string;
  /** Open-ended when the window reaches today, exactly as Parking Overview reads today. */
  range: ParkingInstantWindow;
  label: string;
}

/**
 * The days a parking question covers, on the Manila clock. Weeks start on
 * Monday, as the revenue chart's do. Dates alone mean a custom range; nothing
 * at all means today.
 */
export function resolveParkingWindow(params: ParkingWindowParams, now: Date = new Date()): ParkingWindow {
  const today = manilaDateOnly(now);
  const period = params.period ?? (params.from || params.to ? 'custom' : 'today');

  switch (period) {
    case 'today':
      return windowOf('today', today, today, today, now);
    case 'yesterday': {
      const yesterday = shiftDays(today, -1);
      return windowOf('yesterday', yesterday, yesterday, today, now);
    }
    case 'this_week':
      return windowOf('this_week', shiftDays(today, -mondayOffset(today)), today, today, now);
    case 'this_month':
      return windowOf('this_month', `${today.slice(0, 8)}01`, today, today, now);
    case 'custom':
      return customWindow(params, today, now);
  }
}

/** The stays' filter for one property, as the overview's property picker sets it. */
export function parkingPropertyFilter(propertyId: string | undefined): { terminal?: { propertyId: string } } {
  return propertyId ? { terminal: { propertyId } } : {};
}

/** How a dataset says which window it read. */
export function describeParkingWindow(window: ParkingWindow, propertyId: string | undefined): string[] {
  return [window.label, propertyId ? 'one property' : null].filter((phrase) => phrase !== null);
}

function customWindow(params: ParkingWindowParams, today: string, now: Date): ParkingWindow {
  const to = clampToToday(params.to ?? today, today);
  const from = clampToToday(params.from ?? to, today);
  const [start, end] = from <= to ? [from, to] : [to, from];
  const earliest = shiftDays(end, -(MAX_CUSTOM_DAYS - 1));
  return windowOf('custom', start < earliest ? earliest : start, end, today, now);
}

function windowOf(period: ParkingPeriod, from: string, to: string, today: string, now: Date): ParkingWindow {
  const { start, end } = manilaDayRange(from, to);
  // A window reaching today stays open-ended, so "today" is the overview's own query.
  const range: ParkingInstantWindow =
    to === today ? { gte: from === today ? manilaDayStart(now) : start } : { gte: start, lt: end };
  return { period, from, to, range, label: labelOf(period, from, to) };
}

function labelOf(period: ParkingPeriod, from: string, to: string): string {
  const span = from === to ? day(from) : `${day(from)} to ${day(to)}`;
  switch (period) {
    case 'today':
      return `today, ${span}`;
    case 'yesterday':
      return `yesterday, ${span}`;
    case 'this_week':
      return `this week, ${span}`;
    case 'this_month':
      return `this month, ${span}`;
    case 'custom':
      return span;
  }
}

function day(iso: string): string {
  return formatValue(new Date(`${iso}T00:00:00.000Z`), 'date');
}

function shiftDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00.000Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Days since Monday: 0 on a Monday, 6 on a Sunday. */
function mondayOffset(iso: string): number {
  return (new Date(`${iso}T00:00:00.000Z`).getUTCDay() + 6) % 7;
}

function clampToToday(iso: string, today: string): string {
  return iso > today ? today : iso;
}
