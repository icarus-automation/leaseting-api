import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, ParkingSessionStatus, PaymentMethod, Prisma } from '@prisma/client';

import { claimExclusiveUpdate } from '../../common/utils/claim-exclusive-update.util';
import { dateOnlyToday, manilaDateOnly } from '../../common/utils/date.util';
import { OPEN_STAY } from './open-stay.const';
import { changeFor, resolveExitPayment } from './parking-exit-payment.util';
import { plateTypoPatterns, rankByPlate } from './parking-plate-search.util';
import { PlanQuote, QuotablePlan, chooseRate, quoteEveryPlan } from './parking-rate-quotes.util';
import {
  generateTicketCode,
  normalizeTicketCode,
} from './parking-ticket-code.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { readTogether, runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { passCovers, plateMatchKey } from '../parking-passes/parking-pass.util';
import { ParkingRulesResponse, ParkingRulesService } from '../parking-rules/parking-rules.service';
import { PaymentDestinationsService } from '../payment-destinations/payment-destinations.service';
import { sortRatePlans } from '../rate-plans/rate-plan-order.util';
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
  /** The attendant charged a plan that cost more than the best rate. */
  ratePlanOverridden: boolean;
  /** CASH, or ONLINE to a payment destination. CASH until the stay is paid. */
  paymentMethod: PaymentMethod;
  paymentDestinationId: string | null;
  /** The destination's name when the exit was paid. */
  paymentDestinationName: string | null;
  /** The last 4 characters of the payer's reference, in capitals. ONLINE only. */
  paymentReferenceLast4: string | null;
  /** The payer's whole reference, when the attendant entered it. */
  paymentReference: string | null;
  entryShiftId: string;
  entryAttendantDisplayName: string;
  exitShiftId: string | null;
  exitAttendantDisplayName: string | null;
  /** Set on a monthly pass stay, whatever it ends up costing. */
  passId: string | null;
}

/** What a stay costs under one live rate plan. */
export interface RateQuoteResponse {
  ratePlanId: string;
  ratePlanName: string;
  feeAmount: string;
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
  /**
   * The plan and fee the exit charges now: the requested plan, or the best rate. Null with
   * the name when a pass covers the stay: no rate plan priced it.
   */
  ratePlanId: string | null;
  ratePlanName: string | null;
  feeAmount: string;
  /** The lowest fee among the organization's live plans for this stay. Null when a pass covers it. */
  bestRate: RateQuoteResponse | null;
  /** Every live plan that prices this stay for its vehicle type, lowest fee first. Empty when a pass covers it. */
  quotes: RateQuoteResponse[];
  /** The requested plan costs more than the best rate. */
  ratePlanOverridden: boolean;
  /** Set on a monthly pass stay, whatever it costs. */
  passId: string | null;
}

interface PricedStay {
  exitAt: Date;
  stayMinutes: number;
  billedMinutes: number;
  graceMinutes: number;
  ratePlanId: string | null;
  ratePlanName: string | null;
  feeAmount: Prisma.Decimal;
  bestRate: PlanQuote | null;
  quotes: PlanQuote[];
  ratePlanOverridden: boolean;
}

const sessionInclude = {
  terminal: { select: { id: true, name: true, propertyId: true } },
  vehicleType: { select: { id: true, name: true } },
  entryAttendant: { select: { name: true } },
  exitAttendant: { select: { name: true } },
} as const;

type SessionWithContext = Prisma.ParkingSessionGetPayload<{ include: typeof sessionInclude }>;

/** What pricing a stay reads. */
const pricedStaySelect = {
  id: true,
  ticketCode: true,
  plateNumber: true,
  status: true,
  entryAt: true,
  vehicleTypeId: true,
  passId: true,
  terminal: { select: { propertyId: true } },
  vehicleType: { select: { id: true, name: true } },
} satisfies Prisma.ParkingSessionSelect;

type PricedSession = Prisma.ParkingSessionGetPayload<{ select: typeof pricedStaySelect }>;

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

/** The live rate plans and the rules they are applied with. */
interface GateRates {
  rules: Pick<ParkingRulesResponse, 'graceMinutes' | 'roundingMode'>;
  plans: Prisma.RatePlanGetPayload<{ include: typeof ratePlanInclude }>[];
}

const passCoverSelect = {
  propertyId: true,
  plateKey: true,
  paidUntil: true,
  endedAt: true,
  property: { select: { parkingPassSettings: { select: { graceDays: true } } } },
} satisfies Prisma.ParkingPassSelect;

type PassCover = Prisma.ParkingPassGetPayload<{ select: typeof passCoverSelect }>;

