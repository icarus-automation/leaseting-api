import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ParkingSessionStatus, ParkingShiftStatus, Prisma } from '@prisma/client';

import { claimExclusiveUpdate } from '../../common/utils/claim-exclusive-update.util';
import { manilaDateOnly, manilaDayRange, manilaDayStart } from '../../common/utils/date.util';
import { PropertyScope } from '../../core/auth/property-scope';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import {
  SHIFT_PASS_PAYMENT_SELECT,
  shiftCashBreakdown,
  shiftPassPaymentsWhere,
  sumPassCashByShift,
} from '../parking-operations/shift-cash.util';
import {
  FilterParkingOverviewSessionsDTO,
  PARKING_OVERVIEW_DEFAULT_LIMIT,
  ParkingOverviewView,
} from './dto/filter-parking-overview-sessions.dto';
import { FilterParkingOverviewShiftsDTO } from './dto/filter-parking-overview-shifts.dto';
import { FilterParkingRevenueTrendsDTO } from './dto/filter-parking-revenue-trends.dto';
import { ParkingOverviewScopeDTO } from './dto/parking-overview-scope.dto';
import { VoidParkingSessionDTO } from './dto/void-parking-session.dto';
import {
  ParkingRevenueTrendEvent,
  ParkingRevenueTrends,
  buildParkingRevenueTrends,
  collectedSessionFee,
  resolveParkingRevenueTrendWindow,
} from './parking-revenue-trends.util';

export interface ParkingOverviewSessionResponse {
  id: string;
  ticketCode: string;
  plateNumber: string;
  status: ParkingSessionStatus;
  entryAt: Date;
  exitAt: Date | null;
  terminalId: string;
  terminalName: string;
  propertyId: string;
  propertyName: string;
  vehicleTypeId: string;
  vehicleTypeName: string;
  ratePlanName: string | null;
  billedMinutes: number | null;
  feeAmount: string | null;
  amountTendered: string | null;
  changeGiven: string | null;
  entryAttendantId: string;
  entryAttendantName: string;
  exitAttendantId: string | null;
  exitAttendantName: string | null;
  voidedAt: Date | null;
  voidedReason: string | null;
  voidedById: string | null;
  voidedByName: string | null;
  /** Set on a monthly pass stay. */
  passId: string | null;
}

export interface ParkingOverviewShiftResponse {
  id: string;
  status: ParkingShiftStatus;
  openedAt: Date;
  declaredAt: Date | null;
  confirmedAt: Date | null;
  expectedCash: string;
  declaredCash: string | null;
  variance: string | null;
  note: string | null;
  terminalId: string;
  terminalName: string;
  propertyId: string;
  propertyName: string;
  attendantId: string;
  attendantName: string;
  confirmedById: string | null;
  confirmedByName: string | null;
}

export interface ParkingOverviewSummary {
  inParkCount: number;
  openShiftCount: number;
  shiftsPendingConfirm: number;
  paidExitsToday: number;
  voidsToday: number;
  collectedToday: string;
}

const sessionInclude = {
  terminal: { select: { id: true, name: true, propertyId: true, property: { select: { name: true } } } },
  vehicleType: { select: { id: true, name: true } },
  entryAttendant: { select: { id: true, name: true } },
  exitAttendant: { select: { id: true, name: true } },
  voidedBy: { select: { id: true, name: true } },
} as const;

type SessionWithContext = Prisma.ParkingSessionGetPayload<{ include: typeof sessionInclude }>;

const shiftInclude = {
  terminal: { select: { id: true, name: true, propertyId: true, property: { select: { name: true } } } },
  attendant: { select: { id: true, name: true } },
  confirmedBy: { select: { id: true, name: true } },
} as const;

type ShiftWithContext = Prisma.ParkingShiftGetPayload<{ include: typeof shiftInclude }>;

const ZERO = new Prisma.Decimal(0);

