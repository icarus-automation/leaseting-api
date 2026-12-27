import { Prisma } from '@prisma/client';

import { manilaTimeSql } from '../../common/utils/sql.util';
import { TenantQuerySource } from '../../core/database/tenant-context';
import { ParkingStayWindow, paidExitConditionsSql } from '../parking-overview/parking-stay-sql.util';
import { PaidExitTally } from './parking-reports.util';
import { queryReport } from './report-query.util';

/**
 * Paid exits in the window, added up once per breakdown of the Parking Revenue report.
 * Oldest exit first, so the first tally of a shift names the terminal and attendant of its
 * first exit.
 */
export function fetchPaidExitTallies(
  tenant: TenantQuerySource,
  filter: Omit<ParkingStayWindow, 'organizationId'>,
): Promise<PaidExitTally[]> {
  return queryReport(tenant, paidExitTalliesSql({ ...filter, organizationId: tenant.organizationId }));
}

/**
 * One pass over the stays with one grouping set per breakdown. There is none for properties:
 * those rows come from the terminals. A shift is also split by terminal and attendant, because
 * its row is labelled by them.
 */
export function paidExitTalliesSql(filter: ParkingStayWindow): Prisma.Sql {
  return Prisma.sql`
    WITH exits AS (
      SELECT
        s.exit_at,
        (${manilaTimeSql(Prisma.sql`s.exit_at`)})::date AS day,
        s.terminal_id,
        s.exit_attendant_id,
        s.vehicle_type_id,
        s.rate_plan_name,
        s.pass_id IS NOT NULL AS on_pass,
        s.exit_shift_id,
        s.fee_amount,
        s.payment_method,
        s.billed_minutes,
        s.rate_plan_overridden
      FROM parking_sessions s
      WHERE ${paidExitConditionsSql(filter)}
    ),
    tallies AS (
      SELECT
        CASE
          WHEN GROUPING(day) = 0 THEN 'day'
          WHEN GROUPING(exit_shift_id) = 0 THEN 'shift'
          WHEN GROUPING(terminal_id) = 0 THEN 'terminal'
          WHEN GROUPING(exit_attendant_id) = 0 THEN 'attendant'
          WHEN GROUPING(vehicle_type_id) = 0 THEN 'vehicle-type'
          ELSE 'rate-plan'
        END AS breakdown,
        day, terminal_id, exit_attendant_id, vehicle_type_id, rate_plan_name, on_pass, exit_shift_id,
        MIN(exit_at) AS first_exit_at,
        COUNT(*)::int AS exits,
        COALESCE(SUM(fee_amount), 0) AS collected,
        COALESCE(SUM(fee_amount) FILTER (WHERE payment_method <> 'CASH'), 0) AS non_cash,
        COALESCE(SUM(billed_minutes), 0)::float8 AS billed_minutes,
        (COUNT(*) FILTER (WHERE rate_plan_overridden))::int AS overridden
      FROM exits
      GROUP BY GROUPING SETS (
        (day),
        (terminal_id),
        (exit_attendant_id),
        (vehicle_type_id),
        (rate_plan_name, on_pass),
        (exit_shift_id, terminal_id, exit_attendant_id)
      )
    )
    SELECT
      tallies.breakdown,
      to_char(tallies.day, 'YYYY-MM-DD') AS day,
      tallies.terminal_id AS "terminalId",
      terminals.name AS "terminalName",
      terminals.property_id AS "propertyId",
      properties.name AS "propertyName",
      tallies.exit_attendant_id AS "attendantId",
      attendants.name AS "attendantName",
      tallies.vehicle_type_id AS "vehicleTypeId",
      vehicle_types.name AS "vehicleTypeName",
      tallies.rate_plan_name AS "ratePlanName",
      tallies.on_pass AS "onPass",
      tallies.exit_shift_id AS "shiftId",
      shifts.opened_at AS "shiftOpenedAt",
      tallies.exits,
      tallies.collected,
      tallies.non_cash AS "nonCashCollected",
      tallies.billed_minutes AS "billedMinutes",
      tallies.overridden
    FROM tallies
    LEFT JOIN parking_terminals terminals ON terminals.id = tallies.terminal_id
    LEFT JOIN properties ON properties.id = terminals.property_id
    LEFT JOIN users attendants ON attendants.id = tallies.exit_attendant_id
    LEFT JOIN vehicle_types ON vehicle_types.id = tallies.vehicle_type_id
    LEFT JOIN parking_shifts shifts ON shifts.id = tallies.exit_shift_id
    ORDER BY tallies.first_exit_at
  `;
}
