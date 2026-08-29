import { BillStatus, BillType } from '@prisma/client';

import { DEFAULT_EXPIRY_HORIZON_DAYS, MAX_EXPIRY_HORIZON_DAYS } from '../../leases/lease-expiry.const';
import { readDateWindow, readHorizonDays } from './date-phrase.util';
import type { GridId, GridReferences } from './grid-query.types';
import { MAX_AMOUNT_PATTERN, MIN_AMOUNT_PATTERN, readAmount } from './money-phrase.util';
import { MONTH_NAME_PATTERN } from './month-names.const';

/**
 * Words that carry no filter and so cannot make a parse untrustworthy.
 *
 * The residue check below is the whole safety mechanism here: a phrase this
 * layer only half-understood must fall through to the model rather than run as
 * if it were complete. That only works if genuinely empty words are excluded,
 * otherwise "show me the tenants who are late please" would never qualify.
 */
const FILLER = new Set([
  'a', 'all', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'be', 'by', 'can',
  'currently', 'do', 'does', 'find', 'for', 'from', 'get', 'give', 'has',
  'have', 'her', 'his', 'i', 'in', 'is', 'it', 'its', 'list', 'me', 'my', 'of',
  'on', 'only', 'or', 'our', 'out', 'pa', 'please', 'right', 'show', 'so',
  'still', 'that', 'the', 'their', 'them', 'there', 'these', 'they', 'this',
  'those', 'to', 'us', 'view', 'we', 'what', 'which', 'who', 'whose', 'with',
  'yet', 'you', 'your',
  // Nouns naming the grid the user is already looking at.
  'account', 'accounts', 'bill', 'bills', 'contract', 'contracts', 'lease',
  'leases', 'occupant', 'occupants', 'payment', 'payments', 'record',
  'records', 'renter', 'renters', 'tenant', 'tenants', 'unit', 'units',
]);

/** Beyond this a string is as likely to be a question as somebody's name. */
const MAX_NAME_WORDS = 2;
/** A single letter is an initial or a typo, not something to search on. */
const MIN_NAME_WORD_LENGTH = 2;

/**
 * Shorter than this, a word is not worth matching a property on: "St", "De"
 * and "Ph" appear in half a portfolio and identify none of it.
 */
const MIN_PROPERTY_WORD_LENGTH = 3;

/** Local and provider names people use for a utility, alongside the enum. */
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
  /** The same shape the model would have returned, for the grid's schema. */
  raw: Record<string, unknown>;
  /** Meaningful words no matcher claimed. Non-empty means "ask the model". */
  residue: string[];
}

interface ParseState {
  text: string;
  raw: Record<string, unknown>;
  /**
   * A phrase this layer recognised but this grid has no filter for.
   *
   * Kept as a flag rather than left to the residue alone, because a single
   * leftover word is exactly what the name fallback reads as a surname: "paid
   * tenants" would come back as a search for a tenant called Paid.
   */
  unusable: boolean;
}

/**
 * A sentence read without a model call.
 *
 * Most days a manager types one of a handful of shapes — "unpaid", "overdue
 * water", "expiring next month", a tenant's surname — and paying a provider to
 * re-derive that every time is both slower and worse: a regex cannot
 * hallucinate a filter. The model exists for the long tail, and this decides
 * what counts as the long tail by refusing to answer when words are left over.
 *
 * Matched spans are blanked as they are consumed, so the residue at the end is
 * exactly what this layer failed to account for.
 */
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

/**
 * A bare name, read as a name.
 *
 * This bar replaced a plain search box, and "santos" has to keep working the
 * way it always did. The rule is deliberately narrow: it only fires when no
 * other matcher found anything at all, so it can never quietly reinterpret
 * part of a real query as a person. Leftover words alongside a real filter
 * still mean "ask the model" — that is the case where guessing does damage.
 *
 * Two words at most. Longer strings are as likely to be a question as a name,
 * and the model answers those better than a `contains` would.
 *
 * A sentence carrying a phrase this grid cannot filter on is never a name,
 * whatever is left of it: "paid tenants" leaves one short lowercase word that
 * looks exactly like a surname, and searching for a tenant called Paid is a
 * confidently wrong answer where the model would have given a right one.
 */
