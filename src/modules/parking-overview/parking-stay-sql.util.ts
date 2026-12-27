import { Prisma } from '@prisma/client';

import { PropertyFilter, oneOfSql, utcTimestampSql } from '../../common/utils/sql.util';

/** The stays a parking aggregate reads: one organization's, narrowed by the page's pickers and the caller's limits. */
export interface ParkingStayWindow extends PropertyFilter {
  organizationId: string;
  /** Half-open instant window, `[start, end)`. */
  start: Date;
  end: Date;
  terminalId?: string;
}

/**
 * Conditions on `parking_sessions s`, without the window: each aggregate dates a stay its own way.
 *
 * The organization filter repeats what RLS already enforces, so a query stays correct on a
 * connection that bypasses RLS.
 */
export function stayConditionsSql(filter: ParkingStayWindow): Prisma.Sql[] {
  return [
    Prisma.sql`s.organization_id = ${filter.organizationId}`,
    ...(filter.terminalId ? [Prisma.sql`s.terminal_id = ${filter.terminalId}`] : []),
    ...(filter.propertyId ? [atPropertiesSql([filter.propertyId])] : []),
    ...(filter.scopePropertyIds ? [atPropertiesSql(filter.scopePropertyIds)] : []),
  ];
}

/**
 * A stay belongs to the property of its terminal. A subquery rather than a join: an
 * organization has a handful of terminals, so Postgres hashes them once instead of
 * looking a terminal up for every stay.
 */
function atPropertiesSql(propertyIds: readonly string[]): Prisma.Sql {
  if (propertyIds.length === 0) return Prisma.sql`FALSE`;
  return Prisma.sql`s.terminal_id IN (SELECT id FROM parking_terminals WHERE ${oneOfSql(Prisma.sql`property_id`, propertyIds)})`;
}

/** `column`, a UTC timestamp, falls in the window. */
export function inWindowSql(column: Prisma.Sql, { start, end }: Pick<ParkingStayWindow, 'start' | 'end'>): Prisma.Sql {
  return Prisma.sql`${column} >= ${utcTimestampSql(start)} AND ${column} < ${utcTimestampSql(end)}`;
}

/** Paid exits in the window, on `parking_sessions s`: the raw SQL twin of `paidExitsWhere`. */
export function paidExitConditionsSql(filter: ParkingStayWindow): Prisma.Sql {
  return Prisma.join(
    [...stayConditionsSql(filter), Prisma.sql`s.status = 'PAID'`, inWindowSql(Prisma.sql`s.exit_at`, filter)],
    ' AND ',
  );
}
