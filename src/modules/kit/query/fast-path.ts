import { BillStatus } from '@prisma/client';

import { DEFAULT_EXPIRY_HORIZON_DAYS, MAX_EXPIRY_HORIZON_DAYS } from '../../leases/lease-expiry.const';
import { LATE_FEE_PATTERN, lateFeeName } from './charge-match.util';
import { readDateWindow, readHorizonDays } from './date-phrase.util';
import { parseAuditEvents, parseMaintenanceRequests, parsePaymentSubmissions, parseSoa } from './fast-path-records';
import {
  ParseState,
  escapeRegExp,
  has,
  matchAmounts,
  matchBillType,
  take,
  takeDatePhrase,
} from './fast-path-state';
import type { GridId, GridReferences } from './grid-query.types';

const FILLER = new Set([
  'a', 'all', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by', 'can',
  'currently', 'did', 'do', 'does', 'find', 'for', 'from', 'get', 'give', 'has',
  'have', 'her', 'his', 'i', 'in', 'is', 'it', 'its', 'list', 'made', 'me', 'my', 'of',
  'on', 'only', 'or', 'our', 'out', 'pa', 'please', 'right', 'show', 'so',
  'still', 'that', 'the', 'their', 'them', 'there', 'these', 'they', 'this',
  'those', 'to', 'us', 'view', 'we', 'what', 'which', 'who', 'whose', 'with',
  'yet', 'you', 'your',
  'account', 'accounts', 'bill', 'bills', 'contract', 'contracts', 'lease',
  'leases', 'occupant', 'occupants', 'payment', 'payments', 'record',
  'records', 'renter', 'renters', 'resident', 'residents', 'tenant', 'tenants', 'unit', 'units',
  'soa', 'soas', 'statement', 'statements', 'sms', 'work', 'order', 'orders', 'request',
  'requests', 'maintenance', 'ticket', 'tickets', 'submission', 'submissions', 'proof',
  'proofs', 'audit', 'log', 'logs', 'change', 'changes', 'changed', 'event', 'events',
  'history', 'activity',
]);

const MAX_NAME_WORDS = 2;

/**
 * On the audit log two leftover words are as likely an actor and a target
 * ("admin bello") as one name, so only a single word falls back there; the
 * model splits the rest.
 */
const MAX_NAME_WORDS_BY_GRID: Partial<Record<GridId, number>> = { 'audit-events': 1 };
const MIN_NAME_WORD_LENGTH = 2;

const MIN_PROPERTY_WORD_LENGTH = 3;
const MIN_CHARGE_NAME_LENGTH = 3;

const OWES = /\b(?:unpaid|owes?|owing|outstanding|arrears|balances?|unsettled|utang)\b/i;
const LATE = /\b(?:overdue|late|past due|delinquent|behind|in arrears)\b/i;
const SETTLED = /\b(?:paid|settled|cleared)\b/i;
const DUE_TODAY = /\bdue today\b/i;
const ARCHIVED = /\b(?:archived|former|previous|past|old|moved out|move-?out)\b/i;
const ACTIVE = /\b(?:active|current|ongoing|in force|live)\b/i;
const ENDED = /\b(?:ended|expired|terminated|finished|closed)\b/i;
const EXPIRING = /\b(?:expiring|expires?|ending|ends|renewals?)\b/i;
const HAS_READING = /\b(?:meter|readings?)\b/i;

/** Where a lone name-like leftover goes on each grid: the field its search box reads. */
const NAME_FIELD: Record<GridId, string> = {
  residents: 'name',
  bills: 'resident',
  leases: 'resident',
  soa: 'resident',
  'audit-events': 'target',
  'maintenance-requests': 'search',
  'payment-submissions': 'resident',
};

type GridParser = (state: ParseState, references: GridReferences, today: Date) => void;

const GRID_PARSERS: Record<GridId, GridParser> = {
  residents: (state, references, today) => parseAccounts(state, 'residents', references, today),
  bills: (state, references, today) => parseAccounts(state, 'bills', references, today),
  leases: (state, references, today) => parseAccounts(state, 'leases', references, today),
  soa: (state, _references, today) => parseSoa(state, today),
  'audit-events': (state, _references, today) => parseAuditEvents(state, today, FILLER),
  'maintenance-requests': (state, _references, today) => parseMaintenanceRequests(state, today),
  'payment-submissions': (state, _references, today) => parsePaymentSubmissions(state, today),
};

export interface FastParse {
  raw: Record<string, unknown>;
  residue: string[];
}

export function fastParse(
  grid: GridId,
  text: string,
  references: GridReferences,
  today: Date,
): FastParse {
  const state: ParseState = { text: ` ${text.toLowerCase()} `, raw: {}, unusable: false };

  matchProperty(state, references);
  GRID_PARSERS[grid](state, references, today);

  const residue = residueOf(state.text);
  return applyNameFallback(grid, state, residue);
}

/** Tenants, bills and leases: the account grids, read in one shared order. */
function parseAccounts(state: ParseState, grid: GridId, references: GridReferences, today: Date): void {
  matchAmounts(state, grid === 'residents' ? 'balanceMin' : 'amountMin', grid === 'residents' ? undefined : 'amountMax');
  if (grid !== 'leases') matchBillType(state, grid === 'residents' ? 'billType' : 'type');
  if (grid === 'bills') matchCharge(state, references);
  matchStatus(state, grid);
  matchDates(state, grid, today);
  matchScope(state, grid);
}

function applyNameFallback(grid: GridId, state: ParseState, residue: string[]): FastParse {
  const { raw } = state;
  const looksLikeName =
    !state.unusable &&
    Object.keys(raw).length === 0 &&
    residue.length > 0 &&
    residue.length <= (MAX_NAME_WORDS_BY_GRID[grid] ?? MAX_NAME_WORDS) &&
    residue.every((word) => word.length >= MIN_NAME_WORD_LENGTH && /^[a-z]+$/.test(word));

  if (!looksLikeName) return { raw, residue };

  return { raw: { [NAME_FIELD[grid]]: residue.join(' ') }, residue: [] };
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
    if (take(state, new RegExp(String.raw`\b${escapeRegExp(phrase.toLowerCase())}\b`, 'i'))) {
      state.raw.property = phrase;
      return;
    }
  }
}

/**
 * A named charge, longest name first, singular or plural. Runs before the
 * lateness words, so "late fee" is the charge and not overdue bills.
 */
function matchCharge(state: ParseState, references: GridReferences): void {
  if (has(state, LATE_FEE_PATTERN)) {
    state.raw.charge = lateFeeName(references);
    return;
  }

  const names = references.charges
    .map((charge) => charge.name)
    .filter((name) => name.trim().length >= MIN_CHARGE_NAME_LENGTH)
    .sort((left, right) => right.length - left.length);
  for (const name of names) {
    if (has(state, new RegExp(String.raw`\b${escapeRegExp(name.toLowerCase())}s?\b`, 'i'))) {
      state.raw.charge = name;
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
