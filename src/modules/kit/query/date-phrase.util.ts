import { addDaysUtc } from '../../bills/billing-period.util';
import { MONTH_NAMES } from './month-names.const';

export interface DateWindow {
  from: string;
  to: string;
}

const LAST_MONTH_INDEX = 11;
const LAST_DAY_OF_DECEMBER = 31;

export function iso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function monthWindow(year: number, monthIndex: number): DateWindow {
  return {
    from: iso(new Date(Date.UTC(year, monthIndex, 1))),
    to: iso(new Date(Date.UTC(year, monthIndex + 1, 0))),
  };
}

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

/** "today" or "yesterday" as a one-day window. */
export function readDayWord(text: string, today: Date): DateWindow | null {
  if (/\btoday\b/i.test(text)) return { from: iso(today), to: iso(today) };
  if (/\byesterday\b/i.test(text)) {
    const day = iso(addDaysUtc(today, -1));
    return { from: day, to: day };
  }
  return null;
}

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