/** Why a pass cannot let a vehicle in, worded for the guard. */
const PASS_ENTRY_MESSAGES = {
  notFound: 'No monthly pass was found at this property. Check the plate again.',
  ended: 'This monthly pass has ended. Check the plate again.',
  otherPlate: 'This monthly pass is for another plate. Check the plate again.',
  lapsed: 'This monthly pass has lapsed. Check the plate again.',
} as const;

const TICKET_CODE_ATTEMPTS = 5;

/** The most stays one plate search reads. Prisma binds every id as its own parameter, and Postgres takes 32,766. */
const MAX_PLATE_MATCHES = 5_000;

const MINUTE_MS = 60_000;

@Injectable()
export class ParkingSessionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly parkingRules: ParkingRulesService,
    private readonly shifts: ParkingShiftsService,
    private readonly propertyScope: PropertyScopeService,
    private readonly destinations: PaymentDestinationsService,
    private readonly audit: AuditEventsService,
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
    if (body.passId) await this.assertPassCoversEntry(body.passId, shift.propertyId, plateNumber);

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
            passId: body.passId ?? null,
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
    throw new ConflictException('Could not assign a stub code. Try again.');
  }

  /**
   * Stays oldest first. A plate is searched without its spaces and hyphens: the same plate
   * comes first, then plates that contain it. Only when there are none, plates a typo away.
   */
  async getSessions(query: FilterParkingSessionsDTO): Promise<ParkingSessionResponse[]> {
    const plateKey = plateMatchKey(query.plate ?? '');
    const status = query.status ?? ParkingSessionStatus.OPEN;
    const scope = await this.propertyScope.assertParkingFilter(query);
    const where: Prisma.ParkingSessionWhereInput = {
      ...(status === ParkingSessionStatus.OPEN ? OPEN_STAY : { status }),
      ...(query.terminalId && { terminalId: query.terminalId }),
      ...(plateKey && { id: { in: await this.findIdsByPlate(plateKey, status) } }),
    };

    const sessions = await this.tenantPrisma.client.parkingSession.findMany({
      where: scope.parkingSessionWhere(where),
      include: sessionInclude,
      orderBy: { entryAt: 'asc' },
    });
    // Ranked after the property limits, so a stay the caller cannot see never hides a close match.
    const found = plateKey ? rankByPlate(plateKey, sessions) : sessions;
    return found.map((session) => this.toSessionResponse(session));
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
    const { session, rates } = await this.requireOpenStay(id);
    const priced = await this.priceStay(session, rates, new Date(), query.ratePlanId);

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
      bestRate: priced.bestRate && toRateQuoteResponse(priced.bestRate),
      quotes: priced.quotes.map(toRateQuoteResponse),
      ratePlanOverridden: priced.ratePlanOverridden,
      passId: session.passId,
    };
  }

  /**
   * Closes the stay at the fee priced now: the best rate, or the plan the attendant picked.
   * Cash goes into the shift's drawer. A non-cash payment names an enabled destination of
   * the shift's property and the payer's reference, and stays out of the drawer.
   */
  async payExit(
    id: string,
    body: ExitParkingSessionDTO,
    attendant: AuditActor,
  ): Promise<ParkingSessionResponse> {
    const shift = await this.shifts.requireOpenShift(body.shiftId, attendant.id);
    const { session, rates } = await this.requireOpenStay(id);
    const payment = resolveExitPayment(body);
    const destination = payment.destinationId
      ? (
          await this.destinations.resolvePaymentMethod(shift.propertyId, {
            method: PaymentMethod.ONLINE,
            destinationId: payment.destinationId,
          })
        ).destination
      : null;

    const exitAt = new Date();
    const priced = await this.priceStay(session, rates, exitAt, body.ratePlanId);
    const tendered = new Prisma.Decimal(body.amountTendered);
    const changeGiven = changeFor(payment.method, priced.feeAmount, tendered);

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await claimExclusiveUpdate(
        tx.parkingSession.updateMany({
          where: { id, status: ParkingSessionStatus.OPEN },
          data: {
            status: ParkingSessionStatus.PAID,
            exitAt,
            ratePlanId: priced.ratePlanId,
            ratePlanName: priced.ratePlanName,
            ratePlanOverridden: priced.ratePlanOverridden,
            billedMinutes: priced.billedMinutes,
            feeAmount: priced.feeAmount,
            amountTendered: tendered,
            changeGiven,
            paymentMethod: payment.method,
            paymentDestinationId: destination?.id ?? null,
            paymentDestinationName: destination?.displayName ?? null,
            paymentReferenceLast4: payment.referenceLast4,
            paymentReference: payment.reference,
            exitShiftId: shift.id,
            exitAttendantId: attendant.id,
          },
        }),
        'This stub has already been paid',
      );
      if (priced.ratePlanOverridden && priced.bestRate) {
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.PARKING_RATE_OVERRIDDEN,
          actor: attendant,
          target: {
            type: AuditTargetType.PARKING_SESSION,
            id: session.id,
            label: `${session.plateNumber} · ${session.ticketCode}`,
          },
          propertyId: session.terminal.propertyId,
          before: { ratePlan: priced.bestRate.ratePlanName, fee: toFeeDecimal(priced.bestRate.fee).toFixed(2) },
          after: { ratePlan: priced.ratePlanName ?? '', fee: priced.feeAmount.toFixed(2) },
        });
      }
    });

    const paid = await this.tenantPrisma.client.parkingSession.findFirstOrThrow({
      where: { id },
      include: sessionInclude,
    });
    return this.toSessionResponse(paid);
  }

  /**
   * A stay its pass still covers has no fee and needs no rate plan. Every other stay is priced
   * under each live plan with a price for its vehicle type, and charges the lowest fee unless
   * the attendant picked another of those plans.
   */
  private async priceStay(
    session: PricedSession,
    { rules, plans }: GateRates,
    exitAt: Date,
    pickedPlanId?: string,
  ): Promise<PricedStay> {
    const stayMinutes = Math.max(
      0,
      Math.floor((exitAt.getTime() - session.entryAt.getTime()) / MINUTE_MS),
    );
    if (session.passId && (await this.isCoveredByPass(session.passId, exitAt))) {
      return {
        exitAt,
        stayMinutes,
        billedMinutes: 0,
        graceMinutes: 0,
        ratePlanId: null,
        ratePlanName: null,
        feeAmount: new Prisma.Decimal(0),
        bestRate: null,
        quotes: [],
        ratePlanOverridden: false,
      };
    }

    const quotes = quoteEveryPlan({
      entryAt: session.entryAt,
      exitAt,
      vehicleTypeId: session.vehicleTypeId,
      plans: sortRatePlans(plans).map(toQuotablePlan),
      rules: { graceMinutes: rules.graceMinutes, roundingMode: rules.roundingMode },
    });
    const choice = chooseRate(quotes, pickedPlanId);
    if (!choice) throw await this.unpricedStayError(session, quotes.length, pickedPlanId);

    return {
      exitAt,
      stayMinutes,
      billedMinutes: Math.max(0, stayMinutes - rules.graceMinutes),
      graceMinutes: rules.graceMinutes,
      ratePlanId: choice.chosen.ratePlanId,
      ratePlanName: choice.chosen.ratePlanName,
      feeAmount: toFeeDecimal(choice.chosen.fee),
      bestRate: choice.best,
      quotes: choice.quotes,
      ratePlanOverridden: choice.overridden,
    };
  }

  /** Why the stay has no fee to charge: no live plan prices it, or the picked plan cannot. */
  private async unpricedStayError(
    session: PricedSession,
    quoteCount: number,
    pickedPlanId: string | undefined,
  ): Promise<BadRequestException> {
    const vehicleType = session.vehicleType.name;
    if (quoteCount === 0 || !pickedPlanId) {
      return new BadRequestException(
        `No live rate plan has a price for ${vehicleType}. Set one in Settings before collecting.`,
      );
    }
    const plan = await this.tenantPrisma.client.ratePlan.findFirst({
      where: { id: pickedPlanId },
      select: { name: true, isArchived: true },
    });
    if (!plan) return new BadRequestException('Rate plan not found');
    if (plan.isArchived) return new BadRequestException(`${plan.name} is archived. Pick another plan.`);
    return new BadRequestException(`${plan.name} cannot price this stay for ${vehicleType}. Pick another plan.`);
  }

  /** The pass was checked a moment ago; a 409 here means it does not fit this entry after all. */
  private async assertPassCoversEntry(passId: string, propertyId: string, plateNumber: string): Promise<void> {
    const pass = await this.findPassCover(passId);
    const problem = passEntryProblem(pass, propertyId, plateNumber, dateOnlyToday());
    if (problem) throw new ConflictException(problem);
  }

  private async isCoveredByPass(passId: string, at: Date): Promise<boolean> {
    const pass = await this.findPassCover(passId);
    return pass !== null && pass.endedAt === null && coversDay(pass, new Date(manilaDateOnly(at)));
  }

  private async findPassCover(passId: string): Promise<PassCover | null> {
    return this.tenantPrisma.client.parkingPass.findFirst({ where: { id: passId }, select: passCoverSelect });
  }

  /**
   * The organization's stays whose plate contains `plateKey` or a typo of it, for
   * {@link rankByPlate} to choose from. One batch, so `set_config` and the read share a
   * connection and row level security applies.
   */
  private async findIdsByPlate(plateKey: string, status: ParkingSessionStatus): Promise<string[]> {
    const { client, organizationId } = this.tenantPrisma;
    const storedKey = Prisma.sql`translate(upper("plate_number"), ' -', '')`;
    // The same dates as OPEN_STAY, for the same index.
    const stillParked =
      status === ParkingSessionStatus.OPEN ? Prisma.sql`AND "exit_at" IS NULL AND "voided_at" IS NULL` : Prisma.empty;
    const [, stays] = await client.$transaction([
      client.$executeRaw`SELECT set_config('app.current_org_id', ${organizationId}, true)`,
      client.$queryRaw<{ id: string }[]>`
        SELECT "id"
        FROM "parking_sessions"
        WHERE "organization_id" = ${organizationId}
          AND "status" = ${status}::"ParkingSessionStatus"
          ${stillParked}
          AND (
            strpos(${storedKey}, ${plateKey}) > 0
            OR ${storedKey} LIKE ANY (${plateTypoPatterns(plateKey)}::text[])
          )
        ORDER BY strpos(${storedKey}, ${plateKey}) = 0, "entry_at"
        LIMIT ${MAX_PLATE_MATCHES}`,
    ]);
    return stays.map((stay) => stay.id);
  }

  /** An open stay and what pricing it needs, read in one transaction: the driver is waiting at the gate. */
  private async requireOpenStay(id: string): Promise<{ session: PricedSession; rates: GateRates }> {
    const { organizationId } = this.tenantPrisma;
    const [session, rules, plans] = await readTogether(this.prisma, organizationId, (db) => [
      db.parkingSession.findFirst({ where: { id }, select: pricedStaySelect }),
      db.parkingRules.findUnique({ where: { organizationId }, select: { graceMinutes: true, roundingMode: true } }),
      db.ratePlan.findMany({ where: { isArchived: false }, include: ratePlanInclude }),
    ]);
    if (!session) throw new NotFoundException('Parking session not found');
    await this.propertyScope.assertProperty(session.terminal.propertyId);
    if (session.status !== ParkingSessionStatus.OPEN) {
      throw new ConflictException(
        session.status === ParkingSessionStatus.PAID
          ? 'This stub has already been paid'
          : 'This stub was voided',
      );
    }
    // An organization that never opened its parking settings has no rules yet: this creates the defaults.
    return { session, rates: { rules: rules ?? (await this.parkingRules.getParkingRules()), plans } };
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
      ratePlanOverridden: session.ratePlanOverridden,
      paymentMethod: session.paymentMethod,
      paymentDestinationId: session.paymentDestinationId,
      paymentDestinationName: session.paymentDestinationName,
      paymentReferenceLast4: session.paymentReferenceLast4,
      paymentReference: session.paymentReference,
      entryShiftId: session.entryShiftId,
      entryAttendantDisplayName: session.entryAttendant.name,
      exitShiftId: session.exitShiftId,
      exitAttendantDisplayName: session.exitAttendant?.name ?? null,
      passId: session.passId,
    };
  }
}

