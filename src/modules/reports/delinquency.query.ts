import { BillType, Prisma, SmsLogOrigin, SmsLogStatus } from '@prisma/client';

import { PropertyFilter, dateSql, propertyConditionsSql, wherePropertySql } from '../../common/utils/sql.util';
import { TenantQuerySource } from '../../core/database/tenant-context';
import { BILL_SOURCE_UNIT_JOIN_SQL } from '../bills/bill-source';
import { CONFIRMED_PAYMENT_SQL } from '../bills/confirmed-payment.const';
import type { RemindedBill, ReminderLog, ResidentStanding } from './delinquency.util';
import { billMemo, fullName, unitLabel } from './report-format.util';
import { queryReport } from './report-query.util';

export interface DelinquencyFilter extends PropertyFilter {
  /** The first due date the report looks at. */
  windowFrom: Date;
  asOf: Date;
  /** Only this tenant's bills and reminders. */
  residentId?: string;
}

type StandingRow = Omit<ResidentStanding, 'residentName' | 'units'> & {
  firstName: string;
  lastName: string;
  /** Unit number and property name. */
  units: [string, string][];
};

/** How each tenant paid the bills that fell due from `windowFrom` through `asOf`. */
export async function fetchResidentStandings(
  tenant: TenantQuerySource,
  filter: DelinquencyFilter,
): Promise<ResidentStanding[]> {
  const rows = await queryReport<StandingRow>(tenant, residentStandingsSql(tenant.organizationId, filter));
  return rows.map(({ firstName, lastName, units, ...standing }) => ({
    ...standing,
    residentName: fullName({ firstName, lastName }),
    units: units.map(([unitNo, propertyName]) => unitLabel(unitNo, propertyName)),
  }));
}

/**
 * A bill is late when it is still owed after its due date, or its last payment came after it.
 * A bill due on `asOf` and still owed is neither late nor on time yet, and one that never
 * charged anything has no payment to date. The balance is `billBalance` in SQL.
 *
 * The oldest bill still owed is the one to chase; bills due the same day go by id.
 */
export function residentStandingsSql(organizationId: string, filter: DelinquencyFilter): Prisma.Sql {
  const asOf = dateSql(filter.asOf);
  return Prisma.sql`
    WITH due AS (
      SELECT b.id, b.resident_id, b.lease_id, b.ownership_id, b.due_date,
        GREATEST(b.amount - COALESCE(SUM(p.amount), 0), 0) AS balance,
        MAX(p.paid_on) AS settled_on
      FROM bills b
      LEFT JOIN payments p ON p.bill_id = b.id AND ${CONFIRMED_PAYMENT_SQL}
      WHERE ${windowBillConditions(organizationId, filter)} AND b.due_date <= ${asOf}
      GROUP BY b.id
    ),
    judged AS (
      SELECT b.id, b.resident_id, b.due_date, b.balance, u.id AS unit_id,
        CASE WHEN b.balance > 0 THEN ${asOf} - b.due_date END AS days_overdue,
        CASE WHEN b.balance = 0 THEN b.settled_on - b.due_date END AS days_late
      FROM due b
      ${BILL_SOURCE_UNIT_JOIN_SQL}
      ${wherePropertySql(Prisma.sql`u.property_id`, filter)}
    ),
    tallies AS (
      SELECT resident_id,
        (COUNT(*) FILTER (WHERE days_late <= 0))::int AS on_time,
        (COUNT(*) FILTER (WHERE days_late > 0))::int AS settled_late,
        COALESCE(SUM(days_late) FILTER (WHERE days_late > 0), 0)::int AS settled_late_days,
        COALESCE(MAX(days_late) FILTER (WHERE days_late > 0), 0) AS max_days_late,
        (COUNT(*) FILTER (WHERE days_overdue > 0))::int AS open_overdue,
        COALESCE(SUM(balance) FILTER (WHERE days_overdue > 0), 0) AS open_overdue_amount,
        COALESCE(MAX(days_overdue), 0) AS oldest_days_overdue
      FROM judged
      GROUP BY resident_id
    ),
    chased AS (
      SELECT DISTINCT ON (resident_id) resident_id, id
      FROM judged
      WHERE days_overdue > 0
      ORDER BY resident_id, due_date, id
    ),
    homes AS (
      SELECT lived.resident_id, json_agg(json_build_array(units.unit_no, properties.name)) AS units
      FROM (SELECT DISTINCT resident_id, unit_id FROM judged) lived
      JOIN units ON units.id = lived.unit_id
      JOIN properties ON properties.id = units.property_id
      GROUP BY lived.resident_id
    )
    SELECT
      residents.id AS "residentId",
      residents.first_name AS "firstName",
      residents.last_name AS "lastName",
      residents.contact_no AS "contactNo",
      homes.units,
      tallies.on_time AS "onTimeCount",
      tallies.settled_late AS "settledLateCount",
      tallies.settled_late_days AS "settledLateDays",
      tallies.max_days_late AS "maxDaysLate",
      tallies.open_overdue AS "openOverdueCount",
      tallies.open_overdue_amount AS "openOverdueAmount",
      tallies.oldest_days_overdue AS "oldestDaysOverdue",
      chased.id AS "chaseBillId"
    FROM tallies
    JOIN residents ON residents.id = tallies.resident_id
    JOIN homes ON homes.resident_id = tallies.resident_id
    LEFT JOIN chased ON chased.resident_id = tallies.resident_id
    ORDER BY residents.id
  `;
}

