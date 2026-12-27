import { BillType, PaymentMethod, Prisma } from '@prisma/client';

import { PropertyFilter, dateSql, wherePropertySql } from '../../common/utils/sql.util';
import { TenantQuerySource } from '../../core/database/tenant-context';
import { BILL_SOURCE_UNIT_JOIN_SQL } from '../bills/bill-source';
import { CONFIRMED_PAYMENT_SQL } from '../bills/confirmed-payment.const';
import { billMemo, billTypeLabel, fullName, paymentMemo, paymentMethodWithDestination, unitLabel } from './report-format.util';
import { queryReport } from './report-query.util';
import type { ResidentLines, RevenueRow } from './revenue-by-resident.util';

export interface RevenueByResidentFilter extends PropertyFilter {
  /** Whole days, both included. */
  from: Date;
  to: Date;
  /** Only this tenant's lines. */
  residentId?: string;
  /** Only the subtotals, without the lines behind them. */
  summary?: boolean;
}

/**
 * One line of the report, or a tenant's subtotal when `id` is null: like ROLLUP, the subtotal
 * comes back as one more row with the tenant's name. Amounts and the line's date are text,
 * which Prisma passes through as is: a year is tens of thousands of lines, and building a
 * Decimal for every amount on them holds up every other request.
 */
type ReportRow<Line> = { residentId: string; amount: string; paid: string | null; balance: string | null } & (
  | ({ id: string; date: string; notes: string | null; type: BillType; billingPeriod: Date | null } & Line)
  | { id: null; firstName: string; lastName: string; rowCount: number }
);

type LineOf<Row> = Exclude<Row, { id: null }>;

type BilledRow = ReportRow<{ unitNo: string; propertyName: string }>;
type CollectedRow = ReportRow<{
  unitNo: string;
  propertyName: string;
  method: PaymentMethod;
  destinationName: string | null;
  referenceNo: string | null;
}>;

/** Bills due in the window, with what their confirmed payments cover. */
export async function fetchBilledLines(
  tenant: TenantQuerySource,
  filter: RevenueByResidentFilter,
): Promise<ResidentLines> {
  const rows = await queryReport<BilledRow>(tenant, billedLinesSql(tenant.organizationId, filter));
  return toResidentLines(rows, (line) => ({
    kind: billTypeLabel(line.type),
    memo: billMemo(line.type, line.billingPeriod, line.notes),
    referenceNo: null,
  }));
}

/** Confirmed payments made in the window. */
export async function fetchCollectedLines(
  tenant: TenantQuerySource,
  filter: RevenueByResidentFilter,
): Promise<ResidentLines> {
  const rows = await queryReport<CollectedRow>(tenant, collectedLinesSql(tenant.organizationId, filter));
  return toResidentLines(rows, (line) => ({
    kind: paymentMethodWithDestination(line.method, line.destinationName),
    memo: paymentMemo(line.notes, line.type, line.billingPeriod),
    referenceNo: line.referenceNo,
  }));
}

/**
 * Deposits are a liability the lease holds, never revenue. They stay on Bills and AR.
 * The balance is `billBalance` in SQL: never below zero.
 */
export function billedLinesSql(organizationId: string, filter: RevenueByResidentFilter): Prisma.Sql {
  return Prisma.sql`
    WITH billed AS (
      SELECT b.id, b.resident_id, b.lease_id, b.ownership_id, b.type, b.due_date, b.billing_period, b.notes, b.amount,
        COALESCE(SUM(p.amount), 0) AS paid
      FROM bills b
      LEFT JOIN payments p ON p.bill_id = b.id AND ${CONFIRMED_PAYMENT_SQL}
      WHERE b.organization_id = ${organizationId}
        AND b.due_date BETWEEN ${dateSql(filter.from)} AND ${dateSql(filter.to)}
        AND NOT b.is_deposit
        AND b.status <> 'CANCELLED'
        ${residentCondition(filter)}
      GROUP BY b.id
    ),
    lines AS (
      SELECT b.*, GREATEST(b.amount - b.paid, 0) AS balance, u.unit_no, properties.name AS property_name
      FROM billed b
      ${BILL_SOURCE_UNIT_JOIN_SQL}
      JOIN properties ON properties.id = u.property_id
      ${wherePropertySql(Prisma.sql`u.property_id`, filter)}
    )
    SELECT
      residents.id AS "residentId", residents.first_name AS "firstName", residents.last_name AS "lastName",
      COUNT(*)::int AS "rowCount",
      ${moneySql(Prisma.sql`SUM(amount)`)} AS amount,
      ${moneySql(Prisma.sql`SUM(paid)`)} AS paid,
      ${moneySql(Prisma.sql`SUM(balance)`)} AS balance,
      NULL AS id, NULL AS date, NULL AS type, NULL AS "billingPeriod", NULL AS notes,
      NULL AS "unitNo", NULL AS "propertyName"
    FROM lines
    JOIN residents ON residents.id = lines.resident_id
    GROUP BY residents.id
    ${unlessSummary(
      filter,
      Prisma.sql`
        UNION ALL
        SELECT
          resident_id, NULL, NULL, NULL,
          ${moneySql(Prisma.sql`amount`)}, ${moneySql(Prisma.sql`paid`)}, ${moneySql(Prisma.sql`balance`)},
          id, to_char(due_date, 'YYYY-MM-DD'), type::text, billing_period, notes,
          unit_no, property_name
        FROM lines
      `,
    )}
  `;
}

