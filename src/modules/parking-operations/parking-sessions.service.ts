import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ParkingSessionStatus, Prisma } from '@prisma/client';

import { ParkingFeePlan, computeParkingFee } from '../../common/utils/parking-fee.util';
import {
  generateTicketCode,
  normalizeTicketCode,
} from '../../common/utils/parking-ticket-code.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ParkingRulesService } from '../parking-rules/parking-rules.service';
import { CreateParkingSessionDTO } from './dto/create-parking-session.dto';
import { ExitParkingSessionDTO } from './dto/exit-parking-session.dto';
import { FilterParkingSessionsDTO } from './dto/filter-parking-sessions.dto';
import { PreviewParkingFeeDTO } from './dto/preview-parking-fee.dto';
import { ParkingShiftsService } from './parking-shifts.service';

export interface ParkingSessionResponse {
  id: string;
  ticketCode: string;
  plateNumber: string;
  status: ParkingSessionStatus;
  entryAt: Date;
  exitAt: Date | null;
  terminalId: string;
  terminalName: string;
  vehicleTypeId: string;
  vehicleTypeName: string;
  /** Snapshotted at exit, so a later reprice in the web client does not move it. */
  ratePlanId: string | null;
  ratePlanName: string | null;
  billedMinutes: number | null;
  /** Prisma Decimal serialises as a string. Null while the stay is open. */
  feeAmount: string | null;
  amountTendered: string | null;
  changeGiven: string | null;
  entryShiftId: string;
  entryAttendantDisplayName: string;
  exitShiftId: string | null;
  exitAttendantDisplayName: string | null;
}

/** What the guard is shown before taking the money. Not stored. */
export interface ParkingFeeQuote {
  sessionId: string;
  ticketCode: string;
  plateNumber: string;
  vehicleTypeId: string;
  vehicleTypeName: string;
  entryAt: Date;
  quotedAt: Date;
  stayMinutes: number;
  billedMinutes: number;
  graceMinutes: number;
  ratePlanId: string;
  ratePlanName: string;
  feeAmount: string;
}

const sessionInclude = {
  terminal: { select: { id: true, name: true } },
  vehicleType: { select: { id: true, name: true } },
  entryAttendant: { select: { name: true } },
  exitAttendant: { select: { name: true } },
} as const;

type SessionWithContext = Prisma.ParkingSessionGetPayload<{ include: typeof sessionInclude }>;

const ratePlanInclude = {
  amounts: { select: { vehicleTypeId: true, amount: true } },
  durationTiers: {
    orderBy: { sortOrder: 'asc' as const },
    select: {
      incrementCount: true,
      amounts: { select: { vehicleTypeId: true, amount: true } },
    },
  },
  overtimeAmounts: { select: { vehicleTypeId: true, amount: true } },
} as const;

/** How many times a colliding stub code is re-rolled before giving up. */
const TICKET_CODE_ATTEMPTS = 5;

const MINUTE_MS = 60_000;

/**
 * Entry, the in-park list, and the paid exit.
 *
 * The fee is computed here and nowhere else. The handheld never sends an
 * amount: it asks what a stay costs, shows that to the guard, and posts the
 * cash tendered against it. That keeps one formula (parking-fee.util.ts) behind
 * both the quote and the collection, and it means a rate an admin changes in
 * the web client takes effect at the gate on the next exit without shipping an
 * app build.
 *
 * A collected exit is immutable from the terminal. There is no waive, no
 * override and no second edit; a correction is an admin void in the web client
 * (Phase 2B).
 */
