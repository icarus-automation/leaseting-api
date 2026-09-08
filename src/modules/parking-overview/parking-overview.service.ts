import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ParkingSessionStatus, ParkingShiftStatus, Prisma } from '@prisma/client';

import { manilaDayStart } from '../../common/utils/date.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import {
  FilterParkingOverviewSessionsDTO,
  PARKING_OVERVIEW_DEFAULT_LIMIT,
  ParkingOverviewView,
} from './dto/filter-parking-overview-sessions.dto';
import { FilterParkingOverviewShiftsDTO } from './dto/filter-parking-overview-shifts.dto';
import { ParkingOverviewScopeDTO } from './dto/parking-overview-scope.dto';
import { VoidParkingSessionDTO } from './dto/void-parking-session.dto';

/**
 * A stay as staff see it.
 *
 * Deliberately not the handheld's `ParkingSessionResponse`. The terminal is
 * given the minimum it needs to work one gate; the web client is looking across
 * properties at rows other people wrote, so it gets the property, the names
 * behind every user id, and the void audit. Keeping the two shapes apart means
 * a column the Overview wants never has to be bolted onto the contract a
 * shipped Android build parses.
 */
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
  /** Prisma Decimal serialises as a string. Null while the stay is open. */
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
}

export interface ParkingOverviewShiftResponse {
  id: string;
  status: ParkingShiftStatus;
  openedAt: Date;
  declaredAt: Date | null;
  confirmedAt: Date | null;
  /** Snapshotted at declaration; computed live while the shift is still OPEN. */
  expectedCash: string;
  declaredCash: string | null;
  /** Declared minus expected. Negative is short, positive is over. */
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

/** The header tiles: what the floor looks like right now, and today's take. */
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

/**
 * The admin side of parking: watch the floor, void a wrong entry, sign off a
 * guard's cash.
 *
 * What is missing here is the point. There is no entry and no exit: those
 * happen at the gate, on the handheld, by the guard who is standing there. The
 * web client cannot open a stay it did not witness or collect money it is not
 * holding, so it is not given the ability to try.
 */
@Injectable()
export class ParkingOverviewService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async getSessions(
    query: FilterParkingOverviewSessionsDTO,
  ): Promise<ParkingOverviewSessionResponse[]> {
    const inPark = (query.view ?? ParkingOverviewView.IN_PARK) === ParkingOverviewView.IN_PARK;
    const plate = query.plate?.trim();

    const sessions = await this.tenantPrisma.client.parkingSession.findMany({
      where: {
        status: inPark
          ? ParkingSessionStatus.OPEN
          : { in: [ParkingSessionStatus.PAID, ParkingSessionStatus.VOID] },
        ...this.terminalScope(query),
        ...(plate && { plateNumber: { contains: plate, mode: 'insensitive' } }),
      },
      include: sessionInclude,
      // Open stays oldest first; ended ones newest first. `updatedAt` rather
      // than `exitAt` on the activity side because a void leaves `exitAt` null,
      // and ordering on it would bury every void at the bottom of the log.
      orderBy: inPark ? { entryAt: 'asc' } : { updatedAt: 'desc' },
      take: query.limit ?? PARKING_OVERVIEW_DEFAULT_LIMIT,
    });
    return sessions.map(toSessionResponse);
  }

  /**
   * Strikes an open stay off the floor.
   *
   * Open only, and that is a product rule rather than a technical one: a
   * collected exit is money that changed hands, and unwinding it in the web
   * client would put the ledger and the till out of step with nobody at the
   * gate any the wiser. The original row is kept whole: status, reason, actor
   * and time are added beside it, nothing is overwritten or deleted.
   */
  async voidSession(
    id: string,
    body: VoidParkingSessionDTO,
    staffUserId: string,
  ): Promise<ParkingOverviewSessionResponse> {
    const session = await this.tenantPrisma.client.parkingSession.findFirst({
      where: { id },
      select: { id: true, status: true },
    });
    if (!session) throw new NotFoundException('Parking session not found');
    assertVoidable(session.status);

    // Conditional update: a guard can be collecting at the barrier while this
    // request is in flight. Whichever lands first wins, and the loser is told
    // what happened rather than silently overwriting a paid exit.
    const claimed = await this.tenantPrisma.client.parkingSession.updateMany({
      where: { id, status: ParkingSessionStatus.OPEN },
      data: {
        status: ParkingSessionStatus.VOID,
        voidedAt: new Date(),
        voidedReason: body.reason.trim(),
        voidedById: staffUserId,
      },
    });
    if (claimed.count === 0) {
      throw new ConflictException('This stay was paid or voided at the gate just now. Reload.');
    }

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

    const shifts = await this.tenantPrisma.client.parkingShift.findMany({
      where: { status, ...this.terminalScope(query) },
      include: shiftInclude,
      // Declared shifts queue oldest first, because a till waiting since this
      // morning is the one to sign off next. Everything else reads newest first.
      orderBy:
        status === ParkingShiftStatus.DECLARED ? { declaredAt: 'asc' } : { openedAt: 'desc' },
      take: query.limit ?? PARKING_OVERVIEW_DEFAULT_LIMIT,
    });

    const running = await this.runningCashByShift(shifts);
    return shifts.map((shift) => toShiftResponse(shift, running.get(shift.id) ?? ZERO));
  }