interface ReminderRow {
  id: string;
  billId: string;
  residentId: string;
  stage: string;
  status: SmsLogStatus;
  origin: SmsLogOrigin;
  sentAt: Date;
  type: BillType;
  billingPeriod: Date | null;
  notes: string | null;
  /** The days the bill was paid on, such as `2026-11-03,2026-11-09`. Only on bills a reminder reached. */
  paidOn: string | null;
}

/** The reminders sent about bills due from `windowFrom` on, and when those bills were paid. */
export async function fetchReminders(
  tenant: TenantQuerySource,
  filter: DelinquencyFilter,
): Promise<{ logs: ReminderLog[]; bills: RemindedBill[] }> {
  const rows = await queryReport<ReminderRow>(tenant, remindersSql(tenant.organizationId, filter));
  const bills = new Map<string, RemindedBill>();
  const logs = rows.map(({ type, billingPeriod, notes, paidOn, ...log }) => {
    if (paidOn && !bills.has(log.billId)) {
      bills.set(log.billId, { billId: log.billId, paidOn: paidOn.split(',').map((day) => new Date(day)) });
    }
    return { ...log, billLabel: billMemo(type, billingPeriod, notes) };
  });
  return { logs, bills: [...bills.values()] };
}

/** MATERIALIZED keeps Postgres from looking the payments up one bill at a time: see `collectedLinesSql`. */
export function remindersSql(organizationId: string, filter: DelinquencyFilter): Prisma.Sql {
  return Prisma.sql`
    WITH reminders AS MATERIALIZED (
      SELECT logs.id, logs.bill_id, logs.reminder_stage, logs.status, logs.origin, logs.created_at,
        b.resident_id, b.type, b.billing_period, b.notes
      FROM bills b
      JOIN sms_logs logs ON logs.bill_id = b.id AND logs.reminder_stage IS NOT NULL
      ${BILL_SOURCE_UNIT_JOIN_SQL}
      WHERE ${Prisma.join(
        [windowBillConditions(organizationId, filter), ...propertyConditionsSql(Prisma.sql`u.property_id`, filter)],
        ' AND ',
      )}
    ),
    answers AS (
      SELECT p.bill_id, string_agg(to_char(p.paid_on, 'YYYY-MM-DD'), ',') AS paid_on
      FROM payments p
      WHERE p.organization_id = ${organizationId}
        AND ${CONFIRMED_PAYMENT_SQL}
        AND p.bill_id IN (SELECT bill_id FROM reminders WHERE status = 'SENT')
      GROUP BY p.bill_id
    )
    SELECT
      reminders.id,
      reminders.bill_id AS "billId",
      reminders.resident_id AS "residentId",
      reminders.reminder_stage AS stage,
      reminders.status::text AS status,
      reminders.origin::text AS origin,
      reminders.created_at AS "sentAt",
      reminders.type::text AS type,
      reminders.billing_period AS "billingPeriod",
      reminders.notes,
      answers.paid_on AS "paidOn"
    FROM reminders
    LEFT JOIN answers ON answers.bill_id = reminders.bill_id
  `;
}

function windowBillConditions(organizationId: string, { windowFrom, residentId }: DelinquencyFilter): Prisma.Sql {
  const ofResident = residentId ? Prisma.sql`AND b.resident_id = ${residentId}` : Prisma.empty;
  return Prisma.sql`b.organization_id = ${organizationId} AND b.due_date >= ${dateSql(windowFrom)} AND b.status <> 'CANCELLED' ${ofResident}`;
}