@Injectable()
export class ParkingSessionsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly parkingRules: ParkingRulesService,
    private readonly shifts: ParkingShiftsService,
  ) {}

  /**
   * Opens a stay and mints the code that goes on the stub. The terminal comes
   * from the shift rather than the request, so a stub always names the gate it
   * was printed at.
   */
  async openSession(
    body: CreateParkingSessionDTO,
    attendantId: string,
  ): Promise<ParkingSessionResponse> {
    const shift = await this.shifts.requireOpenShift(body.shiftId, attendantId);

    const vehicleType = await this.tenantPrisma.client.vehicleType.findFirst({
      where: { id: body.vehicleTypeId },
      select: { id: true, isArchived: true },
    });
    if (!vehicleType) throw new NotFoundException('Vehicle type not found');
    if (vehicleType.isArchived) {
      throw new BadRequestException('This vehicle type is no longer accepted');
    }

    const plateNumber = normalizePlate(body.plateNumber);
    if (!plateNumber) throw new BadRequestException('Enter a plate number');

    // Codes are random, so a collision is vanishingly unlikely — but a guard at
    // a barrier cannot be handed a 500 because two rolls matched, so re-roll.
    for (let attempt = 1; attempt <= TICKET_CODE_ATTEMPTS; attempt += 1) {
      try {
        const session = await this.tenantPrisma.client.parkingSession.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            ticketCode: generateTicketCode(),
            plateNumber,
            terminalId: shift.terminalId,
            vehicleTypeId: body.vehicleTypeId,
            entryShiftId: shift.id,
            entryAttendantId: attendantId,
          },
          include: sessionInclude,
        });
        return this.toSessionResponse(session);
      } catch (error) {
        const isCollision =
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
        if (!isCollision || attempt === TICKET_CODE_ATTEMPTS) throw error;
      }
    }
    // Unreachable: the loop either returns or throws.
    throw new ConflictException('Could not allocate a stub code');
  }

  /**
   * The in-park list, and the plate search behind it. Open stays are ordered
   * oldest first — the vehicle that has been in longest is the one a guard is
   * most often looking for.
   */
  async getSessions(query: FilterParkingSessionsDTO): Promise<ParkingSessionResponse[]> {
    const plate = query.plate?.trim();
    const where: Prisma.ParkingSessionWhereInput = {
      status: query.status ?? ParkingSessionStatus.OPEN,
      ...(query.terminalId && { terminalId: query.terminalId }),
      ...(plate && { plateNumber: { contains: plate, mode: 'insensitive' } }),
    };

    const sessions = await this.tenantPrisma.client.parkingSession.findMany({
      where,
      include: sessionInclude,
      orderBy: { entryAt: 'asc' },
    });
    return sessions.map((session) => this.toSessionResponse(session));
  }

  /**
   * The scan path. Answers for a stub in any state — a code that has already
   * been paid comes back as PAID so the handheld can say so, rather than as a
   * 404 that reads like a bad scan.
   */
  async getSessionByTicketCode(rawCode: string): Promise<ParkingSessionResponse> {
    const ticketCode = normalizeTicketCode(rawCode);
    if (!ticketCode) throw new NotFoundException('No stub matches that code');

    const session = await this.tenantPrisma.client.parkingSession.findFirst({
      where: { ticketCode },
      include: sessionInclude,
    });
    if (!session) throw new NotFoundException('No stub matches that code');
    return this.toSessionResponse(session);
  }

  /** Priced as of now. The guard sees this before the cash drawer opens. */
  async previewFee(id: string, query: PreviewParkingFeeDTO): Promise<ParkingFeeQuote> {
    const session = await this.requireOpenSession(id);
    const priced = await this.priceStay(session, new Date(), query.ratePlanId);

    return {
      sessionId: session.id,
      ticketCode: session.ticketCode,
      plateNumber: session.plateNumber,
      vehicleTypeId: session.vehicleType.id,
      vehicleTypeName: session.vehicleType.name,
      entryAt: session.entryAt,
      quotedAt: priced.exitAt,
      stayMinutes: priced.stayMinutes,
      billedMinutes: priced.billedMinutes,
      graceMinutes: priced.graceMinutes,
      ratePlanId: priced.ratePlanId,
      ratePlanName: priced.ratePlanName,
      feeAmount: priced.feeAmount.toFixed(2),
    };
  }

  /**
   * Takes the cash and closes the stay.
   *
   * The fee is priced again here rather than trusted from the preview: the
   * quote the guard saw is a second old at best, and the amount collected has
   * to be the one the API stands behind.
   */
  async payExit(
    id: string,
    body: ExitParkingSessionDTO,
    attendantId: string,
  ): Promise<ParkingSessionResponse> {
    const shift = await this.shifts.requireOpenShift(body.shiftId, attendantId);
    const session = await this.requireOpenSession(id);

    const exitAt = new Date();
    const priced = await this.priceStay(session, exitAt, body.ratePlanId);

    const tendered = new Prisma.Decimal(body.amountTendered);
    if (tendered.lessThan(priced.feeAmount)) {
      throw new BadRequestException(
        `Cash tendered is less than the ${priced.feeAmount.toFixed(2)} fee`,
      );
    }

    // Conditional update: a double tap, or a second handheld reaching the same
    // stub, must not collect twice. The row moves out of OPEN exactly once.
    const claimed = await this.tenantPrisma.client.parkingSession.updateMany({
      where: { id, status: ParkingSessionStatus.OPEN },
      data: {
        status: ParkingSessionStatus.PAID,
        exitAt,
        ratePlanId: priced.ratePlanId,
        ratePlanName: priced.ratePlanName,
        billedMinutes: priced.billedMinutes,
        feeAmount: priced.feeAmount,
        amountTendered: tendered,
        changeGiven: tendered.minus(priced.feeAmount),
        exitShiftId: shift.id,
        exitAttendantId: attendantId,
      },
    });
    if (claimed.count === 0) {
      throw new ConflictException('This stub has already been paid');
    }

    const paid = await this.tenantPrisma.client.parkingSession.findFirstOrThrow({
      where: { id },
      include: sessionInclude,
    });
    return this.toSessionResponse(paid);
  }

  /**
   * One stay, one plan, one moment. Shared by the quote and the collection so
   * they can never disagree about the formula, only about the second.
   */
  private async priceStay(
    session: SessionWithContext,
    exitAt: Date,
    ratePlanIdOverride?: string,
  ): Promise<{
    exitAt: Date;
    stayMinutes: number;
    billedMinutes: number;
    graceMinutes: number;
    ratePlanId: string;
    ratePlanName: string;
    feeAmount: Prisma.Decimal;
  }> {
    const rules = await this.parkingRules.getParkingRules();
    const ratePlanId = ratePlanIdOverride ?? rules.defaultTransientRatePlanId;
    if (!ratePlanId) {
      throw new BadRequestException(
        'No default rate plan is set for this organization. Set one in Settings before collecting.',
      );
    }

    const plan = await this.tenantPrisma.client.ratePlan.findFirst({
      where: { id: ratePlanId },
      include: ratePlanInclude,
    });
    if (!plan) throw new BadRequestException('Rate plan not found');
    if (plan.isArchived) throw new BadRequestException(`${plan.name} is archived`);

    const feePlan: ParkingFeePlan = {
      billingBasis: plan.billingBasis,
      increment: plan.increment,
      amounts: plan.amounts.map(toFeeAmount),
      durationTiers: plan.durationTiers.map((tier) => ({
        incrementCount: tier.incrementCount,
        amounts: tier.amounts.map(toFeeAmount),
      })),
      windowStartMinute: plan.windowStartMinute,
      windowEndMinute: plan.windowEndMinute,
      overtimeAmounts: plan.overtimeAmounts.map(toFeeAmount),
    };

    const fee = computeParkingFee({
      entryAt: session.entryAt,
      exitAt,
      vehicleTypeId: session.vehicleTypeId,
      plan: feePlan,
      rules: { graceMinutes: rules.graceMinutes, roundingMode: rules.roundingMode },
    });
    if (fee === null) {
      throw new BadRequestException(
        `${plan.name} has no price for ${session.vehicleType.name}. Set one in Settings.`,
      );
    }

    const stayMinutes = Math.max(
      0,
      Math.floor((exitAt.getTime() - session.entryAt.getTime()) / MINUTE_MS),
    );

    return {
      exitAt,
      stayMinutes,
      billedMinutes: Math.max(0, stayMinutes - rules.graceMinutes),
      graceMinutes: rules.graceMinutes,
      ratePlanId: plan.id,
      ratePlanName: plan.name,
      feeAmount: new Prisma.Decimal(fee.toFixed(2)),
    };
  }

  private async requireOpenSession(id: string): Promise<SessionWithContext> {
    const session = await this.tenantPrisma.client.parkingSession.findFirst({
      where: { id },
      include: sessionInclude,
    });
    if (!session) throw new NotFoundException('Parking session not found');
    if (session.status !== ParkingSessionStatus.OPEN) {
      throw new ConflictException(
        session.status === ParkingSessionStatus.PAID
          ? 'This stub has already been paid'
          : 'This stub was voided',
      );
    }
    return session;
  }

  private toSessionResponse(session: SessionWithContext): ParkingSessionResponse {
    return {
      id: session.id,
      ticketCode: session.ticketCode,
      plateNumber: session.plateNumber,
      status: session.status,
      entryAt: session.entryAt,
      exitAt: session.exitAt,
      terminalId: session.terminal.id,
      terminalName: session.terminal.name,
      vehicleTypeId: session.vehicleType.id,
      vehicleTypeName: session.vehicleType.name,
      ratePlanId: session.ratePlanId,
      ratePlanName: session.ratePlanName,
      billedMinutes: session.billedMinutes,
      feeAmount: session.feeAmount?.toFixed(2) ?? null,
      amountTendered: session.amountTendered?.toFixed(2) ?? null,
      changeGiven: session.changeGiven?.toFixed(2) ?? null,
      entryShiftId: session.entryShiftId,
      entryAttendantDisplayName: session.entryAttendant.name,
      exitShiftId: session.exitShiftId,
      exitAttendantDisplayName: session.exitAttendant?.name ?? null,
    };
  }
}

function toFeeAmount(row: { vehicleTypeId: string; amount: Prisma.Decimal }) {
  return { vehicleTypeId: row.vehicleTypeId, amount: row.amount.toFixed(2) };
}

/**
 * Plates are typed at a barrier, often one-handed. Case and stray spacing are
 * noise; what is left is what both the list and the search match on.
 */
function normalizePlate(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, ' ');
}
