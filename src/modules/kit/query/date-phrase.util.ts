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

export interface MatchedDate extends DateWindow {
  /** The words that produced the window, so the caller can blank them. */
  phrase: string;
}

const MONTH_PATTERN = MONTH_NAMES.join('|');
const DAY_ORDINAL = String.raw`(?:st|nd|rd|th)?`;

/**
 * "last week" is the seven days before today, matching the audit prompt.
 * "this week" is today and the six days before it.
 */
export function readWeekPhrase(text: string, today: Date): MatchedDate | null {
  const match = /\b(?:last|this) week\b/i.exec(text);
  if (!match) return null;
  const last = match[0].toLowerCase().startsWith('last');
  return {
    from: iso(addDaysUtc(today, last ? -7 : -6)),
    to: iso(addDaysUtc(today, last ? -1 : 0)),
    phrase: match[0],
  };
}

/** One calendar day: "August 24", "24 August 2026", or "2026-08-24". */
export function readNamedDayPhrase(text: string, today: Date): MatchedDate | null {
  const isoDay = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(text);
  if (isoDay && checkedIsoDay(isoDay[1])) return { from: isoDay[1], to: isoDay[1], phrase: isoDay[0] };

  const monthFirst = new RegExp(
    String.raw`\b(${MONTH_PATTERN})\s+(\d{1,2})${DAY_ORDINAL}(?:,?\s+(20\d{2}))?\b`,
    'i',
  ).exec(text);
  if (monthFirst) return namedDay(monthFirst[1], Number(monthFirst[2]), monthFirst[3], today, monthFirst[0]);

  const dayFirst = new RegExp(
    String.raw`\b(\d{1,2})${DAY_ORDINAL}\s+(${MONTH_PATTERN})(?:,?\s+(20\d{2}))?\b`,
    'i',
  ).exec(text);
  if (dayFirst) return namedDay(dayFirst[2], Number(dayFirst[1]), dayFirst[3], today, dayFirst[0]);

  return null;
}

function namedDay(
  monthName: string,
  day: number,
  yearText: string | undefined,
  today: Date,
  phrase: string,
): MatchedDate | null {
  const monthIndex = MONTH_NAMES.findIndex((name) => name === monthName.toLowerCase());
  if (monthIndex < 0) return null;
  const year = yearText ? Number(yearText) : today.getUTCFullYear() + (monthIndex < today.getUTCMonth() ? 1 : 0);
  const date = new Date(Date.UTC(year, monthIndex, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== monthIndex || date.getUTCDate() !== day) return null;
  const value = iso(date);
  return { from: value, to: value, phrase };
}

function checkedIsoDay(value: string): boolean {
  const [yearText, monthText, dayText] = value.split('-');
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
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
