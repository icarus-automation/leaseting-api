import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ParkingSessionStatus, ParkingShiftStatus, Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { DeclareParkingShiftDTO } from './dto/declare-parking-shift.dto';
import { OpenParkingShiftDTO } from './dto/open-parking-shift.dto';

export interface ParkingShiftResponse {
  id: string;
  status: ParkingShiftStatus;
  openedAt: Date;
  declaredAt: Date | null;
  confirmedAt: Date | null;
  /** Prisma Decimal serialises as a string. Null until the shift is declared. */
  expectedCash: string | null;
  declaredCash: string | null;
  note: string | null;
  terminalId: string;
  terminalName: string;
  propertyId: string;
  propertyName: string;
  attendantId: string;
  attendantName: string;
}

/** What the guard is shown before typing the cash count. */
export interface ParkingShiftSummary {
  shiftId: string;
  status: ParkingShiftStatus;
  openedAt: Date;
  /** Stubs printed on this shift, whether or not they have left yet. */
  entryCount: number;
  /** Collected exits on this shift. The only thing that puts cash in the till. */
  paidExitCount: number;
  expectedCash: string;
}

const shiftInclude = {
  terminal: { include: { property: { select: { id: true, name: true } } } },
  attendant: { select: { id: true, name: true } },
} as const;

type ShiftWithContext = Prisma.ParkingShiftGetPayload<{ include: typeof shiftInclude }>;

/**
 * A guard's turn at one terminal.
 *
 * Everything the handheld records hangs off an open shift, which is what makes
 * the day's cash reconcilable: an entry belongs to the shift that printed it, a
 * collected exit to the shift that took the money, and those are not always the
 * same shift.
 *
 * A shift is owned by the attendant who opened it. Every method here takes the
 * caller's user id and refuses to touch anyone else's, so one handheld left
 * signed in cannot close another guard's till.
 */