function coversDay(pass: PassCover, day: Date): boolean {
  return passCovers(pass.paidUntil, pass.property.parkingPassSettings?.graceDays ?? 0, day);
}

function passEntryProblem(
  pass: PassCover | null,
  propertyId: string,
  plateNumber: string,
  today: Date,
): string | null {
  if (!pass || pass.propertyId !== propertyId) return PASS_ENTRY_MESSAGES.notFound;
  if (pass.endedAt) return PASS_ENTRY_MESSAGES.ended;
  if (pass.plateKey !== plateMatchKey(plateNumber)) return PASS_ENTRY_MESSAGES.otherPlate;
  if (!coversDay(pass, today)) return PASS_ENTRY_MESSAGES.lapsed;
  return null;
}

function toFeeAmount(row: { vehicleTypeId: string; amount: Prisma.Decimal }) {
  return { vehicleTypeId: row.vehicleTypeId, amount: row.amount.toFixed(2) };
}

type RatePlanWithPrices = Prisma.RatePlanGetPayload<{ include: typeof ratePlanInclude }>;

function toQuotablePlan(plan: RatePlanWithPrices): QuotablePlan {
  return {
    id: plan.id,
    name: plan.name,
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
}

function toFeeDecimal(fee: number): Prisma.Decimal {
  return new Prisma.Decimal(fee.toFixed(2));
}

function toRateQuoteResponse(quote: PlanQuote): RateQuoteResponse {
  return {
    ratePlanId: quote.ratePlanId,
    ratePlanName: quote.ratePlanName,
    feeAmount: toFeeDecimal(quote.fee).toFixed(2),
  };
}

function normalizePlate(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, ' ');
}