  /**
   * Signs off a declared shift.
   *
   * The admin is agreeing with what the guard handed over, variance and all.
   * Confirming adjusts neither figure. `expectedCash` was snapshotted
   * when the guard declared, so a plan repriced since then cannot move the
   * number anyone is being held to.
   */
  async confirmShift(id: string, staffUserId: string): Promise<ParkingOverviewShiftResponse> {
    const shift = await this.tenantPrisma.client.parkingShift.findFirst({
      where: { id },
      select: { id: true, status: true },
    });
    if (!shift) throw new NotFoundException('Shift not found');
    assertConfirmable(shift.status);

    const claimed = await this.tenantPrisma.client.parkingShift.updateMany({
      where: { id, status: ParkingShiftStatus.DECLARED },
      data: {
        status: ParkingShiftStatus.CONFIRMED,
        confirmedAt: new Date(),
        confirmedById: staffUserId,
      },
    });
    if (claimed.count === 0) {
      throw new ConflictException('This shift was already confirmed.');
    }

    const confirmed = await this.tenantPrisma.client.parkingShift.findFirstOrThrow({
      where: { id },
      include: shiftInclude,
    });
    return toShiftResponse(confirmed, ZERO);
  }

  async getSummary(query: ParkingOverviewScopeDTO): Promise<ParkingOverviewSummary> {
    const scope = this.terminalScope(query);
    const since = manilaDayStart();

    const [inParkCount, openShiftCount, shiftsPendingConfirm, paidToday, voidsToday] =
      await Promise.all([
        this.tenantPrisma.client.parkingSession.count({
          where: { status: ParkingSessionStatus.OPEN, ...scope },
        }),
        this.tenantPrisma.client.parkingShift.count({
          where: { status: ParkingShiftStatus.OPEN, ...scope },
        }),
        this.tenantPrisma.client.parkingShift.count({
          where: { status: ParkingShiftStatus.DECLARED, ...scope },
        }),
        this.tenantPrisma.client.parkingSession.aggregate({
          where: { status: ParkingSessionStatus.PAID, exitAt: { gte: since }, ...scope },
          _count: { _all: true },
          _sum: { feeAmount: true },
        }),
        this.tenantPrisma.client.parkingSession.count({
          where: { status: ParkingSessionStatus.VOID, voidedAt: { gte: since }, ...scope },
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
   * Property and terminal both narrow through the terminal relation, because a
   * terminal is what binds a stay or a shift to a property. Passing both is
   * allowed and simply intersects; a terminal at another property returns
   * nothing rather than quietly ignoring the property filter.
   */
  private terminalScope(query: ParkingOverviewScopeDTO): {
    terminalId?: string;
    terminal?: { propertyId: string };
  } {
    return {
      ...(query.terminalId && { terminalId: query.terminalId }),
      ...(query.propertyId && { terminal: { propertyId: query.propertyId } }),
    };
  }

  /**
   * Cash collected so far on the shifts that are still open, in one grouped
   * query rather than one per row. A declared shift already carries its own
   * snapshot and is left out.
   */
  private async runningCashByShift(
    shifts: { id: string; status: ParkingShiftStatus }[],
  ): Promise<Map<string, Prisma.Decimal>> {
    const openIds = shifts
      .filter((shift) => shift.status === ParkingShiftStatus.OPEN)
      .map((shift) => shift.id);
    if (openIds.length === 0) return new Map();

    const grouped = await this.tenantPrisma.client.parkingSession.groupBy({
      by: ['exitShiftId'],
      where: { exitShiftId: { in: openIds }, status: ParkingSessionStatus.PAID },
      _sum: { feeAmount: true },
    });
    return new Map(
      grouped.flatMap((row) =>
        row.exitShiftId ? [[row.exitShiftId, row._sum.feeAmount ?? ZERO] as const] : [],
      ),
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