/**
 * Held deposits are left out; a deposit applied to a bill counts here, as that bill's payment.
 *
 * MATERIALIZED joins the payments to their bills before anything else. Row level security adds
 * an organization filter to every small table too, and Postgres reads each one as halving the
 * rows, until it looks bills up one at a time.
 */
export function collectedLinesSql(organizationId: string, filter: RevenueByResidentFilter): Prisma.Sql {
  return Prisma.sql`
    WITH collected AS MATERIALIZED (
      SELECT p.id, p.paid_on, p.method, p.destination_id, p.reference_no, p.notes, p.amount,
        b.resident_id, b.lease_id, b.ownership_id, b.type, b.billing_period
      FROM payments p
      JOIN bills b ON b.id = p.bill_id
      WHERE p.organization_id = ${organizationId}
        AND p.paid_on BETWEEN ${dateSql(filter.from)} AND ${dateSql(filter.to)}
        AND ${CONFIRMED_PAYMENT_SQL}
        AND NOT b.is_deposit
        ${residentCondition(filter)}
    ),
    lines AS (
      SELECT b.*, u.unit_no, properties.name AS property_name, destinations.display_name AS destination_name
      FROM collected b
      ${BILL_SOURCE_UNIT_JOIN_SQL}
      JOIN properties ON properties.id = u.property_id
      LEFT JOIN payment_destinations destinations ON destinations.id = b.destination_id
      ${wherePropertySql(Prisma.sql`u.property_id`, filter)}
    )
    SELECT
      residents.id AS "residentId", residents.first_name AS "firstName", residents.last_name AS "lastName",
      COUNT(*)::int AS "rowCount",
      ${moneySql(Prisma.sql`SUM(amount)`)} AS amount, NULL AS paid, NULL AS balance,
      NULL AS id, NULL AS date, NULL AS type, NULL AS "billingPeriod", NULL AS notes,
      NULL AS "unitNo", NULL AS "propertyName",
      NULL AS method, NULL AS "destinationName", NULL AS "referenceNo"
    FROM lines
    JOIN residents ON residents.id = lines.resident_id
    GROUP BY residents.id
    ${unlessSummary(
      filter,
      Prisma.sql`
        UNION ALL
        SELECT
          resident_id, NULL, NULL, NULL,
          ${moneySql(Prisma.sql`amount`)}, NULL, NULL,
          id, to_char(paid_on, 'YYYY-MM-DD'), type::text, billing_period, notes,
          unit_no, property_name,
          method::text, destination_name, reference_no
        FROM lines
      `,
    )}
  `;
}

function residentCondition({ residentId }: RevenueByResidentFilter): Prisma.Sql {
  return residentId ? Prisma.sql`AND b.resident_id = ${residentId}` : Prisma.empty;
}

/** The lines are nearly all of the report's size, so a summary never reads them out of Postgres. */
function unlessSummary({ summary }: RevenueByResidentFilter, lines: Prisma.Sql): Prisma.Sql {
  return summary ? Prisma.empty : lines;
}

/** An exact amount as text with two decimals, as `Decimal.toFixed(2)` writes it. */
function moneySql(amount: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`ROUND(${amount}, 2)::text`;
}

function toResidentLines<Line extends { unitNo: string; propertyName: string }>(
  rows: ReportRow<Line>[],
  describe: (line: LineOf<ReportRow<Line>>) => Pick<RevenueRow, 'kind' | 'memo' | 'referenceNo'>,
): ResidentLines {
  const result: ResidentLines = { rows: [], subtotals: [] };
  for (const row of rows) {
    if (row.id === null) {
      const { residentId, rowCount, amount, paid, balance } = row;
      result.subtotals.push({ residentId, residentName: fullName(row), rowCount, amount, paid, balance });
      continue;
    }
    const line = row as LineOf<ReportRow<Line>>;
    const { kind, memo, referenceNo } = describe(line);
    result.rows.push({
      residentId: line.residentId,
      row: {
        id: line.id,
        date: line.date,
        kind,
        memo,
        unitLabel: unitLabel(line.unitNo, line.propertyName),
        amount: line.amount,
        paid: line.paid,
        balance: line.balance,
        referenceNo,
      },
    });
  }
  return result;
}
