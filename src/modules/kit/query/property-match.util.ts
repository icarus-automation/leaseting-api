import type { GridReferences, GridTranslation } from './grid-query.types';
import { applyFilter } from './grid-translation.util';

export interface PropertyMatch {
  id: string;
  /** The stored name, not what the user typed — chips show the real record. */
  name: string;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

/**
 * A property name or city as the user said it, resolved to a real record.
 *
 * The parser never emits an id. It has not been shown any, so anything it put
 * in an id field would be invented — and an invented uuid does not fail, it
 * silently narrows the grid to nothing, which reads as "there are no unpaid
 * tenants in Mabini" rather than as an error. The model hands back the words
 * instead and this resolves them, or reports that it could not.
 *
 * "Mabini" is as likely to be the city as the property, so both are matched.
 * A city that resolves to several properties is deliberately treated as no
 * match: silently picking one of three would be a wrong answer presented as a
 * confident one.
 */
export function resolveProperty(
  phrase: string,
  references: GridReferences,
): PropertyMatch | null {
  const needle = normalize(phrase);
  if (!needle) return null;

  const byName = references.properties.filter((property) => normalize(property.name) === needle);
  if (byName.length === 1) return { id: byName[0].id, name: byName[0].name };

  const partial = references.properties.filter((property) =>
    normalize(property.name).includes(needle),
  );
  if (partial.length === 1) return { id: partial[0].id, name: partial[0].name };

  const byCity = references.properties.filter((property) => normalize(property.city) === needle);
  if (byCity.length === 1) return { id: byCity[0].id, name: byCity[0].name };

  return null;
}

/**
 * Applies a property phrase to a translation in progress.
 *
 * Shared by every grid because all three narrow by property the same way, and
 * because the "could not resolve" path has to read identically wherever it
 * happens — a manager should not learn two different failure messages for the
 * same mistake.
 *
 * Takes the whole translation rather than its three parts: filters, chips and
 * unresolved always travel together, and passing them separately let a caller
 * hand over two of the three.
 */
export function applyProperty(
  translation: GridTranslation,
  phrase: string | undefined,
  references: GridReferences,
): void {
  if (!phrase) return;

  const match = resolveProperty(phrase, references);
  if (!match) {
    translation.unresolved.push(`no property matching "${phrase}"`);
    return;
  }

  applyFilter(translation, 'propertyId', match.id, 'Property', match.name);
}
