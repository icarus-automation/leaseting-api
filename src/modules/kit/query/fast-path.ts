import { BillStatus, BillType } from '@prisma/client';

import { DEFAULT_EXPIRY_HORIZON_DAYS, MAX_EXPIRY_HORIZON_DAYS } from '../../leases/lease-expiry.const';
import { readDateWindow, readHorizonDays } from './date-phrase.util';
import type { GridId, GridReferences } from './grid-query.types';
import { MAX_AMOUNT_PATTERN, MIN_AMOUNT_PATTERN, readAmount } from './money-phrase.util';
import { MONTH_NAME_PATTERN } from './month-names.const';

const FILLER = new Set([
  'a', 'all', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by', 'can',
  'currently', 'do', 'does', 'find', 'for', 'from', 'get', 'give', 'has',
  'have', 'her', 'his', 'i', 'in', 'is', 'it', 'its', 'list', 'me', 'my', 'of',
  'on', 'only', 'or', 'our', 'out', 'pa', 'please', 'right', 'show', 'so',
  'still', 'that', 'the', 'their', 'them', 'there', 'these', 'they', 'this',
  'those', 'to', 'us', 'view', 'we', 'what', 'which', 'who', 'whose', 'with',
  'yet', 'you', 'your',
  'account', 'accounts', 'bill', 'bills', 'contract', 'contracts', 'lease',
  'leases', 'occupant', 'occupants', 'payment', 'payments', 'record',
  'records', 'renter', 'renters', 'resident', 'residents', 'tenant', 'tenants', 'unit', 'units',
]);

const MAX_NAME_WORDS = 2;
const MIN_NAME_WORD_LENGTH = 2;

const MIN_PROPERTY_WORD_LENGTH = 3;

const BILL_TYPE_WORDS: [RegExp, BillType][] = [
  [/\b(?:electricity|electric|electrical|power|kuryente|meralco)\b/i, BillType.ELECTRICITY],
  [/\b(?:water|tubig|maynilad|manila water)\b/i, BillType.WATER],
  [/\b(?:internet|wifi|wi-fi|broadband)\b/i, BillType.INTERNET],
  [/\b(?:association dues|assoc dues|association|dues|hoa)\b/i, BillType.ASSOCIATION_DUES],
  [/\b(?:rent|rental)\b/i, BillType.RENT],
];

const OWES = /\b(?:unpaid|owes?|owing|outstanding|arrears|balances?|unsettled|utang)\b/i;
const LATE = /\b(?:overdue|late|past due|delinquent|behind|in arrears)\b/i;
const SETTLED = /\b(?:paid|settled|cleared)\b/i;
const DUE_TODAY = /\bdue today\b/i;
const ARCHIVED = /\b(?:archived|former|previous|past|old|moved out|move-?out)\b/i;
const ACTIVE = /\b(?:active|current|ongoing|in force|live)\b/i;
const ENDED = /\b(?:ended|expired|terminated|finished|closed)\b/i;
const EXPIRING = /\b(?:expiring|expires?|ending|ends|renewals?)\b/i;
const HAS_READING = /\b(?:meter|readings?)\b/i;

export interface FastParse {
  raw: Record<string, unknown>;
  residue: string[];
}

interface ParseState {
  text: string;
  raw: Record<string, unknown>;
  unusable: boolean;
}

export function fastParse(
  grid: GridId,
  text: string,
  references: GridReferences,
  today: Date,
): FastParse {
  const state: ParseState = { text: ` ${text.toLowerCase()} `, raw: {}, unusable: false };

  matchProperty(state, references);
  matchAmounts(state, grid);
  matchBillType(state, grid);
  matchStatus(state, grid);
  matchDates(state, grid, today);
  matchScope(state, grid);

  const residue = residueOf(state.text);
  return applyNameFallback(grid, state, residue);
}

function applyNameFallback(grid: GridId, state: ParseState, residue: string[]): FastParse {
  const { raw } = state;
  const looksLikeName =
    !state.unusable &&
    Object.keys(raw).length === 0 &&
    residue.length > 0 &&
    residue.length <= MAX_NAME_WORDS &&
    residue.every((word) => word.length >= MIN_NAME_WORD_LENGTH && /^[a-z]+$/.test(word));

  if (!looksLikeName) return { raw, residue };

  return { raw: { [grid === 'residents' ? 'name' : 'resident']: residue.join(' ') }, residue: [] };
}

function take(state: ParseState, pattern: RegExp): RegExpMatchArray | null {
  const match = pattern.exec(state.text);
  if (!match || match.index === undefined) return null;
  state.text =
    state.text.slice(0, match.index) +
    ' '.repeat(match[0].length) +
    state.text.slice(match.index + match[0].length);
  return match;
}

function has(state: ParseState, pattern: RegExp): boolean {
  return take(state, pattern) !== null;
}

const GENERIC_PROPERTY_WORDS = new Set([
  'annex', 'apartment', 'apartments', 'bldg', 'boardinghouse', 'building',
  'compound', 'complex', 'condominium', 'court', 'courts', 'dorm', 'dormitory',
  'flats', 'heights', 'home', 'homes', 'house', 'inn', 'park', 'phase', 'place',
  'plaza', 'residence', 'residences', 'square', 'subdivision', 'suites',
  'tower', 'towers', 'village',
]);

