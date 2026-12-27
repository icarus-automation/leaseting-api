import { Prisma } from '@prisma/client';

import { MANILA_OFFSET_MS } from './date.util';

/** Fragments for raw SQL, where Prisma's own column types do not apply. */

const HOUR_MS = 60 * 60 * 1000;

/** Whole hours Manila runs ahead of UTC. */
const MANILA_OFFSET_HOURS = MANILA_OFFSET_MS / HOUR_MS;

/**
 * An instant to compare with a `timestamp without time zone` column holding UTC. Reading
 * it as UTC keeps the comparison exact whatever the session time zone is.
 */
export function utcTimestampSql(at: Date): Prisma.Sql {
  return Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
}

/** A calendar date to compare with a `date` column. */
export function dateSql(date: Date): Prisma.Sql {
  return Prisma.sql`${date.toISOString().slice(0, 10)}::date`;
}

/** The Manila wall-clock time of a UTC timestamp column. Parenthesize it before a cast. */
export function manilaTimeSql(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`${column} + make_interval(hours => ${MANILA_OFFSET_HOURS}::int)`;
}

/** `column` is one of `values`. An empty list matches no row. */
export function oneOfSql(column: Prisma.Sql, values: readonly string[]): Prisma.Sql {
  return values.length === 0 ? Prisma.sql`FALSE` : Prisma.sql`${column} IN (${Prisma.join([...values])})`;
}

/** The property a caller picked, and the ones they are limited to. */
export interface PropertyFilter {
  propertyId?: string;
  /** The caller's property limits, or null for every property. */
  scopePropertyIds: readonly string[] | null;
}

/** Keeps `column`, a property id, inside both the picked property and the caller's limits. */
export function propertyConditionsSql(column: Prisma.Sql, filter: PropertyFilter): Prisma.Sql[] {
  return [
    ...(filter.propertyId ? [oneOfSql(column, [filter.propertyId])] : []),
    ...(filter.scopePropertyIds ? [oneOfSql(column, filter.scopePropertyIds)] : []),
  ];
}

/** {@link propertyConditionsSql} as a whole WHERE clause, or nothing when there is no limit. */
export function wherePropertySql(column: Prisma.Sql, filter: PropertyFilter): Prisma.Sql {
  const conditions = propertyConditionsSql(column, filter);
  return conditions.length > 0 ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}` : Prisma.empty;
}
