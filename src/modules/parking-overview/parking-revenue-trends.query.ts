import { Prisma } from '@prisma/client';

import { manilaTimeSql, propertyConditionsSql } from '../../common/utils/sql.util';
import { TenantQuerySource, queryAsTenant } from '../../core/database/tenant-context';
import { ParkingStayWindow, inWindowSql, paidExitConditionsSql } from './parking-stay-sql.util';
import { ParkingRevenueDay } from './parking-revenue-trends.util';

/**
 * Money per Manila day: paid exit fees by exit, pass sales by when they were paid, and pass
 * refunds, negative, by when they were made. Added up in Postgres, so a year of stays comes
 * back as at most three rows a day.
 */
export function fetchParkingRevenueDays(
  tenant: TenantQuerySource,
  filter: Omit<ParkingStayWindow, 'organizationId'>,
): Promise<ParkingRevenueDay[]> {
  return queryAsTenant(tenant, parkingRevenueDaysSql({ ...filter, organizationId: tenant.organizationId }));
}

export function parkingRevenueDaysSql(filter: ParkingStayWindow): Prisma.Sql {
  const passPayments = Prisma.join(passPaymentConditionsSql(filter), ' AND ');

  return Prisma.sql`
    SELECT source, to_char(day, 'YYYY-MM-DD') AS day, amount
    FROM (
      SELECT 'session' AS source, ${manilaDay(Prisma.sql`s.exit_at`)} AS day, COALESCE(SUM(s.fee_amount), 0) AS amount
      FROM parking_sessions s
      WHERE ${paidExitConditionsSql(filter)}
      GROUP BY 2
      UNION ALL
      SELECT 'pass', ${manilaDay(Prisma.sql`p.paid_at`)}, SUM(p.amount)
      FROM parking_pass_payments p
      WHERE ${passPayments} AND ${inWindowSql(Prisma.sql`p.paid_at`, filter)}
      GROUP BY 2
      UNION ALL
      SELECT 'pass', ${manilaDay(Prisma.sql`r.created_at`)}, -SUM(r.amount)
      FROM parking_pass_refunds r
      JOIN parking_pass_payments p ON p.id = r.payment_id
      WHERE ${passPayments} AND ${inWindowSql(Prisma.sql`r.created_at`, filter)}
      GROUP BY 2
    ) AS money
  `;
}

/** The raw SQL twin of `passPaymentsWhere`: passes in scope, and one terminal's shifts when it is picked. */
function passPaymentConditionsSql(filter: ParkingStayWindow): Prisma.Sql[] {
  const passes = propertyConditionsSql(Prisma.sql`property_id`, filter);
  return [
    Prisma.sql`p.organization_id = ${filter.organizationId}`,
    ...(passes.length > 0
      ? [Prisma.sql`p.pass_id IN (SELECT id FROM parking_passes WHERE ${Prisma.join(passes, ' AND ')})`]
      : []),
    ...(filter.terminalId
      ? [Prisma.sql`p.shift_id IN (SELECT id FROM parking_shifts WHERE terminal_id = ${filter.terminalId})`]
      : []),
  ];
}

function manilaDay(column: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(${manilaTimeSql(column)})::date`;
}
