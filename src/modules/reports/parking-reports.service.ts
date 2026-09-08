import { BadRequestException, Injectable } from '@nestjs/common';
import { ParkingSessionStatus, ParkingShiftStatus, Prisma } from '@prisma/client';

import { dateOnlyToday, manilaDayRange } from '../../common/utils/date.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ParkingReportQueryDTO } from './dto/parking-report-query.dto';
import {
  DeclaredShift,
  PaidExit,
  ParkingRevenueReport,
  ParkingVoidReport,
  ShiftCashVarianceReport,
  VoidedSession,
  buildParkingRevenueReport,
  buildParkingVoidReport,
  buildShiftCashVarianceReport,
} from './parking-reports.util';
import { toDateOnly } from './report-format.util';

const ZERO = new Prisma.Decimal(0);

/**
 * The historical read of the gate: what was collected, what each till came to,
 * and what was struck off.
 *
 * Deliberately the other half of Parking Overview rather than a second copy of
 * it. The Overview answers "what is happening now" and carries the two actions
 * an admin can take. These three answer "what happened over a period", are
 * read-only, export, and print. Nothing here can void a stay or confirm a
 * till, and there is no endpoint for it to call if someone tried.
 *
 * Everything is dated by the moment it actually happened: an exit by when the
 * money was taken, a till by when the guard declared it, a void by when it was
 * struck. Windows are whole Manila days, because that is the clock the gate and
 * its reader are both on.
 */
@Injectable()
export class ParkingReportsService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  /**
   * Cash collected at the barrier, sliced six ways from one set of exits.
   *
   * Only PAID rows count. An open stay has no fee yet and a void never had
   * one, so neither is revenue and neither appears. The takings on this page
   * are money that is sitting in a till somewhere.
   */
  async getRevenue(query: ParkingReportQueryDTO): Promise<ParkingRevenueReport> {
    const window = resolveWindow(query);
    const { start, end } = manilaDayRange(window.from, window.to);

    const sessions = await this.tenantPrisma.client.parkingSession.findMany({
      where: {
        status: ParkingSessionStatus.PAID,
        exitAt: { gte: start, lt: end },
        ...terminalScope(query),
      },
      select: {
        id: true,
        exitAt: true,
        billedMinutes: true,
        feeAmount: true,
        ratePlanName: true,
        exitShiftId: true,
        exitShift: { select: { openedAt: true } },
        exitAttendant: { select: { id: true, name: true } },
        vehicleType: { select: { id: true, name: true } },
        terminal: {
          select: { id: true, name: true, propertyId: true, property: { select: { name: true } } },
        },
      },
      orderBy: { exitAt: 'asc' },
    });

    return buildParkingRevenueReport(sessions.map(toPaidExit), window);
  }

  /**
   * Expected against declared, per till.
   *
   * Only shifts that have been declared appear. An open shift has no figure a
   * guard has stood behind, and pricing one live would put a number on this
   * page that changes every time it is refreshed. That running total is the
   * Overview's job, and a report that moves under the reader is not a report.
   */
  async getShiftCashVariance(query: ParkingReportQueryDTO): Promise<ShiftCashVarianceReport> {
    const window = resolveWindow(query);
    const { start, end } = manilaDayRange(window.from, window.to);

    const shifts = await this.tenantPrisma.client.parkingShift.findMany({
      where: {
        status: { in: [ParkingShiftStatus.DECLARED, ParkingShiftStatus.CONFIRMED] },
        declaredAt: { gte: start, lt: end },
        ...terminalScope(query),
      },
      select: {
        id: true,
        status: true,
        openedAt: true,
        declaredAt: true,
        confirmedAt: true,
        expectedCash: true,
        declaredCash: true,
        note: true,
        attendant: { select: { id: true, name: true } },
        confirmedBy: { select: { name: true } },
        terminal: {
          select: { id: true, name: true, propertyId: true, property: { select: { name: true } } },
        },
        // The exits that built `expectedCash`. Counted rather than summed: the
        // amount is already snapshotted on the shift, and re-summing it here
        // would invite the two figures to disagree.
        _count: { select: { exits: { where: { status: ParkingSessionStatus.PAID } } } },
      },
      orderBy: { declaredAt: 'desc' },
    });

    return buildShiftCashVarianceReport(shifts.map(toDeclaredShift), window);
  }

  /**
   * Stays struck off the floor, with the reason and the person who decided it.
   *
   * A void is only ever an open stay, so there is no fee to report and none is
   * invented. What this page is for is the pattern: the same gate, the same
   * actor, or the same reason turning up repeatedly is the signal.
   */
  async getVoids(query: ParkingReportQueryDTO): Promise<ParkingVoidReport> {
    const window = resolveWindow(query);
    const { start, end } = manilaDayRange(window.from, window.to);

    const sessions = await this.tenantPrisma.client.parkingSession.findMany({
      where: {
        status: ParkingSessionStatus.VOID,
        voidedAt: { gte: start, lt: end },
        ...terminalScope(query),
      },
      select: {
        id: true,
        ticketCode: true,
        plateNumber: true,
        entryAt: true,
        voidedAt: true,
        voidedReason: true,
        entryAttendant: { select: { name: true } },
        voidedBy: { select: { id: true, name: true } },
        vehicleType: { select: { name: true } },
        terminal: {
          select: { id: true, name: true, propertyId: true, property: { select: { name: true } } },
        },
      },
      orderBy: { voidedAt: 'desc' },
    });

    return buildParkingVoidReport(sessions.flatMap(toVoidedSession), window);
  }
}