function applyNameFallback(grid: GridId, state: ParseState, residue: string[]): FastParse {
  const { raw } = state;
  const looksLikeName =
    !state.unusable &&
    Object.keys(raw).length === 0 &&
    residue.length > 0 &&
    residue.length <= MAX_NAME_WORDS &&
    residue.every((word) => word.length >= MIN_NAME_WORD_LENGTH && /^[a-z]+$/.test(word));

  if (!looksLikeName) return { raw, residue };

  return { raw: { [grid === 'tenants' ? 'name' : 'tenant']: residue.join(' ') }, residue: [] };
}

/** Consumes the matched span so the residue check cannot see it twice. */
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

/**
 * Words that name a kind of building rather than a particular one.
 *
 * Stripped before a property's name is broken into searchable words, because
 * "Residences" appearing in three property names identifies none of them —
 * and matching on it would narrow the grid to whichever one sorted first.
 */
const GENERIC_PROPERTY_WORDS = new Set([
  'annex', 'apartment', 'apartments', 'bldg', 'boardinghouse', 'building',
  'compound', 'complex', 'condominium', 'court', 'courts', 'dorm', 'dormitory',
  'flats', 'heights', 'home', 'homes', 'house', 'inn', 'park', 'phase', 'place',
  'plaza', 'residence', 'residences', 'square', 'subdivision', 'suites',
  'tower', 'towers', 'village',
]);

/**
 * Everything a property might be called in a sentence.
 *
 * Full names and cities are obvious. The third source is the part people
 * actually type: nobody writes "tenants in Mabini Residences", they write
 * "tenants in Mabini". A distinctive word is kept only when it points at
 * exactly one property — an ambiguous one is left out so the sentence reaches
 * the model rather than being resolved to a coin flip.
 *
 * Sorted longest-first so "Mabini Residences Annex" is not consumed as
 * "Mabini", which would leave "residences annex" in the residue and push a
 * perfectly clear sentence to the model.
 */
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

/**
 * The property a sentence names, left as the words that matched.
 *
 * Resolution to an id happens later, in the same place that resolves the
 * model's answer — one path, so a name the keyword layer found and a name the
 * model found cannot disagree about which record they mean.
 */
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
    if (amount !== null) state.raw[grid === 'tenants' ? 'balanceMin' : 'amountMin'] = amount;
  }

  // The tenants grid has no ceiling filter, so an upper bound there is a real
  // miss: leaving the phrase in the residue sends it to the model instead of
  // dropping half of what the user asked for.
  if (grid === 'tenants') return;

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
      state.raw[grid === 'tenants' ? 'billType' : 'type'] = type;
      return;
    }
  }
}

/**
 * A phrase is only ever tested on a grid that can act on it.
 *
 * {@link has} blanks whatever it matches, so testing a pattern is the same act
 * as consuming it: a match this grid has no filter for would vanish from the
 * residue without ever becoming a filter. "santos due today" on the tenants
 * grid then reads as the bare name "santos", the name fallback fires, and the
 * user is handed a full directory with a chip claiming it is filtered — the
 * exact silent narrowing the residue check exists to prevent.
 */
function matchStatus(state: ParseState, grid: GridId): void {
  if (grid === 'leases') return;

  // Order matters: "past due" contains "due", and "unpaid" contains "paid", so
  // the narrower phrase has to be consumed before the broader one is tested.
  const late = has(state, LATE);

  if (grid === 'tenants') {
    const owes = has(state, OWES);
    if (late) state.raw.overdueOnly = true;
    if (late || owes) state.raw.hasBalance = true;
    // "due today" and "paid" describe a bill, and this grid has no filter for
    // either. Recognised without being consumed: the words stay in the residue
    // so the sentence reaches the model, and the flag stops the name fallback
    // reading whatever is left as somebody's surname.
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

/** Blanks whichever calendar phrase readDateWindow just resolved. */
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
  if (grid === 'tenants') {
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
