import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, ParkingSessionStatus, ParkingShiftStatus, PaymentMethod, Prisma } from '@prisma/client';

import { claimExclusiveUpdate } from '../../common/utils/claim-exclusive-update.util';
import { manilaDateOnly, manilaDayRange, manilaDayStart } from '../../common/utils/date.util';
import { PropertyScope } from '../../core/auth/property-scope';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import {
  NO_NON_CASH,
  ShiftNonCash,
  loadRunningCash,
  loadShiftNonCash,
} from '../parking-operations/shift-cash.util';
import {
  FilterParkingOverviewSessionsDTO,
  PARKING_OVERVIEW_DEFAULT_LIMIT,
  ParkingOverviewView,
} from './dto/filter-parking-overview-sessions.dto';
import { FilterParkingOverviewShiftsDTO } from './dto/filter-parking-overview-shifts.dto';
import { FilterParkingPeakHoursDTO } from './dto/filter-parking-peak-hours.dto';
import { FilterParkingRevenueTrendsDTO } from './dto/filter-parking-revenue-trends.dto';
import { paidExitsWhere, passPaymentsWhere, voidedStaysWhere } from './parking-collections.util';
import { ParkingOverviewScopeDTO } from './dto/parking-overview-scope.dto';
import { VerifyParkingShiftDTO } from './dto/verify-parking-shift.dto';
import { VoidParkingSessionDTO } from './dto/void-parking-session.dto';
import {
  ParkingHourCount,
  ParkingPeakHours,
  buildParkingPeakHours,
  parkingHourCountsSql,
} from './parking-peak-hours.util';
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
  /** The attendant charged a plan that cost more than the best rate. */
  ratePlanOverridden: boolean;
  billedMinutes: number | null;
  feeAmount: string | null;
  amountTendered: string | null;
  changeGiven: string | null;
  /** CASH, or ONLINE to a payment destination. */
  paymentMethod: PaymentMethod;
  paymentDestinationName: string | null;
  paymentReferenceLast4: string | null;
  paymentReference: string | null;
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

/**
 * A shift's cash. `expectedCash` is the drawer only; the shift's non-cash exits are in
 * `nonCash`, by destination, and never in the supervisor's count. CONFIRMED is verified:
 * `confirmedAt` and `confirmedBy*` say when and who.
 */
export interface ParkingOverviewShiftResponse extends ShiftNonCash {
  id: string;
  status: ParkingShiftStatus;
  openedAt: Date;
  declaredAt: Date | null;
  confirmedAt: Date | null;
  expectedCash: string;
  declaredCash: string | null;
  /** Declared less expected: the attendant's own count against the drawer. */
  variance: string | null;
  /** The cash the supervisor counted. Null until verified, and on shifts confirmed before verification. */
  receivedCash: string | null;
  /** Received less declared. Null without a received amount. */
  receivedVariance: string | null;
  /** The attendant's note from the declaration. */
  note: string | null;
  /** The supervisor's note from the verification. */
  verifyNote: string | null;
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
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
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