function propertyPhrases(references: GridReferences): string[] {
  const wordOwners = new Map<string, Set<string>>();

  for (const property of references.properties) {
    for (const word of property.name.toLowerCase().split(/[^a-z0-9]+/i)) {
      if (word.length < MIN_PROPERTY_WORD_LENGTH || GENERIC_PROPERTY_WORDS.has(word)) continue;
      const owners = wordOwners.get(word) ?? new Set<string>();
      owners.add(property.id);
      wordOwners.set(word, owners);
    }
  }

  const distinctive = [...wordOwners.entries()]
    .filter(([, owners]) => owners.size === 1)
    .map(([word]) => word);

  return [
    ...references.properties.flatMap((property) => [property.name, property.city]),
    ...distinctive,
  ]
    .filter((value) => value.trim().length >= MIN_PROPERTY_WORD_LENGTH)
    .sort((left, right) => right.length - left.length);
}

function matchProperty(state: ParseState, references: GridReferences): void {
  for (const phrase of propertyPhrases(references)) {
    const escaped = phrase.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (take(state, new RegExp(String.raw`\b${escaped}\b`, 'i'))) {
      state.raw.property = phrase;
      return;
    }
  }
}

function matchAmounts(state: ParseState, grid: GridId): void {
  const min = take(state, MIN_AMOUNT_PATTERN);
  if (min) {
    const amount = readAmount(min);
    if (amount !== null) state.raw[grid === 'residents' ? 'balanceMin' : 'amountMin'] = amount;
  }

  if (grid === 'residents') return;

  const max = take(state, MAX_AMOUNT_PATTERN);
  if (max) {
    const amount = readAmount(max);
    if (amount !== null) state.raw.amountMax = amount;
  }
}

function matchBillType(state: ParseState, grid: GridId): void {
  if (grid === 'leases') return;

  for (const [pattern, type] of BILL_TYPE_WORDS) {
    if (has(state, pattern)) {
      state.raw[grid === 'residents' ? 'billType' : 'type'] = type;
      return;
    }
  }
}

function matchStatus(state: ParseState, grid: GridId): void {
  if (grid === 'leases') return;

  const late = has(state, LATE);

  if (grid === 'residents') {
    const owes = has(state, OWES);
    if (late) state.raw.overdueOnly = true;
    if (late || owes) state.raw.hasBalance = true;
    if (DUE_TODAY.test(state.text) || SETTLED.test(state.text)) state.unusable = true;
    return;
  }

  const dueToday = has(state, DUE_TODAY);
  const owes = has(state, OWES);
  const settled = !owes && has(state, SETTLED);

  if (late) state.raw.overdue = true;
  else if (dueToday) state.raw.dueToday = true;
  else if (owes) state.raw.status = BillStatus.UNPAID;
  else if (settled) state.raw.status = BillStatus.PAID;

  if (has(state, HAS_READING)) state.raw.hasReading = true;
}

function matchDates(state: ParseState, grid: GridId, today: Date): void {
  if (grid === 'leases') {
    matchLeaseDates(state, today);
    return;
  }
  if (grid !== 'bills') return;

  const window = readDateWindow(state.text, today);
  if (!window) return;
  takeDatePhrase(state);
  state.raw.dueFrom = window.from;
  state.raw.dueTo = window.to;
}

function matchLeaseDates(state: ParseState, today: Date): void {
  const expiring = has(state, EXPIRING);

  const horizon = readHorizonDays(state.text, MAX_EXPIRY_HORIZON_DAYS);
  if (horizon !== null) {
    take(state, /\b(?:next|within|in|expiring in) (?:the )?\d{1,3} (?:days?|months?)\b/i);
    state.raw.expiringInDays = horizon;
    return;
  }

  const window = readDateWindow(state.text, today);
  if (window) {
    takeDatePhrase(state);
    state.raw.endFrom = window.from;
    state.raw.endTo = window.to;
    return;
  }

  if (expiring) state.raw.expiringInDays = DEFAULT_EXPIRY_HORIZON_DAYS;
}

function takeDatePhrase(state: ParseState): void {
  const patterns = [
    /\b(?:this|last|next) month\b/i,
    /\bthis year\b/i,
    /\b(?:next|within|in) (?:the )?\d{1,3} days?\b/i,
    MONTH_NAME_PATTERN,
    /\b20\d{2}\b/,
    /\b(?:due|dated)\b/i,
  ];
  for (const pattern of patterns) take(state, pattern);
}

function matchScope(state: ParseState, grid: GridId): void {
  if (grid === 'residents') {
    if (has(state, ARCHIVED)) state.raw.scope = 'archived';
    return;
  }
  if (grid !== 'leases') return;

  if (has(state, ACTIVE)) state.raw.active = true;
  else if (has(state, ENDED) || has(state, ARCHIVED)) state.raw.active = false;
}

function residueOf(text: string): string[] {
  return text
    .split(/[^a-z0-9₱.]+/i)
    .map((token) => token.trim())
    .filter((token) => token.length > 0 && !FILLER.has(token));
}
