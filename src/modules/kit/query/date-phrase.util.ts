import { addDaysUtc } from '../../bills/billing-period.util';
import { MONTH_NAMES } from './month-names.const';

export interface DateWindow {
  from: string;
  to: string;
}

/** December is month index 11; day 0 of month 12 is 31 December. */
const LAST_MONTH_INDEX = 11;
const LAST_DAY_OF_DECEMBER = 31;

export function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function monthWindow(year: number, monthIndex: number): DateWindow {
  return {
    from: iso(new Date(Date.UTC(year, monthIndex, 1))),
    // Day 0 of the next month is the last day of this one, leap years included.
    to: iso(new Date(Date.UTC(year, monthIndex + 1, 0))),
  };
}

/**
 * The calendar phrases a manager actually types, resolved against today.
 *
 * Deliberately narrow. Every phrase here is unambiguous in a property-
 * management context — "this month" is the billing month, not a rolling 30
 * days — and anything looser ("recently", "a while back") is left to the model
 * rather than guessed at, because a date filter that silently means something
 * other than what the user said produces a shorter list with no sign it is
 * wrong.
 */
export function readDateWindow(text: string, today: Date): DateWindow | null {
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth();

  if (/\bthis month\b/i.test(text)) return monthWindow(year, month);
  if (/\blast month\b/i.test(text)) return monthWindow(year, month - 1);
  if (/\bnext month\b/i.test(text)) return monthWindow(year, month + 1);
  if (/\bthis year\b/i.test(text)) {
    return {
      from: iso(new Date(Date.UTC(year, 0, 1))),
      to: iso(new Date(Date.UTC(year, LAST_MONTH_INDEX, LAST_DAY_OF_DECEMBER))),
    };
  }

  const named = MONTH_NAMES.findIndex((name) => new RegExp(String.raw`\b${name}\b`, 'i').test(text));
  if (named >= 0) {
    // A month already past this year means the one coming, not the one gone:
    // "bills due in March" asked in August is a question about next March.
    const explicitYear = /\b(20\d{2})\b/.exec(text);
    if (explicitYear) return monthWindow(Number(explicitYear[1]), named);
    return monthWindow(named < month ? year + 1 : year, named);
  }

  const nextDays = /\b(?:next|within|in) (?:the )?(\d{1,3}) days?\b/i.exec(text);
  if (nextDays) {
    return { from: iso(today), to: iso(addDaysUtc(today, Number(nextDays[1]))) };
  }

  return null;
}

/** "in the next 60 days", "within 2 months" — a horizon, not a window. */
export function readHorizonDays(text: string, maxDays: number): number | null {
  const days = /\b(?:next|within|in|expiring in) (?:the )?(\d{1,3}) days?\b/i.exec(text);
  if (days) return clamp(Number(days[1]), maxDays);

  const months = /\b(?:next|within|in|expiring in) (?:the )?(\d{1,2}) months?\b/i.exec(text);
  if (months) return clamp(Number(months[1]) * 30, maxDays);

  return null;
}

function clamp(days: number, maxDays: number): number | null {
  if (!Number.isFinite(days) || days < 0) return null;
  return Math.min(days, maxDays);
}