@Injectable()
export class ParkingShiftsService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  /**
   * Idempotent for the guard who already holds the terminal: a handheld that
   * restarts mid-shift gets its shift back rather than a second one. Another
   * attendant's open shift is a conflict — two tills at one gate is the state
   * this is meant to prevent.
   */
  async openShift(body: OpenParkingShiftDTO, attendantId: string): Promise<ParkingShiftResponse> {
    const terminal = await this.tenantPrisma.client.parkingTerminal.findFirst({
      where: { id: body.terminalId },
      select: { id: true, isActive: true },
    });
    if (!terminal) throw new NotFoundException('Terminal not found');
    if (!terminal.isActive) throw new BadRequestException('This terminal is disabled');

    const open = await this.tenantPrisma.client.parkingShift.findFirst({
      where: { terminalId: body.terminalId, status: ParkingShiftStatus.OPEN },
      include: shiftInclude,
    });
    if (open) {
      if (open.attendantId !== attendantId) {
        throw new ConflictException('Another attendant already has a shift open on this terminal');
      }
      return this.toShiftResponse(open);
    }

    const shift = await this.tenantPrisma.client.parkingShift.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        terminalId: body.terminalId,
        attendantId,
      },
      include: shiftInclude,
    });
    return this.toShiftResponse(shift);
  }

  /** Null rather than 404: "no shift yet" is the normal state after sign-in. */
  async getCurrentShift(attendantId: string): Promise<ParkingShiftResponse | null> {
    const shift = await this.tenantPrisma.client.parkingShift.findFirst({
      where: { attendantId, status: ParkingShiftStatus.OPEN },
      include: shiftInclude,
      orderBy: { openedAt: 'desc' },
    });
    return shift ? this.toShiftResponse(shift) : null;
  }

  async getShiftSummary(id: string, attendantId: string): Promise<ParkingShiftSummary> {
    const shift = await this.requireOwnShift(id, attendantId);

    const [entryCount, paid] = await Promise.all([
      this.tenantPrisma.client.parkingSession.count({ where: { entryShiftId: id } }),
      this.tenantPrisma.client.parkingSession.aggregate({
        where: { exitShiftId: id, status: ParkingSessionStatus.PAID },
        _count: { _all: true },
        _sum: { feeAmount: true },
      }),
    ]);

    return {
      shiftId: shift.id,
      status: shift.status,
      openedAt: shift.openedAt,
      entryCount,
      paidExitCount: paid._count._all,
      // Declared shifts keep the figure they were declared against; an open one
      // is priced live, because it is still taking money.
      expectedCash:
        shift.expectedCash?.toFixed(2) ?? (paid._sum.feeAmount ?? new Prisma.Decimal(0)).toFixed(2),
    };
  }

  /**
   * Ends the shift and hands the cash over. `expectedCash` is computed here and
   * written alongside the declaration, so an admin reconciling later in the web
   * client compares against the number the guard was actually shown — not one a
   * subsequent void or reprice would produce.
   *
   * Declaring is one-way. A shift is never reopened; the next turn is a new one.
   */
  async declareShift(
    id: string,
    body: DeclareParkingShiftDTO,
    attendantId: string,
  ): Promise<ParkingShiftResponse> {
    const shift = await this.requireOwnShift(id, attendantId);
    if (shift.status !== ParkingShiftStatus.OPEN) {
      throw new ConflictException('This shift has already been declared');
    }

    const collected = await this.tenantPrisma.client.parkingSession.aggregate({
      where: { exitShiftId: id, status: ParkingSessionStatus.PAID },
      _sum: { feeAmount: true },
    });

    // Conditional update rather than a plain one: two taps on "End shift"
    // must not overwrite the first declaration with a second count.
    const claimed = await this.tenantPrisma.client.parkingShift.updateMany({
      where: { id, status: ParkingShiftStatus.OPEN },
      data: {
        status: ParkingShiftStatus.DECLARED,
        declaredAt: new Date(),
        expectedCash: collected._sum.feeAmount ?? new Prisma.Decimal(0),
        declaredCash: new Prisma.Decimal(body.declaredCash),
        note: body.note?.trim() || null,
      },
    });
    if (claimed.count === 0) {
      throw new ConflictException('This shift has already been declared');
    }

    const declared = await this.tenantPrisma.client.parkingShift.findFirstOrThrow({
      where: { id },
      include: shiftInclude,
    });
    return this.toShiftResponse(declared);
  }

  /**
   * The shift a write must hang off: open, and the caller's own. Shared with
   * ParkingSessionsService so entry and exit enforce the same rule.
   */
  async requireOpenShift(id: string, attendantId: string): Promise<{ id: string; terminalId: string }> {
    const shift = await this.requireOwnShift(id, attendantId);
    if (shift.status !== ParkingShiftStatus.OPEN) {
      throw new ConflictException('This shift is closed. Open a new one to keep working.');
    }
    return { id: shift.id, terminalId: shift.terminalId };
  }

  private async requireOwnShift(id: string, attendantId: string): Promise<ShiftWithContext> {
    const shift = await this.tenantPrisma.client.parkingShift.findFirst({
      where: { id },
      include: shiftInclude,
    });
    // Someone else's shift reads as missing on purpose: the handheld has no
    // business learning that another attendant's till exists.
    if (!shift || shift.attendantId !== attendantId) throw new NotFoundException('Shift not found');
    return shift;
  }

  toShiftResponse(shift: ShiftWithContext): ParkingShiftResponse {
    return {
      id: shift.id,
      status: shift.status,
      openedAt: shift.openedAt,
      declaredAt: shift.declaredAt,
      confirmedAt: shift.confirmedAt,
      expectedCash: shift.expectedCash?.toFixed(2) ?? null,
      declaredCash: shift.declaredCash?.toFixed(2) ?? null,
      note: shift.note,
      terminalId: shift.terminal.id,
      terminalName: shift.terminal.name,
      propertyId: shift.terminal.property.id,
      propertyName: shift.terminal.property.name,
      attendantId: shift.attendant.id,
      attendantName: shift.attendant.name,
    };
  }
}