    const ids = shifts.map((shift) => shift.id);
    const [running, nonCash] = await Promise.all([
      this.runningCashByShift(shifts),
      loadShiftNonCash(this.tenantPrisma.client, ids),
    ]);
    return shifts.map((shift) =>
      toShiftResponse(shift, running.get(shift.id) ?? ZERO, nonCash.get(shift.id) ?? NO_NON_CASH),
    );
  }

  /**
   * The supervisor records the cash they received from a declared shift. Expected and declared
   * cash are left exactly as the attendant's declaration fixed them, and a verified shift is
   * final: it cannot be verified again.
   */
  async verifyShift(
    id: string,
    body: VerifyParkingShiftDTO,
    supervisor: AuditActor,
  ): Promise<ParkingOverviewShiftResponse> {
    const shift = await this.tenantPrisma.client.parkingShift.findFirst({ where: { id }, include: shiftInclude });
    if (!shift) throw new NotFoundException('Shift not found');
    await this.propertyScope.assertProperty(shift.terminal.propertyId);
    assertVerifiable(shift.status);

    const receivedCash = new Prisma.Decimal(body.receivedCash);
    const verifyNote = body.note?.trim() || null;
    const declaredCash = shift.declaredCash ?? ZERO;
    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await claimExclusiveUpdate(
        tx.parkingShift.updateMany({
          where: { id, status: ParkingShiftStatus.DECLARED },
          data: {
            status: ParkingShiftStatus.CONFIRMED,
            confirmedAt: new Date(),
            confirmedById: supervisor.id,
            receivedCash,
            verifyNote,
          },
        }),
        VERIFIED_ALREADY,
      );
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.PARKING_SHIFT_VERIFIED,
        actor: supervisor,
        target: {
          type: AuditTargetType.PARKING_SHIFT,
          id,
          label: `${shift.terminal.name} · ${shift.attendant.name}`,
        },
        propertyId: shift.terminal.propertyId,
        after: {
          expected: (shift.expectedCash ?? ZERO).toFixed(2),
          declared: declaredCash.toFixed(2),
          received: receivedCash.toFixed(2),
          variance: receivedCash.minus(declaredCash).toFixed(2),
          ...(verifyNote && { note: verifyNote }),
        },
      });
    });

    const [verified, nonCash] = await Promise.all([
      this.tenantPrisma.client.parkingShift.findFirstOrThrow({ where: { id }, include: shiftInclude }),
      loadShiftNonCash(this.tenantPrisma.client, [id]),
    ]);
    return toShiftResponse(verified, ZERO, nonCash.get(id) ?? NO_NON_CASH);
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
          where: paidExitsWhere(scope, { gte: since }, filter),
          _count: { _all: true },
          _sum: { feeAmount: true },
        }),
        this.tenantPrisma.client.parkingSession.count({
          where: voidedStaysWhere(scope, { gte: since }, filter),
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
   * fee only; the sale is the pass payment, dated when it was paid, so one entered
   * late counts on its own day. A refund is dated when it was made.
   */
  async getRevenueTrends(query: FilterParkingRevenueTrendsDTO): Promise<ParkingRevenueTrends> {
    const window = resolveParkingRevenueTrendWindow(query, manilaDateOnly(new Date()));
    const { start, end } = manilaDayRange(window.from, window.to);
    const scope = await this.propertyScope.assertParkingFilter(query);
    const paymentWhere = passPaymentsWhere(scope, query);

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
        where: { AND: [paymentWhere, { paidAt: { gte: start, lt: end } }] },
        select: { paidAt: true, amount: true },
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
      events.push({ at: payment.paidAt, amount: payment.amount, source: 'pass' });
    }
    for (const refund of refunds) {
      events.push({ at: refund.createdAt, amount: refund.amount.negated(), source: 'pass' });
    }
    return buildParkingRevenueTrends(events, window);
  }

  /**
   * Arrivals and exits by Manila hour over the revenue trends window for the
   * same query. One aggregate in Postgres: a long window never loads its stays.
   * The batch sets the RLS organization on the connection the query runs on.
   */
  async getPeakHours(query: FilterParkingPeakHoursDTO): Promise<ParkingPeakHours> {
    const window = resolveParkingRevenueTrendWindow(query, manilaDateOnly(new Date()));
    const { start, end } = manilaDayRange(window.from, window.to);
    const scope = await this.propertyScope.assertParkingFilter(query);
    const { client, organizationId } = this.tenantPrisma;
    const [, counts] = await client.$transaction([
      client.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`,
      client.$queryRaw<ParkingHourCount[]>(
        parkingHourCountsSql({
          organizationId,
          start,
          end,
          terminalId: query.terminalId,
          propertyId: query.propertyId,
          scopePropertyIds: scope.propertyIds,
        }),
      ),
    ]);
    return buildParkingPeakHours(counts, window);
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

  /** Live expected cash for open shifts: cash gate fees plus cash pass payments, less their refunds. */
  private runningCashByShift(
    shifts: { id: string; status: ParkingShiftStatus }[],
  ): Promise<Map<string, Prisma.Decimal>> {
    const openIds = shifts.filter((shift) => shift.status === ParkingShiftStatus.OPEN).map((shift) => shift.id);
    return loadRunningCash(this.tenantPrisma.client, openIds);
  }
}

/** Received less declared, the shortfall or excess the supervisor found. */
export function receivedVariance(
  receivedCash: Prisma.Decimal | null,
  declaredCash: Prisma.Decimal | null,
): string | null {
  if (receivedCash === null) return null;
  return receivedCash.minus(declaredCash ?? ZERO).toFixed(2);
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

const VERIFIED_ALREADY = 'This shift was already verified. A verified shift is final.';

function assertVerifiable(status: ParkingShiftStatus): void {
  if (status === ParkingShiftStatus.OPEN) {
    throw new ConflictException(
      'This shift is still open. The attendant declares the cash on the terminal first.',
    );
  }
  if (status === ParkingShiftStatus.CONFIRMED) throw new ConflictException(VERIFIED_ALREADY);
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
    ratePlanOverridden: session.ratePlanOverridden,
    billedMinutes: session.billedMinutes,
    feeAmount: session.feeAmount?.toFixed(2) ?? null,
    amountTendered: session.amountTendered?.toFixed(2) ?? null,
    changeGiven: session.changeGiven?.toFixed(2) ?? null,
    paymentMethod: session.paymentMethod,
    paymentDestinationName: session.paymentDestinationName,
    paymentReferenceLast4: session.paymentReferenceLast4,
    paymentReference: session.paymentReference,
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
  nonCash: ShiftNonCash,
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
    receivedCash: shift.receivedCash?.toFixed(2) ?? null,
    receivedVariance: receivedVariance(shift.receivedCash, shift.declaredCash),
    note: shift.note,
    verifyNote: shift.verifyNote,
    ...nonCash,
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