/**
 * Property and terminal both narrow through the terminal relation, because a
 * terminal is what binds a stay or a till to a property. The same rule the
 * Overview uses, so the two surfaces agree about what "Brickstone" contains.
 */
function terminalScope(query: ParkingReportQueryDTO): {
  terminalId?: string;
  terminal?: { propertyId: string };
} {
  return {
    ...(query.terminalId && { terminalId: query.terminalId }),
    ...(query.propertyId && { terminal: { propertyId: query.propertyId } }),
  };
}

/**
 * Defaults to the current month to date, matching the other period reports.
 *
 * A backwards range is refused rather than silently swapped: a report headed
 * with a window nobody asked for is one whose figures cannot be checked.
 */
function resolveWindow(query: ParkingReportQueryDTO): { from: string; to: string } {
  const today = dateOnlyToday();
  const from =
    query.from ?? toDateOnly(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)));
  const to = query.to ?? toDateOnly(today);

  if (from > to) {
    throw new BadRequestException('The start of the range must fall on or before its end');
  }
  return { from, to };
}

interface SessionRelations {
  terminal: { id: string; name: string; propertyId: string; property: { name: string } };
}

function toPaidExit(
  session: SessionRelations & {
    id: string;
    exitAt: Date | null;
    billedMinutes: number | null;
    feeAmount: Prisma.Decimal | null;
    ratePlanName: string | null;
    exitShiftId: string | null;
    exitShift: { openedAt: Date } | null;
    exitAttendant: { id: string; name: string } | null;
    vehicleType: { id: string; name: string };
  },
): PaidExit {
  return {
    id: session.id,
    // A PAID row always carries these three; the columns are nullable only
    // because they are empty while a stay is still open.
    exitAt: session.exitAt ?? new Date(0),
    billedMinutes: session.billedMinutes ?? 0,
    feeAmount: session.feeAmount ?? ZERO,
    propertyId: session.terminal.propertyId,
    propertyName: session.terminal.property.name,
    terminalId: session.terminal.id,
    terminalName: session.terminal.name,
    vehicleTypeId: session.vehicleType.id,
    vehicleTypeName: session.vehicleType.name,
    attendantId: session.exitAttendant?.id ?? null,
    attendantName: session.exitAttendant?.name ?? null,
    shiftId: session.exitShiftId,
    shiftOpenedAt: session.exitShift?.openedAt ?? null,
    ratePlanName: session.ratePlanName,
  };
}

function toDeclaredShift(
  shift: {
    id: string;
    status: ParkingShiftStatus;
    openedAt: Date;
    declaredAt: Date | null;
    confirmedAt: Date | null;
    expectedCash: Prisma.Decimal | null;
    declaredCash: Prisma.Decimal | null;
    note: string | null;
    attendant: { id: string; name: string };
    confirmedBy: { name: string } | null;
    _count: { exits: number };
  } & SessionRelations,
): DeclaredShift {
  return {
    id: shift.id,
    status: shift.status,
    openedAt: shift.openedAt,
    // Both are written in the same transaction as the DECLARED status, and the
    // query only asks for declared shifts, so neither can be absent here.
    declaredAt: shift.declaredAt ?? shift.openedAt,
    confirmedAt: shift.confirmedAt,
    confirmedByName: shift.confirmedBy?.name ?? null,
    expectedCash: shift.expectedCash ?? ZERO,
    declaredCash: shift.declaredCash ?? ZERO,
    note: shift.note,
    propertyId: shift.terminal.propertyId,
    propertyName: shift.terminal.property.name,
    terminalId: shift.terminal.id,
    terminalName: shift.terminal.name,
    attendantId: shift.attendant.id,
    attendantName: shift.attendant.name,
    paidExits: shift._count.exits,
  };
}

/**
 * Returns zero or one row, so a void with no `voidedAt` drops out instead of
 * being dated to the epoch. The column is nullable for stays that were never
 * voided, and the query already excludes those; this is the belt to that
 * braces, and a void with no timestamp does not belong on a dated report.
 */
function toVoidedSession(
  session: {
    id: string;
    ticketCode: string;
    plateNumber: string;
    entryAt: Date;
    voidedAt: Date | null;
    voidedReason: string | null;
    entryAttendant: { name: string };
    voidedBy: { id: string; name: string } | null;
    vehicleType: { name: string };
  } & SessionRelations,
): VoidedSession[] {
  if (!session.voidedAt) return [];
  return [
    {
      id: session.id,
      ticketCode: session.ticketCode,
      plateNumber: session.plateNumber,
      entryAt: session.entryAt,
      voidedAt: session.voidedAt,
      reason: session.voidedReason,
      propertyId: session.terminal.propertyId,
      propertyName: session.terminal.property.name,
      terminalId: session.terminal.id,
      terminalName: session.terminal.name,
      vehicleTypeName: session.vehicleType.name,
      entryAttendantName: session.entryAttendant.name,
      voidedById: session.voidedBy?.id ?? null,
      voidedByName: session.voidedBy?.name ?? null,
    },
  ];
}
