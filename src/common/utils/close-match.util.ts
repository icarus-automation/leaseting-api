/** Shorter words match as typed only: one changed letter in "Lim" or "Tan" is a different name. */
const MIN_CLOSE_LENGTH = 4;

/** One typo for every four letters, up to two. */
const LETTERS_PER_TYPO = 4;
const MAX_TYPOS = 2;

/** From this length a word may be the misspelled start of a longer one: "fernad" for Fernandez. */
const MIN_PREFIX_LENGTH = 6;
/** The same across words run together: "delacrux" for "de la Cruz", but never "santos" for "San Jose". */
const MIN_JOINED_PREFIX_LENGTH = 8;
const PREFIX_TYPOS = 1;

/** Below this length a changed first letter reads as another word: "Rose" for Jose. */
const MIN_FREE_START_LENGTH = 5;

const DIACRITICS = /\p{M}/gu;
const LETTERS_ONLY = /^\p{L}+$/u;
const SEPARATORS = /[^\p{L}\p{N}@]+/gu;

/** Lowercase without accents, so "Peña" and "pena" are the same word. */
function fold(text: string): string {
  return text.normalize('NFD').replace(DIACRITICS, '').toLowerCase();
}

/**
 * The form a search word is compared in when it matches nothing as typed, or null
 * when it only ever matches as typed. That is a short word, and one with a digit:
 * unit 301 is not a typo for 302. An email address is compared whole.
 */
export function closeSearchWord(term: string): string | null {
  const folded = fold(term);
  const isEmail = folded.includes('@');
  const word = isEmail ? folded : folded.replace(SEPARATORS, '');
  return word.length >= MIN_CLOSE_LENGTH && (isEmail || LETTERS_ONLY.test(word)) ? word : null;
}

/** `word` with each pair of neighbouring letters swapped: "jaun" gives "ajun", "juan" and "janu". */
export function letterSwaps(word: string): string[] {
  const letters = [...word];
  const swaps = letters.slice(1).map((letter, index) => {
    const swapped = [...letters];
    swapped[index + 1] = letters[index];
    swapped[index] = letter;
    return swapped.join('');
  });
  return [...new Set(swaps)].filter((swap) => swap !== word);
}

/**
 * Whether `word` (from {@link closeSearchWord}) is a likely misspelling of a word in
 * `text`, or the same letters spaced differently: "delacruz" for "de la Cruz".
 */
export function isCloseTo(word: string, text: string): boolean {
  const words = fold(text).split(SEPARATORS).filter(Boolean);
  return words.some((candidate, index) => {
    const joined = words.slice(index).join('');
    return (
      joined.startsWith(word) ||
      isTypoOf(word, candidate, MIN_PREFIX_LENGTH) ||
      isTypoOf(word, joined, MIN_JOINED_PREFIX_LENGTH)
    );
  });
}

/** Whether `word` (from {@link closeSearchWord}) is close to an email address, or to a name in front of its @. */
export function isCloseToEmail(word: string, email: string): boolean {
  if (word.includes('@')) return isTypoOf(word, fold(email), MIN_PREFIX_LENGTH);
  return isCloseTo(word, email.split('@')[0].replace(/\d+/g, ' '));
}

function isTypoOf(word: string, candidate: string, minPrefixLength: number): boolean {
  const distances = prefixDistances(word, candidate);
  const whole = distances[candidate.length];
  if (whole <= Math.min(MAX_TYPOS, Math.floor(word.length / LETTERS_PER_TYPO))) {
    return (whole <= 1 && word.length >= MIN_FREE_START_LENGTH) || startsAlike(word, candidate);
  }
  return word.length >= minPrefixLength && Math.min(...distances) <= PREFIX_TYPOS;
}

function startsAlike(word: string, candidate: string): boolean {
  return word[0] === candidate[0] || (word[0] === candidate[1] && word[1] === candidate[0]);
}

/**
 * How many typos turn `word` into each prefix of `candidate`, by the prefix's length.
 * A typo is one letter added, missing or changed, or two neighbours swapped.
 */
function prefixDistances(word: string, candidate: string): number[] {
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: candidate.length + 1 }, (_, length) => length);
  for (let row = 1; row <= word.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= candidate.length; column += 1) {
      const changed = previous[column - 1] + (word[row - 1] === candidate[column - 1] ? 0 : 1);
      let distance = Math.min(previous[column] + 1, current[column - 1] + 1, changed);
      const isSwap = word[row - 1] === candidate[column - 2] && word[row - 2] === candidate[column - 1];
      if (row > 1 && column > 1 && isSwap) distance = Math.min(distance, beforePrevious[column - 2] + 1);
      current.push(distance);
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous;
}
