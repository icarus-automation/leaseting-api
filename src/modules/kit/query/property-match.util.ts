import type { GridReferences, GridTranslation } from './grid-query.types';
import { applyFilter } from './grid-translation.util';

export interface PropertyMatch {
  id: string;
  name: string;
}

function normalize(value: string): string {
  return value.trim().toLowerCase();
}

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
