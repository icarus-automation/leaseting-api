import { plateMatchKey } from '../parking-passes/parking-pass.util';

/** Shorter searches match as typed only: one changed character in "1234" is another vehicle. */
const MIN_TYPO_LENGTH = 5;

/** Any one character, in a LIKE pattern. */
const ANY_CHARACTER = '_';

/**
 * LIKE patterns for the plates one typo away from `plateKey` (from `plateMatchKey`), or
 * holding a part that is: one character wrong, missing, extra, or swapped with the next.
 * Empty when `plateKey` is too short to guess at.
 */
export function plateTypoPatterns(plateKey: string): string[] {
  const characters = [...plateKey];
  if (characters.length < MIN_TYPO_LENGTH) return [];

  const typed = characters.map(escapeLike);
  const variants = typed.flatMap((character, index) => {
    const before = typed.slice(0, index);
    const after = typed.slice(index + 1);
    const wrong = [...before, ANY_CHARACTER, ...after];
    const extra = [...before, ...after];
    if (after.length === 0) return [wrong, extra];

    const missing = [...before, character, ANY_CHARACTER, ...after];
    const swapped = [...before, after[0], character, ...after.slice(1)];
    return [wrong, extra, missing, swapped];
  });
  return [...new Set(variants.map((variant) => `%${variant.join('')}%`))];
}

/** How well a plate answers a search, best first. */
enum PlateMatch {
  Same,
  Contains,
  /** The whole plate is one typo away. */
  Close,
  /** Only a part of the plate is. */
  PartlyClose,
}

/**
 * The stays a plate search shows, out of `stays` whose plate contains `plateKey` or a typo
 * of it: the same plate first, then plates that contain it. Plates a typo away are shown
 * only when there are neither, whole plates first. Ties keep the order given.
 */
export function rankByPlate<T extends { plateNumber: string }>(plateKey: string, stays: readonly T[]): T[] {
  const ranked = stays
    .map((stay) => ({ stay, match: matchPlate(plateKey, plateMatchKey(stay.plateNumber)) }))
    .sort((a, b) => a.match - b.match);
  const asTyped = ranked.filter(({ match }) => match <= PlateMatch.Contains);
  return (asTyped.length > 0 ? asTyped : ranked).map(({ stay }) => stay);
}

function matchPlate(searched: string, plateKey: string): PlateMatch {
  if (plateKey === searched) return PlateMatch.Same;
  if (plateKey.includes(searched)) return PlateMatch.Contains;
  return isOneTypoApart(searched, plateKey) ? PlateMatch.Close : PlateMatch.PartlyClose;
}

/** One character wrong, missing, extra, or swapped with the next, and the rest the same. */
function isOneTypoApart(searched: string, plateKey: string): boolean {
  let same = 0;
  while (same < searched.length && searched[same] === plateKey[same]) same += 1;
  const typed = searched.slice(same);
  const actual = plateKey.slice(same);
  return (
    typed.slice(1) === actual.slice(1) ||
    typed.slice(1) === actual ||
    typed === actual.slice(1) ||
    (typed[0] === actual[1] && typed[1] === actual[0] && typed.slice(2) === actual.slice(2))
  );
}

function escapeLike(character: string): string {
  return /[\\%_]/.test(character) ? `\\${character}` : character;
}
