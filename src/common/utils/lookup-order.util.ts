/**
 * Display order for the org-managed lookup lists (property types, charge
 * items): live rows first, then alphabetical — except catch-all names, which
 * are pinned to the bottom of their group. "Other" reading between "Commercial"
 * and "Townhouse" in a picker is the kind of small wrongness that makes a list
 * feel unconsidered; it belongs at the end, where a catch-all is looked for.
 */
const CATCH_ALL_NAMES = new Set(['other', 'others', 'other charge', 'miscellaneous', 'misc']);

export function isCatchAllName(name: string): boolean {
  return CATCH_ALL_NAMES.has(name.trim().toLowerCase());
}

export function sortLookupRows<T extends { name: string; isArchived: boolean }>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      Number(a.isArchived) - Number(b.isArchived) ||
      Number(isCatchAllName(a.name)) - Number(isCatchAllName(b.name)) ||
      a.name.localeCompare(b.name),
  );
}
