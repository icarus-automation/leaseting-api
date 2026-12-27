import { Injectable } from '@nestjs/common';
import { ParkingSessionStatus, ParkingShiftStatus, Prisma } from '@prisma/client';

import { manilaDayRange } from '../../common/utils/date.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { shiftNonCashWhere } from '../parking-operations/shift-cash.util';
import { ParkingReportQueryDTO } from './dto/parking-report-query.dto';
import { ParkingPassReportsService } from './parking-pass-reports.service';
import { resolveParkingReportWindow as resolveWindow } from './parking-report-window';
import {
  DeclaredShift,
  ParkingRevenueReport,
  ParkingVoidReport,
  ShiftCashVarianceReport,
  VoidedSession,
  buildParkingRevenueReport,
  buildParkingVoidReport,
  buildShiftCashVarianceReport,
} from './parking-reports.util';
import { fetchPaidExitTallies } from './parking-revenue.query';

const ZERO = new Prisma.Decimal(0);

@Injectable()
export class ParkingReportsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly passReports: ParkingPassReportsService,
  ) {}

  async getRevenue(query: ParkingReportQueryDTO): Promise<ParkingRevenueReport> {
    const window = resolveWindow(query);
    const { start, end } = manilaDayRange(window.from, window.to);
    const scope = await this.propertyScope.assertParkingFilter(query);

    const [tallies, passMoney] = await Promise.all([
      fetchPaidExitTallies(this.tenantPrisma, {
        start,
        end,
        terminalId: query.terminalId,
        propertyId: query.propertyId,
        scopePropertyIds: scope.propertyIds,
      }),
      this.passReports.getPassMoneyTotals(scope, query, start, end),
    ]);

    return buildParkingRevenueReport(tallies, window, passMoney);
  }

  async getShiftCashVariance(query: ParkingReportQueryDTO): Promise<ShiftCashVarianceReport> {
    const window = resolveWindow(query);
    const { start, end } = manilaDayRange(window.from, window.to);

    const scope = await this.propertyScope.assertParkingFilter(query);
    const shifts = await this.tenantPrisma.client.parkingShift.findMany({
      where: scope.parkingShiftWhere({
        status: { in: [ParkingShiftStatus.DECLARED, ParkingShiftStatus.CONFIRMED] },
        declaredAt: { gte: start, lt: end },
        ...terminalScope(query),
      }),
      select: {
        id: true,
        status: true,
        openedAt: true,
        declaredAt: true,
        confirmedAt: true,
        expectedCash: true,
        declaredCash: true,
        receivedCash: true,
        verifyNote: true,
        note: true,
        attendant: { select: { id: true, name: true } },
        confirmedBy: { select: { name: true } },
        terminal: {
          select: { id: true, name: true, propertyId: true, property: { select: { name: true } } },
        },
        _count: { select: { exits: { where: { status: ParkingSessionStatus.PAID } } } },
      },
      orderBy: { declaredAt: 'desc' },
    });

    const nonCash = await this.nonCashByShift(shifts.map((shift) => shift.id));
    return buildShiftCashVarianceReport(
      shifts.map((shift) => toDeclaredShift(shift, nonCash.get(shift.id) ?? ZERO)),
      window,
    );
  }

  /** Each shift's exits paid through a payment destination, which its drawer never held. */
  private async nonCashByShift(shiftIds: string[]): Promise<Map<string, Prisma.Decimal>> {
    if (shiftIds.length === 0) return new Map();
    const grouped = await this.tenantPrisma.client.parkingSession.groupBy({
      by: ['exitShiftId'],
      where: shiftNonCashWhere(shiftIds),
      _sum: { feeAmount: true },
    });
    return new Map(
      grouped.flatMap((row) => (row.exitShiftId ? [[row.exitShiftId, row._sum.feeAmount ?? ZERO] as const] : [])),
    );
  }

  async getVoids(query: ParkingReportQueryDTO): Promise<ParkingVoidReport> {
    const window = resolveWindow(query);
    const { start, end } = manilaDayRange(window.from, window.to);

    const scope = await this.propertyScope.assertParkingFilter(query);
    const sessions = await this.tenantPrisma.client.parkingSession.findMany({
      where: scope.parkingSessionWhere({
        status: ParkingSessionStatus.VOID,
        voidedAt: { gte: start, lt: end },
        ...terminalScope(query),
      }),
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

function terminalScope(query: ParkingReportQueryDTO): {
  terminalId?: string;
  terminal?: { propertyId: string };
} {
  return {
    ...(query.terminalId && { terminalId: query.terminalId }),
    ...(query.propertyId && { terminal: { propertyId: query.propertyId } }),
  };
}

interface SessionRelations {
  terminal: { id: string; name: string; propertyId: string; property: { name: string } };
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
    receivedCash: Prisma.Decimal | null;
    verifyNote: string | null;
    note: string | null;
    attendant: { id: string; name: string };
    confirmedBy: { name: string } | null;
    _count: { exits: number };
  } & SessionRelations,
  nonCashCollected: Prisma.Decimal,
): DeclaredShift {
  return {
    id: shift.id,
    status: shift.status,
    openedAt: shift.openedAt,
    declaredAt: shift.declaredAt ?? shift.openedAt,
    confirmedAt: shift.confirmedAt,
    confirmedByName: shift.confirmedBy?.name ?? null,
    expectedCash: shift.expectedCash ?? ZERO,
    declaredCash: shift.declaredCash ?? ZERO,
    receivedCash: shift.receivedCash,
    verifyNote: shift.verifyNote,
    nonCashCollected,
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
