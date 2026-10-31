import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ParkingSessionStatus, ParkingShiftStatus, Prisma } from '@prisma/client';

import { claimExclusiveUpdate } from '../../common/utils/claim-exclusive-update.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { DeclareParkingShiftDTO } from './dto/declare-parking-shift.dto';
import { OpenParkingShiftDTO } from './dto/open-parking-shift.dto';

export interface ParkingShiftResponse {
  id: string;
  status: ParkingShiftStatus;
  openedAt: Date;
  declaredAt: Date | null;
  confirmedAt: Date | null;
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

export interface ParkingShiftSummary {
  shiftId: string;
  status: ParkingShiftStatus;
  openedAt: Date;
  entryCount: number;
  paidExitCount: number;
  expectedCash: string;
}

const shiftInclude = {
  terminal: { include: { property: { select: { id: true, name: true } } } },
  attendant: { select: { id: true, name: true } },
} as const;

type ShiftWithContext = Prisma.ParkingShiftGetPayload<{ include: typeof shiftInclude }>;

@Injectable()
export class ParkingShiftsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  /**
   * Opens a shift on a terminal at one of the attendant's properties. An
   * attendant whose limits change mid-shift can still see and declare it.
   */
  async openShift(body: OpenParkingShiftDTO, attendantId: string): Promise<ParkingShiftResponse> {
    const terminal = await this.tenantPrisma.client.parkingTerminal.findFirst({
      where: { id: body.terminalId },
      select: { id: true, isActive: true, propertyId: true },
    });
    if (!terminal) throw new NotFoundException('Terminal not found');
    await this.propertyScope.assertProperty(terminal.propertyId);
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
      expectedCash:
        shift.expectedCash?.toFixed(2) ?? (paid._sum.feeAmount ?? new Prisma.Decimal(0)).toFixed(2),
    };
  }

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

    await claimExclusiveUpdate(
      this.tenantPrisma.client.parkingShift.updateMany({
        where: { id, status: ParkingShiftStatus.OPEN },
        data: {
          status: ParkingShiftStatus.DECLARED,
          declaredAt: new Date(),
          expectedCash: collected._sum.feeAmount ?? new Prisma.Decimal(0),
          declaredCash: new Prisma.Decimal(body.declaredCash),
          note: body.note?.trim() || null,
        },
      }),
      'This shift has already been declared',
    );

    const declared = await this.tenantPrisma.client.parkingShift.findFirstOrThrow({
      where: { id },
      include: shiftInclude,
    });
    return this.toShiftResponse(declared);
  }

  /** The attendant's own open shift, at a terminal they may still work. */
  async requireOpenShift(
    id: string,
    attendantId: string,
  ): Promise<{ id: string; terminalId: string; propertyId: string }> {
    const shift = await this.requireOwnShift(id, attendantId);
    if (shift.status !== ParkingShiftStatus.OPEN) {
      throw new ConflictException('This shift is closed. Open a new one to keep working.');
    }
    await this.propertyScope.assertProperty(shift.terminal.property.id);
    return { id: shift.id, terminalId: shift.terminalId, propertyId: shift.terminal.property.id };
  }

  private async requireOwnShift(id: string, attendantId: string): Promise<ShiftWithContext> {
    const shift = await this.tenantPrisma.client.parkingShift.findFirst({
      where: { id },
      include: shiftInclude,
    });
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
