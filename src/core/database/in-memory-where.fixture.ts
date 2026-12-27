/**
 * Prisma `where` semantics, in memory, for the operators the services use. A
 * fake client built on it returns what Postgres would for the same filter, so
 * scope rules can be tested against real rows instead of a filter's shape.
 * `select`, `orderBy` and `take` are not applied: every match comes back whole.
 */

export type Row = Record<string, unknown>;

const SCALAR_OPERATORS = new Set(['in', 'notIn', 'equals', 'not', 'lt', 'lte', 'gt', 'gte', 'contains', 'startsWith', 'mode', 'hasSome']);

const toArray = (value: unknown): Row[] => (Array.isArray(value) ? value : [value]) as Row[];

const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : value);

function matchesScalar(value: unknown, filter: Row): boolean {
  const left = comparable(value);
  if ('in' in filter && !(filter.in as unknown[]).includes(value)) return false;
  if ('notIn' in filter && (filter.notIn as unknown[]).includes(value)) return false;
  if ('equals' in filter && left !== comparable(filter.equals)) return false;
  if ('not' in filter && left === comparable(filter.not)) return false;
  // Postgres compares nothing with NULL, where JavaScript would read it as 0.
  const isRange = ['lt', 'lte', 'gt', 'gte'].some((operator) => operator in filter);
  if (isRange && (value === null || value === undefined)) return false;
  if ('lt' in filter && !((left as number) < (comparable(filter.lt) as number))) return false;
  if ('lte' in filter && !((left as number) <= (comparable(filter.lte) as number))) return false;
  if ('gt' in filter && !((left as number) > (comparable(filter.gt) as number))) return false;
  if ('gte' in filter && !((left as number) >= (comparable(filter.gte) as number))) return false;
  if ('contains' in filter && !String(value).toLowerCase().includes(String(filter.contains).toLowerCase())) return false;
  if ('startsWith' in filter && !String(value).toLowerCase().startsWith(String(filter.startsWith).toLowerCase())) {
    return false;
  }
  if ('hasSome' in filter && !(value as unknown[]).some((item) => (filter.hasSome as unknown[]).includes(item))) {
    return false;
  }
  return true;
}

export function matchesWhere(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'AND') return toArray(condition).every((part) => matchesWhere(row, part));
    if (key === 'OR') return toArray(condition).some((part) => matchesWhere(row, part));
    if (key === 'NOT') return !toArray(condition).some((part) => matchesWhere(row, part));

    const value = row[key];
    const isFilter = condition !== null && typeof condition === 'object' && !(condition instanceof Date);
    if (!isFilter) return comparable(value) === comparable(condition);

    const filter = condition as Row;
    if (Object.keys(filter).every((operator) => SCALAR_OPERATORS.has(operator)) && Object.keys(filter).length > 0) {
      return matchesScalar(value, filter);
    }
    if (Array.isArray(value)) {
      if (filter.some) return value.some((item: Row) => matchesWhere(item, filter.some as Row));
      if (filter.none) return !value.some((item: Row) => matchesWhere(item, filter.none as Row));
      throw new Error(`Unsupported list filter on "${key}"`);
    }
    return value !== null && value !== undefined && matchesWhere(value as Row, filter);
  });
}

/** A model delegate over `rows`: find and count run the `where` in memory. */
export function delegate(rows: () => Row[]) {
  const find = (args?: { where?: Row }) => rows().filter((row) => matchesWhere(row, args?.where));
  return {
    findMany: jest.fn((args?: { where?: Row }) => Promise.resolve(find(args))),
    findFirst: jest.fn((args?: { where?: Row }) => Promise.resolve(find(args)[0] ?? null)),
    count: jest.fn((args?: { where?: Row }) => Promise.resolve(find(args).length)),
  };
}
