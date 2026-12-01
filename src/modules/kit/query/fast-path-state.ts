import { BillType } from '@prisma/client';

import { readDateWindow, readDayWord } from './date-phrase.util';
import { MAX_AMOUNT_PATTERN, MIN_AMOUNT_PATTERN, readAmount } from './money-phrase.util';
import { MONTH_NAME_PATTERN } from './month-names.const';

/** The sentence as it is read: each matched phrase is blanked out, so what is left over is the residue. */
export interface ParseState {
  text: string;
  raw: Record<string, unknown>;
  unusable: boolean;
}

const BILL_TYPE_WORDS: [RegExp, BillType][] = [
  [/\bparking pass(?:es)?\b/i, BillType.PARKING_PASS],
  [/\b(?:electricity|electric|electrical|power|kuryente|meralco)\b/i, BillType.ELECTRICITY],
  [/\b(?:water|tubig|maynilad|manila water)\b/i, BillType.WATER],
  [/\b(?:internet|wifi|wi-fi|broadband)\b/i, BillType.INTERNET],
  [/\b(?:association dues|assoc dues|association|dues|hoa)\b/i, BillType.ASSOCIATION_DUES],
  [/\b(?:rent|rental)\b/i, BillType.RENT],
];

const DATE_PHRASES = [
  /\b(?:this|last|next) month\b/i,
  /\bthis year\b/i,
  /\b(?:next|within|in) (?:the )?\d{1,3} days?\b/i,
  MONTH_NAME_PATTERN,
  /\b20\d{2}\b/,
  /\b(?:due|dated)\b/i,
];

const DAY_WORD = /\b(?:today|yesterday)\b/i;

export function take(state: ParseState, pattern: RegExp): RegExpMatchArray | null {
  const match = pattern.exec(state.text);
  if (!match || match.index === undefined) return null;
  state.text =
    state.text.slice(0, match.index) +
    ' '.repeat(match[0].length) +
    state.text.slice(match.index + match[0].length);
  return match;
}

export function has(state: ParseState, pattern: RegExp): boolean {
  return take(state, pattern) !== null;
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Sets `key` to the value of the first pattern found, in list order. */
export function matchEnum<T>(state: ParseState, words: readonly [RegExp, T][], key: string): void {
  for (const [pattern, value] of words) {
    if (has(state, pattern)) {
      state.raw[key] = value;
      return;
    }
  }
}

export function matchAmounts(state: ParseState, minKey: string, maxKey?: string): void {
  const min = take(state, MIN_AMOUNT_PATTERN);
  if (min) {
    const amount = readAmount(min);
    if (amount !== null) state.raw[minKey] = amount;
  }

  if (!maxKey) return;

  const max = take(state, MAX_AMOUNT_PATTERN);
  if (max) {
    const amount = readAmount(max);
    if (amount !== null) state.raw[maxKey] = amount;
  }
}

export function matchBillType(state: ParseState, key: string): void {
  matchEnum(state, BILL_TYPE_WORDS, key);
}

export function takeDatePhrase(state: ParseState): void {
  for (const pattern of DATE_PHRASES) take(state, pattern);
}

/** A month, "this month", "next 30 days", "today" or "yesterday", as `fromKey` / `toKey`. */
export function matchWindow(state: ParseState, today: Date, fromKey: string, toKey: string): void {
  const window = readDayWord(state.text, today) ?? readDateWindow(state.text, today);
  if (!window) return;
  take(state, DAY_WORD);
  takeDatePhrase(state);
  state.raw[fromKey] = window.from;
  state.raw[toKey] = window.to;
}