@Injectable()
export class ParkingOverviewService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async getSessions(
    query: FilterParkingOverviewSessionsDTO,
  ): Promise<ParkingOverviewSessionResponse[]> {
    const inPark = (query.view ?? ParkingOverviewView.IN_PARK) === ParkingOverviewView.IN_PARK;
    const plate = query.plate?.trim();
    const scope = await this.propertyScope.assertParkingFilter(query);

    const sessions = await this.tenantPrisma.client.parkingSession.findMany({
      where: scope.parkingSessionWhere({
        status: inPark
          ? ParkingSessionStatus.OPEN
          : { in: [ParkingSessionStatus.PAID, ParkingSessionStatus.VOID] },
        ...this.terminalScope(query),
        ...(plate && { plateNumber: { contains: plate, mode: 'insensitive' } }),
      }),
      include: sessionInclude,
      orderBy: inPark ? { entryAt: 'asc' } : { updatedAt: 'desc' },
      take: query.limit ?? PARKING_OVERVIEW_DEFAULT_LIMIT,
    });
    return sessions.map(toSessionResponse);
  }

  async voidSession(
    id: string,
    body: VoidParkingSessionDTO,
    staffUserId: string,
  ): Promise<ParkingOverviewSessionResponse> {
    const session = await this.tenantPrisma.client.parkingSession.findFirst({
      where: { id },
      select: { id: true, status: true, terminal: { select: { propertyId: true } } },
    });
    if (!session) throw new NotFoundException('Parking session not found');
    await this.propertyScope.assertProperty(session.terminal.propertyId);
    assertVoidable(session.status);

    await claimExclusiveUpdate(
      this.tenantPrisma.client.parkingSession.updateMany({
        where: { id, status: ParkingSessionStatus.OPEN },
        data: {
          status: ParkingSessionStatus.VOID,
          voidedAt: new Date(),
          voidedReason: body.reason.trim(),
          voidedById: staffUserId,
        },
      }),
      'This stay was paid or voided at the gate just now. Reload.',
    );

    const voided = await this.tenantPrisma.client.parkingSession.findFirstOrThrow({
      where: { id },
      include: sessionInclude,
    });
    return toSessionResponse(voided);
  }

  async getShifts(
    query: FilterParkingOverviewShiftsDTO,
  ): Promise<ParkingOverviewShiftResponse[]> {
    const status = query.status ?? ParkingShiftStatus.DECLARED;
    const scope = await this.propertyScope.assertParkingFilter(query);

    const shifts = await this.tenantPrisma.client.parkingShift.findMany({
      where: scope.parkingShiftWhere({ status, ...this.terminalScope(query) }),
      include: shiftInclude,
      orderBy:
        status === ParkingShiftStatus.DECLARED ? { declaredAt: 'asc' } : { openedAt: 'desc' },
      take: query.limit ?? PARKING_OVERVIEW_DEFAULT_LIMIT,
    });

    const running = await this.runningCashByShift(shifts);
    return shifts.map((shift) => toShiftResponse(shift, running.get(shift.id) ?? ZERO));
  }

  async confirmShift(id: string, staffUserId: string): Promise<ParkingOverviewShiftResponse> {
    const shift = await this.tenantPrisma.client.parkingShift.findFirst({
      where: { id },
      select: { id: true, status: true, terminal: { select: { propertyId: true } } },
    });
    if (!shift) throw new NotFoundException('Shift not found');
    await this.propertyScope.assertProperty(shift.terminal.propertyId);
    assertConfirmable(shift.status);

    await claimExclusiveUpdate(
      this.tenantPrisma.client.parkingShift.updateMany({
        where: { id, status: ParkingShiftStatus.DECLARED },
        data: {
          status: ParkingShiftStatus.CONFIRMED,
          confirmedAt: new Date(),
          confirmedById: staffUserId,
        },
      }),
      'This shift was already confirmed.',
    );

    const confirmed = await this.tenantPrisma.client.parkingShift.findFirstOrThrow({
      where: { id },
      include: shiftInclude,
    });
    return toShiftResponse(confirmed, ZERO);
  }

  async getSummary(query: ParkingOverviewScopeDTO): Promise<ParkingOverviewSummary> {
    const filter = this.terminalScope(query);
    const scope: PropertyScope = await this.propertyScope.assertParkingFilter(query);
    const since = manilaDayStart();

    const [inParkCount, openShiftCount, shiftsPendingConfirm, paidToday, voidsToday] =
      await Promise.all([
        this.tenantPrisma.client.parkingSession.count({
          where: scope.parkingSessionWhere({ status: ParkingSessionStatus.OPEN, ...filter }),
        }),
        this.tenantPrisma.client.parkingShift.count({
          where: scope.parkingShiftWhere({ status: ParkingShiftStatus.OPEN, ...filter }),
        }),
        this.tenantPrisma.client.parkingShift.count({
          where: scope.parkingShiftWhere({ status: ParkingShiftStatus.DECLARED, ...filter }),
        }),
        this.tenantPrisma.client.parkingSession.aggregate({
          where: scope.parkingSessionWhere({ status: ParkingSessionStatus.PAID, exitAt: { gte: since }, ...filter }),
          _count: { _all: true },
          _sum: { feeAmount: true },
        }),
        this.tenantPrisma.client.parkingSession.count({
          where: scope.parkingSessionWhere({ status: ParkingSessionStatus.VOID, voidedAt: { gte: since }, ...filter }),
        }),
      ]);

    return {
      inParkCount,
      openShiftCount,
      shiftsPendingConfirm,
      paidExitsToday: paidToday._count._all,
      voidsToday,
      collectedToday: (paidToday._sum.feeAmount ?? ZERO).toFixed(2),
    };
  }

  /**
   * Paid exit fees plus pass sales, less pass refunds, per Manila day, week, or month.
   * Open and voided stays are not revenue. A pass-covered exit contributes its gate
   * fee only; the sale is the pass payment, dated when it was recorded.
   */
  async getRevenueTrends(query: FilterParkingRevenueTrendsDTO): Promise<ParkingRevenueTrends> {
    const window = resolveParkingRevenueTrendWindow(query, manilaDateOnly(new Date()));
    const { start, end } = manilaDayRange(window.from, window.to);
    const scope = await this.propertyScope.assertParkingFilter(query);
    const paymentWhere: Prisma.ParkingPassPaymentWhereInput = {
      pass: scope.parkingPassWhere(query.propertyId ? { propertyId: query.propertyId } : {}),
      ...(query.terminalId && { shift: { terminalId: query.terminalId } }),
    };

    const [sessions, payments, refunds] = await Promise.all([
      this.tenantPrisma.client.parkingSession.findMany({
        where: scope.parkingSessionWhere({
          status: ParkingSessionStatus.PAID,
          exitAt: { gte: start, lt: end },
          ...this.terminalScope(query),
        }),
        select: { status: true, exitAt: true, feeAmount: true },
      }),
      this.tenantPrisma.client.parkingPassPayment.findMany({
        where: { AND: [paymentWhere, { createdAt: { gte: start, lt: end } }] },
        select: { createdAt: true, amount: true },
      }),
      this.tenantPrisma.client.parkingPassRefund.findMany({
        where: { createdAt: { gte: start, lt: end }, payment: paymentWhere },
        select: { createdAt: true, amount: true },
      }),
    ]);

    const events: ParkingRevenueTrendEvent[] = [];
    for (const stay of sessions) {
      const amount = collectedSessionFee(stay);
      if (amount === null || stay.exitAt === null) continue;
      events.push({ at: stay.exitAt, amount, source: 'session' });
    }
    for (const payment of payments) {
      events.push({ at: payment.createdAt, amount: payment.amount, source: 'pass' });
    }
    for (const refund of refunds) {
      events.push({ at: refund.createdAt, amount: refund.amount.negated(), source: 'pass' });
    }
    return buildParkingRevenueTrends(events, window);
  }

  private terminalScope(query: ParkingOverviewScopeDTO): {
    terminalId?: string;
    terminal?: { propertyId: string };
  } {
    return {
      ...(query.terminalId && { terminalId: query.terminalId }),
      ...(query.propertyId && { terminal: { propertyId: query.propertyId } }),
    };
  }

  /** Live expected cash for open shifts: gate fees plus cash pass payments, less their refunds. */
  private async runningCashByShift(
    shifts: { id: string; status: ParkingShiftStatus }[],
  ): Promise<Map<string, Prisma.Decimal>> {
    const open = shifts.filter((shift) => shift.status === ParkingShiftStatus.OPEN);
    if (open.length === 0) return new Map();
    const openIds = open.map((shift) => shift.id);

    const [grouped, passPayments] = await Promise.all([
      this.tenantPrisma.client.parkingSession.groupBy({
        by: ['exitShiftId'],
        where: { exitShiftId: { in: openIds }, status: ParkingSessionStatus.PAID },
        _sum: { feeAmount: true },
      }),
      this.tenantPrisma.client.parkingPassPayment.findMany({
        where: shiftPassPaymentsWhere(openIds),
        select: SHIFT_PASS_PAYMENT_SELECT,
      }),
    ]);
    const gateByShift = new Map(
      grouped.flatMap((row) => (row.exitShiftId ? [[row.exitShiftId, row._sum.feeAmount] as const] : [])),
    );
    const passByShift = sumPassCashByShift(
      passPayments,
      open.map((shift) => ({ id: shift.id, declaredAt: null })),
    );
    return new Map(
      openIds.map((id) => [id, shiftCashBreakdown(gateByShift.get(id) ?? null, passByShift.get(id)).expectedCash]),
    );
  }
}

