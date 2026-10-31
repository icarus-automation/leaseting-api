import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ParkingSessionStatus, Prisma } from '@prisma/client';

import { claimExclusiveUpdate } from '../../common/utils/claim-exclusive-update.util';
import { ParkingFeePlan, computeParkingFee } from './parking-fee.util';
import {
  generateTicketCode,
  normalizeTicketCode,
} from './parking-ticket-code.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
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
  ratePlanId: string | null;
  ratePlanName: string | null;
  billedMinutes: number | null;
  feeAmount: string | null;
  amountTendered: string | null;
  changeGiven: string | null;
  entryShiftId: string;
  entryAttendantDisplayName: string;
  exitShiftId: string | null;
  exitAttendantDisplayName: string | null;
}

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
  terminal: { select: { id: true, name: true, propertyId: true } },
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

const TICKET_CODE_ATTEMPTS = 5;

const MINUTE_MS = 60_000;

@Injectable()
export class ParkingSessionsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly parkingRules: ParkingRulesService,
    private readonly shifts: ParkingShiftsService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async openSession(
    body: CreateParkingSessionDTO,
    attendantId: string,
  ): Promise<ParkingSessionResponse> {
    // requireOpenShift refuses a shift at a property outside the attendant's limits.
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
    throw new ConflictException('Could not allocate a stub code');
  }

  async getSessions(query: FilterParkingSessionsDTO): Promise<ParkingSessionResponse[]> {
    const plate = query.plate?.trim();
    const scope = await this.propertyScope.assertParkingFilter(query);
    const where: Prisma.ParkingSessionWhereInput = {
      status: query.status ?? ParkingSessionStatus.OPEN,
      ...(query.terminalId && { terminalId: query.terminalId }),
      ...(plate && { plateNumber: { contains: plate, mode: 'insensitive' } }),
    };

    const sessions = await this.tenantPrisma.client.parkingSession.findMany({
      where: scope.parkingSessionWhere(where),
      include: sessionInclude,
      orderBy: { entryAt: 'asc' },
    });
    return sessions.map((session) => this.toSessionResponse(session));
  }

  async getSessionByTicketCode(rawCode: string): Promise<ParkingSessionResponse> {
    const ticketCode = normalizeTicketCode(rawCode);
    if (!ticketCode) throw new NotFoundException('No stub matches that code');

    const session = await this.tenantPrisma.client.parkingSession.findFirst({
      where: { ticketCode },
      include: sessionInclude,
    });
    if (!session) throw new NotFoundException('No stub matches that code');
    await this.propertyScope.assertProperty(session.terminal.propertyId);
    return this.toSessionResponse(session);
  }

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

    await claimExclusiveUpdate(
      this.tenantPrisma.client.parkingSession.updateMany({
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
      }),
      'This stub has already been paid',
    );

    const paid = await this.tenantPrisma.client.parkingSession.findFirstOrThrow({
      where: { id },
      include: sessionInclude,
    });
    return this.toSessionResponse(paid);
  }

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
    await this.propertyScope.assertProperty(session.terminal.propertyId);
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

function normalizePlate(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, ' ');
}
