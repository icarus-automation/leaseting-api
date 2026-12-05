/**
 * Checks that a sentence Kit wrote states nothing the attention query did not
 * return: every number must be one of the facts' numbers, and every name-like
 * word one of the facts' words. A sentence that fails is replaced by the
 * template wording, so a brief never shows a made-up amount, date or person.
 */

const MONTH_WORDS = [
  'jan', 'january', 'feb', 'february', 'mar', 'march', 'apr', 'april', 'may', 'jun', 'june', 'jul', 'july',
  'aug', 'august', 'sep', 'sept', 'september', 'oct', 'october', 'nov', 'november', 'dec', 'december',
];
const DAY_WORDS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'today', 'tomorrow'];

const NUMBER_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, dozen: 12, single: 1, both: 2, couple: 2,
};

/** Ordinary words a sentence may start with. A capitalized word elsewhere must come from the facts. */
const SENTENCE_STARTERS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'it', 'its', 'there', 'here', 'still', 'already', 'now',
  'no', 'not', 'nothing', 'only', 'just', 'all', 'every', 'each', 'some', 'most', 'none', 'another', 'other',
  'rent', 'payment', 'payments', 'bill', 'bills', 'balance', 'lease', 'leases', 'tenant', 'tenants', 'unit',
  'units', 'work', 'repair', 'request', 'shift', 'shifts', 'cash', 'drawer', 'count', 'parking', 'gate',
  'proof', 'deposit', 'dues', 'water', 'electricity', 'utility', 'charge', 'collection', 'collections',
  'due', 'overdue', 'late', 'open', 'opened', 'reopened', 'in', 'on', 'at', 'by', 'after', 'before', 'since',
  'for', 'with', 'from', 'over', 'under', 'about', 'nearly', 'almost', 'past',
  'waiting', 'sent', 'submitted', 'declared', 'verified', 'unverified', 'counted', 'closed', 'started',
  'ends', 'ending', 'expires', 'expiring', 'renewal', 'needs', 'need', 'has', 'have', 'had', 'is', 'was',
  'are', 'were', 'review', 'check', 'confirm', 'follow', 'collect', 'chase', 'approve', 'verify', 'plan',
  'start', 'send', 'call', 'remind', 'line', 'up', 'one', 'today', 'tomorrow', 'quiet', 'busy', 'good',
  'heads', 'top', 'first', 'next', 'also', 'plus', 'and', 'but', 'so', 'your', 'you', 'we', 'kit',
]);

export interface FactVocabulary {
  numbers: ReadonlySet<number>;
  words: ReadonlySet<string>;
}

// Hyphens split tokens, so "12-day" reads as 12 and day, and "-250.00" as 250.00.
const TOKEN = /[\p{L}\p{N}₱][\p{L}\p{N}.,'’]*/gu;
const SENTENCE_END = /[.!?]["”’)]?\s+$/;
const NUMERIC = /^\d+(?:\.\d+)?$/;

function normalize(token: string): string {
  return token
    .replace(/^₱/, '')
    .replace(/[.,'’]+$/, '')
    .replace(/(?<=\d),(?=\d{3}\b)/g, '')
    .toLowerCase();
}

/** The numbers and words a sentence about these facts may use. */
export function vocabularyOf(values: readonly (string | number | boolean | null)[]): FactVocabulary {
  const numbers = new Set<number>();
  const words = new Set<string>([...MONTH_WORDS, ...DAY_WORDS]);
  for (const value of values) {
    if (value === null || typeof value === 'boolean') continue;
    if (typeof value === 'number') {
      numbers.add(Math.abs(value));
      continue;
    }
    for (const part of value.split(/[\s·/]+/)) addValue(part, numbers, words);
  }
  return { numbers, words };
}

function addValue(part: string, numbers: Set<number>, words: Set<string>): void {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(part);
  if (iso) {
    numbers.add(Number(iso[1]));
    numbers.add(Number(iso[2]));
    numbers.add(Number(iso[3]));
    return;
  }
  const token = normalize(part);
  if (!token) return;
  if (NUMERIC.test(token.replace(/^-/, ''))) {
    numbers.add(Math.abs(Number(token)));
    return;
  }
  words.add(token);
}

/** True when every number and name-like word in `sentence` comes from `vocabulary`. */
export function statesOnlyFacts(sentence: string, vocabulary: FactVocabulary): boolean {
  for (const match of sentence.matchAll(TOKEN)) {
    const atSentenceStart = match.index === 0 || SENTENCE_END.test(sentence.slice(0, match.index));
    if (!acceptsToken(match[0], vocabulary, atSentenceStart)) return false;
  }
  return true;
}

function acceptsToken(raw: string, vocabulary: FactVocabulary, atSentenceStart: boolean): boolean {
  const token = normalize(raw);
  if (!token) return true;
  if (/\d/.test(token)) return acceptsNumber(token, vocabulary);
  if (Object.hasOwn(NUMBER_WORDS, token)) return vocabulary.numbers.has(NUMBER_WORDS[token]);
  if (!/^\p{Lu}/u.test(raw)) return true;
  if (vocabulary.words.has(token)) return true;
  return atSentenceStart && SENTENCE_STARTERS.has(token);
}

function acceptsNumber(token: string, vocabulary: FactVocabulary): boolean {
  if (NUMERIC.test(token)) return vocabulary.numbers.has(Number(token));
  // A unit number such as 4b, or an ordinal such as 3rd: the whole token must be a fact.
  return vocabulary.words.has(token) || vocabulary.numbers.has(Number(token.replace(/(st|nd|rd|th)$/, '')));
}