function assertVoidable(status: ParkingSessionStatus): void {
  if (status === ParkingSessionStatus.PAID) {
    throw new ConflictException(
      'A collected exit cannot be voided. Correct the cash on the shift instead.',
    );
  }
  if (status === ParkingSessionStatus.VOID) {
    throw new ConflictException('This stay was already voided.');
  }
}

function assertConfirmable(status: ParkingShiftStatus): void {
  if (status === ParkingShiftStatus.OPEN) {
    throw new ConflictException(
      'This shift is still open. The attendant declares the cash on the terminal first.',
    );
  }
  if (status === ParkingShiftStatus.CONFIRMED) {
    throw new ConflictException('This shift was already confirmed.');
  }
}

function toSessionResponse(session: SessionWithContext): ParkingOverviewSessionResponse {
  return {
    id: session.id,
    ticketCode: session.ticketCode,
    plateNumber: session.plateNumber,
    status: session.status,
    entryAt: session.entryAt,
    exitAt: session.exitAt,
    terminalId: session.terminal.id,
    terminalName: session.terminal.name,
    propertyId: session.terminal.propertyId,
    propertyName: session.terminal.property.name,
    vehicleTypeId: session.vehicleType.id,
    vehicleTypeName: session.vehicleType.name,
    ratePlanName: session.ratePlanName,
    billedMinutes: session.billedMinutes,
    feeAmount: session.feeAmount?.toFixed(2) ?? null,
    amountTendered: session.amountTendered?.toFixed(2) ?? null,
    changeGiven: session.changeGiven?.toFixed(2) ?? null,
    entryAttendantId: session.entryAttendant.id,
    entryAttendantName: session.entryAttendant.name,
    exitAttendantId: session.exitAttendant?.id ?? null,
    exitAttendantName: session.exitAttendant?.name ?? null,
    voidedAt: session.voidedAt,
    voidedReason: session.voidedReason,
    voidedById: session.voidedBy?.id ?? null,
    voidedByName: session.voidedBy?.name ?? null,
    passId: session.passId,
  };
}

function toShiftResponse(
  shift: ShiftWithContext,
  runningCash: Prisma.Decimal,
): ParkingOverviewShiftResponse {
  const expected = shift.expectedCash ?? runningCash;
  return {
    id: shift.id,
    status: shift.status,
    openedAt: shift.openedAt,
    declaredAt: shift.declaredAt,
    confirmedAt: shift.confirmedAt,
    expectedCash: expected.toFixed(2),
    declaredCash: shift.declaredCash?.toFixed(2) ?? null,
    variance: shift.declaredCash === null ? null : shift.declaredCash.minus(expected).toFixed(2),
    note: shift.note,
    terminalId: shift.terminal.id,
    terminalName: shift.terminal.name,
    propertyId: shift.terminal.propertyId,
    propertyName: shift.terminal.property.name,
    attendantId: shift.attendant.id,
    attendantName: shift.attendant.name,
    confirmedById: shift.confirmedBy?.id ?? null,
    confirmedByName: shift.confirmedBy?.name ?? null,
  };
}
