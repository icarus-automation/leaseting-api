import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, AuditTargetType, BillStatus, PaymentMethod, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday, manilaDay } from '../../common/utils/date.util';
import { normalizePersonName } from '../../common/utils/person-name.util';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { Audience } from '../../core/auth/organization-roles';
import { Permission } from '../../core/auth/permissions';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { readTogether, runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { billBalance } from '../bills/bill-balance';
import { PaymentDestinationChoice, PaymentDestinationsService } from '../payment-destinations/payment-destinations.service';
import { inferPassPaymentMethod } from '../payment-destinations/payment-method.rules';
import { ChangeParkingPassPlateDTO } from './dto/change-parking-pass-plate.dto';
import { EndParkingPassDTO } from './dto/end-parking-pass.dto';
import { FilterParkingPassesDTO } from './dto/filter-parking-passes.dto';
import { LinkParkingPassCardDTO } from './dto/parking-pass-card.dto';
import { PassPaymentFieldsDTO } from './dto/pass-payment-fields.dto';
import { RefundParkingPassPaymentDTO } from './dto/refund-parking-pass-payment.dto';
import { RenewParkingPassDTO } from './dto/renew-parking-pass.dto';
import { ReplaceParkingPassPricesDTO } from './dto/replace-parking-pass-prices.dto';
import { SellParkingPassDTO } from './dto/sell-parking-pass.dto';
import { SetParkingPassAutoRenewDTO } from './dto/set-parking-pass-auto-renew.dto';
import {
  NO_PASS_PRICE,
  assertPassBillable,
  createNextPassBill,
  findBillingPass,
  findPassAnchorDay,
  lockParkingPass,
  syncParkingPassBills,
} from './parking-pass-billing';
import {
  PassBillReviewReason,
  PlateCheckReason,
  firstPassPeriod,
  passBillLabel,
  passBillReviewReason,
  passCovers,
  plateCheckReason,
  plateDisplay,
  plateMatchKey,
  renewedPassPeriod,
} from './parking-pass.util';

export interface PassActor {
  id: string;
  name: string;
  email: string;
  audience: Audience;
  permissions: readonly Permission[];
}

/** A property in the sell dialog's picker. */
export interface SellPropertyResponse {
  id: string;
  name: string;
}

export interface ParkingPassPriceResponse {
  vehicleTypeId: string;
  vehicleTypeName: string;
  amount: string;
}

export interface ParkingPassPricesResponse {
  propertyId: string;
  graceDays: number;
  prices: ParkingPassPriceResponse[];
}

export interface ParkingPassRefundResponse {
  id: string;
  amount: string;
  reason: string;
  refundedById: string;
  createdAt: Date;
}

export interface ParkingPassPaymentResponse {
  id: string;
  amount: string;
  periodStart: string;
  periodEnd: string;
  method: PaymentMethod;
  destinationId: string | null;
  destinationName: string | null;
  checkNumber: string | null;
  checkBank: string | null;
  checkDate: string | null;
  takenById: string;
  shiftId: string | null;
  /** The PARKING_PASS bill this month was paid through, or null for a terminal or office sale. */
  billId: string | null;
  /** The day of the month this run of months ends on, so a client can preview the next renewal. */
  anchorDay: number;
  refundedAmount: string;
  refunds: ParkingPassRefundResponse[];
  /** When the money was taken. On a backdated payment, only its day is known. */
  paidAt: Date;
  /** When the payment was entered. */
  createdAt: Date;
}

export interface ParkingPassBillResponse {
  id: string;
  amount: string;
  paidAmount: string;
  balance: string;
  dueDate: string;
  billingPeriod: string | null;
  needsReview: boolean;
  reviewReason: PassBillReviewReason | null;
}

export interface ParkingPassResponse {
  id: string;
  plateDisplay: string;
  plateKey: string;
  holderName: string;
  holderContact: string | null;
  propertyId: string;
  propertyName: string;
  vehicleTypeId: string;
  vehicleTypeName: string;
  leaseId: string | null;
  ownershipId: string | null;
  paidUntil: string;
  graceDays: number;
  valid: boolean;
  /** Always false on an unlinked pass, which never gets bills. */
  autoRenew: boolean;
  endedAt: Date | null;
  endReason: string | null;
  /** UID of the linked NFC card, or null. */
  cardUid: string | null;
  payments: ParkingPassPaymentResponse[];
  /** Unpaid PARKING_PASS bills, oldest due first. */
  openBills: ParkingPassBillResponse[];
}

/** The month paid last, as a pass's row shows it. */
export interface ParkingPassLatestPaymentResponse {
  amount: string;
  paidAt: Date;
}

/** One row of the paged list. The pass's own route has its payments. */
export interface ParkingPassListItemResponse extends Omit<ParkingPassResponse, 'payments'> {
  latestPayment: ParkingPassLatestPaymentResponse | null;
  /** The anchor day of the last paid month, so a client can preview the next renewal. Null without a payment. */
  anchorDay: number | null;
  /** True while a payment has money left that was not refunded. */
  hasUnrefundedPayment: boolean;
}

interface PassCheck {
  reason: PlateCheckReason;
  valid: boolean;
  passId: string | null;
  holderName: string | null;
  paidUntil: string | null;
}

export interface PlateCheckResponse extends PassCheck {
  plateKey: string;
}

export interface CardCheckResponse extends PassCheck {
  cardUid: string;
  /** The plate on the pass, which the terminal sends as the entry's plate. */
  plateDisplay: string | null;
}

export interface ParkingPassCardResponse {
  passId: string;
  cardUid: string;
}

const DUPLICATE_PLATE = 'This plate already has a pass at this property.';
const PASS_ENDED = 'This pass has ended.';
const CARD_ON_ANOTHER_PASS = 'This card is already on another pass.';
const archivedTypeMessage = (name: string) =>
  `${name} is archived, so it has no monthly pass. Restore it in Vehicle types first.`;
/** The month's money sits on its bill's payments, and bills have no credit or adjustment yet. */
export const BILL_PAID_REFUND_UNSUPPORTED = {
  error: 'Conflict',
  code: 'BILL_PAID_REFUND_UNSUPPORTED',
  message: "This month was paid through a bill. Bill refunds aren't supported yet.",
} as const;

const ZERO = new Prisma.Decimal(0);

const passInclude = {
  property: {
    select: { id: true, name: true, parkingPassSettings: { select: { graceDays: true } } },
  },
  vehicleType: { select: { id: true, name: true } },
  payments: {
    orderBy: { periodStart: 'asc' as const },
    include: {
      refunds: {
        orderBy: { createdAt: 'asc' as const },
        select: { id: true, amount: true, reason: true, refundedById: true, createdAt: true },
      },
    },
  },
  bills: {
    where: { status: BillStatus.UNPAID },
    orderBy: { dueDate: 'asc' as const },
    select: {
      id: true,
      amount: true,
      dueDate: true,
      billingPeriod: true,
      payments: { select: { amount: true, voidedAt: true } },
      _count: { select: { submissions: true } },
    },
  },
} satisfies Prisma.ParkingPassInclude;

type PassRow = Prisma.ParkingPassGetPayload<{ include: typeof passInclude }>;

/** What a list row says about its payments, and what `passBillReviewReason` needs of them. */
const passListInclude = {
  ...passInclude,
  payments: {
    orderBy: { periodStart: 'asc' as const },
    select: {
      amount: true,
      periodStart: true,
      periodEnd: true,
      anchorDay: true,
      billId: true,
      paidAt: true,
      refunds: { select: { amount: true } },
    },
  },
} satisfies Prisma.ParkingPassInclude;

type PassListRow = Prisma.ParkingPassGetPayload<{ include: typeof passListInclude }>;

/** Two passes can share a paid-through date and a plate, so `id` keeps every page in one order. */
const PASS_ORDER = [
  { paidUntil: 'desc' },
  { plateDisplay: 'asc' },
  { id: 'asc' },
] satisfies Prisma.ParkingPassOrderByWithRelationInput[];

const passCheckSelect = {
  id: true,
  plateDisplay: true,
  holderName: true,
  paidUntil: true,
  property: { select: { parkingPassSettings: { select: { graceDays: true } } } },
} satisfies Prisma.ParkingPassSelect;

type PassCheckRow = Prisma.ParkingPassGetPayload<{ select: typeof passCheckSelect }>;

interface HolderLink {
  leaseId: string | null;
  ownershipId: string | null;
  holderName: string;
  holderContact: string | null;
}

/** The pass payment columns a sale or renewal fills from how the month was paid. */
interface CollectedPayment {
  method: PaymentMethod;
  destinationId: string | null;
  destinationName: string | null;
  checkNumber: string | null;
  checkBank: string | null;
  checkDate: Date | null;
  shiftId: string | null;
}

@Injectable()
export class ParkingPassesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly destinations: PaymentDestinationsService,
    private readonly audit: AuditEventsService,
  ) {}

  /**
   * The properties a pass can be sold at, within the caller's property limits.
   * Only what the sell dialog shows, so `parking_passes:sell` alone can load it.
   */
  async getSellProperties(): Promise<SellPropertyResponse[]> {
    const scope = await this.propertyScope.resolve();
    return this.tenantPrisma.client.property.findMany({
      where: scope.propertyWhere({ isArchived: false }),
      orderBy: { name: 'asc' },
      select: { id: true, name: true },
    });
  }

  /** The enabled destinations an online pass payment can name, with masked account numbers. */
  async getSellDestinations(): Promise<PaymentDestinationChoice[]> {
    return this.destinations.getDestinationChoices();
  }

  async getParkingPassPrices(propertyId: string): Promise<ParkingPassPricesResponse> {
    await this.requireProperty(propertyId);
    const [settings, prices] = await Promise.all([
      this.tenantPrisma.client.parkingPassSettings.findUnique({ where: { propertyId } }),
      // An archived type is not sold; its stored price stays for a restore.
      this.tenantPrisma.client.parkingPassPrice.findMany({
        where: { propertyId, vehicleType: { isArchived: false } },
        include: { vehicleType: { select: { name: true } } },
        orderBy: { vehicleType: { name: 'asc' } },
      }),
    ]);
    return {
      propertyId,
      graceDays: settings?.graceDays ?? 0,
      prices: prices.map((price) => ({
        vehicleTypeId: price.vehicleTypeId,
        vehicleTypeName: price.vehicleType.name,
        amount: price.amount.toFixed(2),
      })),
    };
  }

  async replaceParkingPassPrices(
    propertyId: string,
    body: ReplaceParkingPassPricesDTO,
  ): Promise<ParkingPassPricesResponse> {
    await this.requireProperty(propertyId);
    const typeIds = body.prices.map((price) => price.vehicleTypeId);
    if (new Set(typeIds).size !== typeIds.length) {
      throw new BadRequestException('Each vehicle type has one monthly price.');
    }
    if (typeIds.length > 0) {
      const found = await this.tenantPrisma.client.vehicleType.findMany({
        where: { id: { in: typeIds } },
        select: { id: true, name: true, isArchived: true },
      });
      if (found.length !== typeIds.length) throw new NotFoundException('Vehicle type not found');
      const archived = found.find((type) => type.isArchived);
      if (archived) throw new BadRequestException(archivedTypeMessage(archived.name));
    }

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.parkingPassSettings.upsert({
        where: { propertyId },
        create: { organizationId: this.tenantPrisma.organizationId, propertyId, graceDays: body.graceDays },
        update: { graceDays: body.graceDays },
      });
      await tx.parkingPassPrice.deleteMany({ where: { propertyId, vehicleType: { isArchived: false } } });
      if (body.prices.length > 0) {
        await tx.parkingPassPrice.createMany({
          data: body.prices.map((price) => ({
            organizationId: this.tenantPrisma.organizationId,
            propertyId,
            vehicleTypeId: price.vehicleTypeId,
            amount: new Prisma.Decimal(price.amount.toFixed(2)),
          })),
        });
      }
    });

    return this.getParkingPassPrices(propertyId);
  }

  async getParkingPasses(query: FilterParkingPassesDTO, today = dateOnlyToday()): Promise<ParkingPassResponse[]> {
    const rows = await this.tenantPrisma.client.parkingPass.findMany({
      where: await this.passListWhere(query),
      include: passInclude,
      orderBy: PASS_ORDER,
    });
    return rows.map((row) => toPassResponse(row, today));
  }

  /** One page of the same list, without the payments behind each pass. */
  async getParkingPassPage(
    query: FilterParkingPassesDTO,
    page: number,
    today = dateOnlyToday(),
  ): Promise<PaginatedResponse<ParkingPassListItemResponse>> {
    const { limit } = query;
    const where = await this.passListWhere(query);
    const [rows, total] = await readTogether(this.prisma, this.tenantPrisma.organizationId, (db) => [
      db.parkingPass.findMany({
        where,
        include: passListInclude,
        orderBy: PASS_ORDER,
        skip: (page - 1) * limit,
        take: limit,
      }),
      db.parkingPass.count({ where }),
    ]);
    return toPaginated(
      rows.map((row) => toPassListItem(row, today)),
      total,
      { page, limit },
    );
  }

  private async passListWhere(query: FilterParkingPassesDTO): Promise<Prisma.ParkingPassWhereInput> {
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    return {
      ...(query.propertyId
        ? { propertyId: query.propertyId }
        : scope.isLimited
          ? { propertyId: { in: [...(scope.propertyIds ?? [])] } }
          : {}),
      ...(query.plate ? { plateKey: plateMatchKey(query.plate) } : {}),
    };
  }

  async getParkingPass(id: string, today = dateOnlyToday()): Promise<ParkingPassResponse> {
    return toPassResponse(await this.requirePass(id), today);
  }

  /**
   * One indexed read of the open pass for this property and plate match key.
   * The partial unique index `parking_passes_one_open_per_plate` is that lookup.
   */
  async checkParkingPass(actor: PassActor, propertyId: string, plate: string, today = dateOnlyToday()): Promise<PlateCheckResponse> {
    this.assertCanCheck(actor);
    await this.propertyScope.assertProperty(propertyId);
    const plateKey = this.requirePlateKey(plate);
    const pass = await this.tenantPrisma.client.parkingPass.findFirst({
      where: { propertyId, plateKey, endedAt: null },
      select: passCheckSelect,
    });
    return { plateKey, ...toPassCheck(pass, today) };
  }

  /** The open pass at this property that a tapped card is linked to. An unknown card is `none`, not a 404. */
  async checkParkingPassCard(
    actor: PassActor,
    propertyId: string,
    cardUid: string,
    today = dateOnlyToday(),
  ): Promise<CardCheckResponse> {
    this.assertCanCheck(actor);
    await this.propertyScope.assertProperty(propertyId);
    const pass = await this.tenantPrisma.client.parkingPass.findFirst({
      where: { propertyId, cardUid, endedAt: null },
      select: passCheckSelect,
    });
    return { cardUid, plateDisplay: pass?.plateDisplay ?? null, ...toPassCheck(pass, today) };
  }

  /**
   * A linked pass starts with auto-renew on, and its next month's bill is raised in the same
   * transaction. One sold with a past start date gets every month due since then.
   */
  async sellParkingPass(actor: PassActor, body: SellParkingPassDTO, today = dateOnlyToday()): Promise<ParkingPassResponse> {
    this.assertCanSell(actor);
    const startDay = resolvePaymentDay(actor, body.startDate, body.shiftId, today);
    await this.requireProperty(body.propertyId);
    const plateKey = this.requirePlateKey(body.plate);
    const holder = await this.resolveHolder(body);
    await this.requireLiveVehicleType(body.vehicleTypeId);
    const amount = await this.requirePrice(body.propertyId, body.vehicleTypeId);
    const collected = await this.collectPayment(actor, body.propertyId, body);
    const period = firstPassPeriod(startDay);

    try {
      const created = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const open = await tx.parkingPass.findFirst({
          where: { propertyId: body.propertyId, plateKey, endedAt: null },
          select: { id: true },
        });
        if (open) throw new ConflictException(DUPLICATE_PLATE);
        const pass = await tx.parkingPass.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            propertyId: body.propertyId,
            vehicleTypeId: body.vehicleTypeId,
            plateDisplay: plateDisplay(body.plate),
            plateKey,
            holderName: holder.holderName,
            holderContact: holder.holderContact,
            leaseId: holder.leaseId,
            ownershipId: holder.ownershipId,
            autoRenew: holder.leaseId !== null || holder.ownershipId !== null,
            paidUntil: period.periodEnd,
            payments: {
              create: {
                organizationId: this.tenantPrisma.organizationId,
                amount,
                periodStart: period.periodStart,
                periodEnd: period.periodEnd,
                anchorDay: period.anchorDay,
                ...collected,
                paidAt: backdatedPaidAt(startDay, today),
                takenById: actor.id,
              },
            },
          },
          select: { id: true },
        });
        await syncParkingPassBills(tx, pass.id, today);
        return tx.parkingPass.findUniqueOrThrow({ where: { id: pass.id }, include: passInclude });
      });
      return toPassResponse(created, today);
    } catch (error) {
      throw mapPrismaWriteError(error, DUPLICATE_PLATE);
    }
  }

  /**
   * Adds a month from the paid-through date read under the pass lock. Only the bill for
   * the month this pays is cancelled (or kept for review when it has payments); earlier
   * unpaid months stay owed. The following month is billed when auto-renew is on.
   *
   * A past payment date decides, as of that day, whether the pass continues or starts over.
   */
  async renewParkingPass(
    actor: PassActor,
    id: string,
    body: RenewParkingPassDTO,
    today = dateOnlyToday(),
  ): Promise<ParkingPassResponse> {
    this.assertCanSell(actor);
    const paymentDay = resolvePaymentDay(actor, body.paymentDate, body.shiftId, today);
    const pass = await this.requirePass(id);
    if (pass.endedAt) throw new ConflictException(PASS_ENDED);
    const amount = await this.requirePrice(pass.propertyId, pass.vehicleTypeId);
    const collected = await this.collectPayment(actor, pass.propertyId, body);
    const graceDays = pass.property.parkingPassSettings?.graceDays ?? 0;

    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockParkingPass(tx, pass.id);
      const current = await findBillingPass(tx, pass.id);
      if (current.endedAt) throw new ConflictException(PASS_ENDED);
      // Months that came due before this payment are billed first, so they stay owed.
      await syncParkingPassBills(tx, pass.id, paymentDay);
      const anchorDay = await findPassAnchorDay(tx, pass.id, current.paidUntil);
      const period = renewedPassPeriod({ paidUntil: current.paidUntil, anchorDay }, paymentDay, graceDays);
      await tx.parkingPassPayment.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          passId: pass.id,
          amount,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          anchorDay: period.anchorDay,
          ...collected,
          paidAt: backdatedPaidAt(paymentDay, today),
          takenById: actor.id,
        },
      });
      await tx.parkingPass.update({ where: { id: pass.id }, data: { paidUntil: period.periodEnd } });
      if (paymentDay < today && !passCovers(current.paidUntil, graceDays, paymentDay)) {
        await syncParkingPassBills(tx, pass.id, today, { kind: 'started-over', periodStart: period.periodStart });
      }
      await syncParkingPassBills(tx, pass.id, today, { kind: 'paid-at-counter', periodStart: period.periodStart });
      return tx.parkingPass.findUniqueOrThrow({ where: { id: pass.id }, include: passInclude });
    });
    return toPassResponse(updated, today);
  }

  async changeParkingPassPlate(
    actor: PassActor,
    id: string,
    body: ChangeParkingPassPlateDTO,
    today = dateOnlyToday(),
  ): Promise<ParkingPassResponse> {
    const pass = await this.requirePass(id);
    if (pass.endedAt) throw new ConflictException(PASS_ENDED);
    const plateKey = this.requirePlateKey(body.plate);
    const nextDisplay = plateDisplay(body.plate);
    if (plateKey === pass.plateKey && nextDisplay === pass.plateDisplay) return toPassResponse(pass, today);

    try {
      const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const open = await tx.parkingPass.findFirst({
          where: { propertyId: pass.propertyId, plateKey, endedAt: null, NOT: { id: pass.id } },
          select: { id: true },
        });
        if (open) throw new ConflictException(DUPLICATE_PLATE);
        const row = await tx.parkingPass.update({
          where: { id: pass.id },
          data: { plateDisplay: nextDisplay, plateKey },
          include: passInclude,
        });
        // Open bills follow the plate. A paid bill keeps the plate it was paid under.
        await tx.bill.updateMany({
          where: { parkingPassId: pass.id, status: BillStatus.UNPAID },
          data: { chargeName: passBillLabel(nextDisplay) },
        });
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.PARKING_PASS_PLATE_CHANGED,
          actor: this.auditActor(actor),
          target: { type: AuditTargetType.PARKING_PASS, id: pass.id, label: nextDisplay },
          before: { plateDisplay: pass.plateDisplay, plateKey: pass.plateKey },
          after: { plateDisplay: nextDisplay, plateKey },
        });
        return row;
      });
      return toPassResponse(updated, today);
    } catch (error) {
      throw mapPrismaWriteError(error, DUPLICATE_PLATE);
    }
  }

  /**
   * Links a card and replaces the one the pass had. The unique index on the organization
   * and card keeps a card on one pass, also when two terminals link it at once.
   */
  async linkParkingPassCard(
    actor: PassActor,
    id: string,
    body: LinkParkingPassCardDTO,
  ): Promise<ParkingPassCardResponse> {
    const pass = await this.requirePass(id);
    const { cardUid } = body;
    try {
      await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        await lockParkingPass(tx, pass.id);
        const current = await tx.parkingPass.findUniqueOrThrow({
          where: { id: pass.id },
          select: { cardUid: true, endedAt: true },
        });
        if (current.endedAt) throw new ConflictException(PASS_ENDED);
        if (current.cardUid === cardUid) return;
        await tx.parkingPass.update({ where: { id: pass.id }, data: { cardUid } });
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.PARKING_PASS_CARD_LINKED,
          actor: this.auditActor(actor),
          target: { type: AuditTargetType.PARKING_PASS, id: pass.id, label: pass.plateDisplay },
          before: { cardUid: current.cardUid },
          after: { cardUid },
        });
      });
    } catch (error) {
      throw mapPrismaWriteError(error, CARD_ON_ANOTHER_PASS);
    }
    return { passId: pass.id, cardUid };
  }

  /** A pass with no card is returned as it is. */
  async unlinkParkingPassCard(actor: PassActor, id: string, today = dateOnlyToday()): Promise<ParkingPassResponse> {
    const pass = await this.requirePass(id);
    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockParkingPass(tx, pass.id);
      const current = await tx.parkingPass.findUniqueOrThrow({ where: { id: pass.id }, include: passInclude });
      if (!current.cardUid) return current;
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.PARKING_PASS_CARD_UNLINKED,
        actor: this.auditActor(actor),
        target: { type: AuditTargetType.PARKING_PASS, id: pass.id, label: current.plateDisplay },
        before: { cardUid: current.cardUid },
        after: { cardUid: null },
      });
      return tx.parkingPass.update({ where: { id: pass.id }, data: { cardUid: null }, include: passInclude });
    });
    return toPassResponse(updated, today);
  }

  /**
   * Ending unlinks the pass's card, so the card can go on another pass, and stops future
   * months: an unpaid bill for a month starting after today is cancelled, or stays open
   * for review when it has payments or a submission. Unpaid months that already started
   * stay owed.
   */
  async endParkingPass(actor: PassActor, id: string, body: EndParkingPassDTO, today = dateOnlyToday()): Promise<ParkingPassResponse> {
    const pass = await this.requirePass(id);
    if (pass.endedAt) throw new ConflictException(PASS_ENDED);
    const endedAt = new Date();
    const reason = body.reason.trim();
    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockParkingPass(tx, pass.id);
      const current = await findBillingPass(tx, pass.id);
      if (current.endedAt) throw new ConflictException(PASS_ENDED);
      await tx.parkingPass.update({
        where: { id: pass.id },
        data: { endedAt, endReason: reason, endedById: actor.id, cardUid: null },
      });
      const bills = await syncParkingPassBills(tx, pass.id, today, { kind: 'ended' });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.PARKING_PASS_ENDED,
        actor: this.auditActor(actor),
        target: { type: AuditTargetType.PARKING_PASS, id: pass.id, label: pass.plateDisplay },
        before: { endedAt: null, ...(pass.cardUid && { cardUid: pass.cardUid }) },
        after: {
          endedAt: endedAt.toISOString(),
          endReason: reason,
          ...(bills.cancelledBillIds.length > 0 && { cancelledBillIds: bills.cancelledBillIds }),
          ...(bills.keptBillIds.length > 0 && { keptBillIds: bills.keptBillIds }),
        },
      });
      return tx.parkingPass.findUniqueOrThrow({ where: { id: pass.id }, include: passInclude });
    });
    return toPassResponse(updated, today);
  }

  /**
   * Turning auto-renew on bills the current or next month now, but not the months it was
   * off for. Turning it off cancels the next month's bill if it is not due yet; one with
   * payments or a submission stays open and reads as needing review. Unpaid months
   * already due stay owed.
   */
  async setParkingPassAutoRenew(
    id: string,
    body: SetParkingPassAutoRenewDTO,
    today = dateOnlyToday(),
  ): Promise<ParkingPassResponse> {
    const pass = await this.requirePass(id);
    if (pass.endedAt) throw new ConflictException(PASS_ENDED);
    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockParkingPass(tx, pass.id);
      const current = await findBillingPass(tx, pass.id);
      if (current.endedAt) throw new ConflictException(PASS_ENDED);
      if (body.autoRenew) await assertPassBillable(tx, current, today);
      await tx.parkingPass.update({ where: { id: pass.id }, data: { autoRenew: body.autoRenew } });
      const changed = current.autoRenew !== body.autoRenew;
      await syncParkingPassBills(
        tx,
        pass.id,
        today,
        changed ? { kind: body.autoRenew ? 'auto-renew-on' : 'auto-renew-off' } : undefined,
      );
      return tx.parkingPass.findUniqueOrThrow({ where: { id: pass.id }, include: passInclude });
    });
    return toPassResponse(updated, today);
  }

  /**
   * Bills the next month by hand, for a pass with auto-renew off. Repeating it, or calling
   * it while auto-renew already billed that month, returns the same bill.
   */
  async createParkingPassBill(id: string, today = dateOnlyToday()): Promise<ParkingPassResponse> {
    const pass = await this.requirePass(id);
    if (pass.endedAt) throw new ConflictException(PASS_ENDED);
    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockParkingPass(tx, pass.id);
      const current = await findBillingPass(tx, pass.id);
      if (current.endedAt) throw new ConflictException(PASS_ENDED);
      await assertPassBillable(tx, current, today);
      await syncParkingPassBills(tx, pass.id, today);
      await createNextPassBill(tx, current, today);
      return tx.parkingPass.findUniqueOrThrow({ where: { id: pass.id }, include: passInclude });
    });
    return toPassResponse(updated, today);
  }

  async refundParkingPassPayment(
    actor: PassActor,
    paymentId: string,
    body: RefundParkingPassPaymentDTO,
  ): Promise<ParkingPassRefundResponse> {
    const payment = await this.tenantPrisma.client.parkingPassPayment.findFirst({
      where: { id: paymentId },
      include: {
        refunds: { select: { amount: true } },
        pass: { select: { id: true, propertyId: true, plateDisplay: true } },
      },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    await this.propertyScope.assertProperty(payment.pass.propertyId);
    // Refunding a bill-paid month here would leave its bill paid in full.
    if (payment.billId) throw new ConflictException(BILL_PAID_REFUND_UNSUPPORTED);

    const amount = new Prisma.Decimal(body.amount.toFixed(2));
    const already = payment.refunds.reduce((sum, refund) => sum.add(refund.amount), new Prisma.Decimal(0));
    if (already.add(amount).greaterThan(payment.amount)) {
      throw new BadRequestException('That refund is more than the payment still has.');
    }

    const refund = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const row = await tx.parkingPassRefund.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          paymentId: payment.id,
          amount,
          reason: body.reason.trim(),
          refundedById: actor.id,
        },
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.PARKING_PASS_REFUNDED,
        actor: this.auditActor(actor),
        target: { type: AuditTargetType.PARKING_PASS_PAYMENT, id: payment.id, label: payment.pass.plateDisplay },
        after: { amount: amount.toFixed(2), reason: body.reason.trim(), passId: payment.pass.id },
      });
      return row;
    });

    return {
      id: refund.id,
      amount: refund.amount.toFixed(2),
      reason: refund.reason,
      refundedById: refund.refundedById,
      createdAt: refund.createdAt,
    };
  }

  private async requireProperty(propertyId: string): Promise<void> {
    await this.propertyScope.assertProperty(propertyId);
    const property = await this.tenantPrisma.client.property.findFirst({
      where: { id: propertyId, isArchived: false },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');
  }

  private async requirePass(id: string): Promise<PassRow> {
    const pass = await this.tenantPrisma.client.parkingPass.findFirst({ where: { id }, include: passInclude });
    if (!pass) throw new NotFoundException('Parking pass not found');
    await this.propertyScope.assertProperty(pass.propertyId);
    return pass;
  }

  /** A new pass is never sold for an archived type. Passes already sold keep renewing at their price. */
  private async requireLiveVehicleType(vehicleTypeId: string): Promise<void> {
    const vehicleType = await this.tenantPrisma.client.vehicleType.findFirst({
      where: { id: vehicleTypeId },
      select: { name: true, isArchived: true },
    });
    if (!vehicleType) throw new NotFoundException('Vehicle type not found');
    if (vehicleType.isArchived) throw new BadRequestException(archivedTypeMessage(vehicleType.name));
  }

  private async requirePrice(propertyId: string, vehicleTypeId: string): Promise<Prisma.Decimal> {
    const price = await this.tenantPrisma.client.parkingPassPrice.findUnique({
      where: { propertyId_vehicleTypeId: { propertyId, vehicleTypeId } },
    });
    if (!price) throw new BadRequestException(NO_PASS_PRICE);
    return price.amount;
  }

  private requirePlateKey(plate: string): string {
    const plateKey = plateMatchKey(plate);
    if (!plateKey) throw new BadRequestException('Enter a plate number.');
    return plateKey;
  }

  private assertCanSell(actor: PassActor): void {
    if (actor.audience === 'parking') return;
    if (actor.permissions.includes('parking_passes:sell')) return;
    throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Insufficient permissions' });
  }

  private assertCanCheck(actor: PassActor): void {
    if (actor.audience === 'parking') return;
    if (actor.permissions.includes('parking:view') || actor.permissions.includes('parking_passes:sell')) return;
    throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Insufficient permissions' });
  }

  private async resolveHolder(body: SellParkingPassDTO): Promise<HolderLink> {
    if (body.leaseId && body.ownershipId) {
      throw new BadRequestException('Link a lease or an ownership, not both.');
    }
    if (body.leaseId) {
      const lease = await this.tenantPrisma.client.lease.findFirst({
        where: { id: body.leaseId },
        select: {
          id: true,
          unit: { select: { propertyId: true } },
          resident: { select: { firstName: true, lastName: true, contactNo: true, email: true } },
        },
      });
      if (!lease) throw new NotFoundException('Lease not found');
      if (lease.unit.propertyId !== body.propertyId) {
        throw new BadRequestException('That lease is at another property.');
      }
      return {
        leaseId: lease.id,
        ownershipId: null,
        holderName: normalizePersonName(body.holderName ?? '') || residentName(lease.resident),
        holderContact: contactOf(body.holderContact, lease.resident.contactNo, lease.resident.email),
      };
    }
    if (body.ownershipId) {
      const ownership = await this.tenantPrisma.client.unitOwnership.findFirst({
        where: { id: body.ownershipId },
        select: {
          id: true,
          unit: { select: { propertyId: true } },
          resident: { select: { firstName: true, lastName: true, contactNo: true, email: true } },
        },
      });
      if (!ownership) throw new NotFoundException('Ownership not found');
      if (ownership.unit.propertyId !== body.propertyId) {
        throw new BadRequestException('That ownership is at another property.');
      }
      return {
        leaseId: null,
        ownershipId: ownership.id,
        holderName: normalizePersonName(body.holderName ?? '') || residentName(ownership.resident),
        holderContact: contactOf(body.holderContact, ownership.resident.contactNo, ownership.resident.email),
      };
    }
    const holderName = normalizePersonName(body.holderName ?? '');
    if (!holderName) throw new BadRequestException('Holder name is required.');
    return {
      leaseId: null,
      ownershipId: null,
      holderName,
      holderContact: body.holderContact?.trim() || null,
    };
  }

  private async collectPayment(actor: PassActor, propertyId: string, body: PassPaymentFieldsDTO): Promise<CollectedPayment> {
    const { shiftId } = body;
    if (actor.audience === 'parking' && !shiftId) {
      throw new BadRequestException('An attendant payment needs the open shift.');
    }
    if (actor.audience !== 'parking' && shiftId) {
      throw new BadRequestException('A staff payment does not use a shift.');
    }
    let resolvedShiftId: string | null = null;
    if (shiftId) {
      const shift = await this.tenantPrisma.client.parkingShift.findFirst({
        where: { id: shiftId },
        select: { id: true, status: true, attendantId: true, terminal: { select: { propertyId: true } } },
      });
      if (!shift || shift.attendantId !== actor.id) throw new NotFoundException('Shift not found');
      if (shift.status !== 'OPEN') {
        throw new ConflictException('This shift is closed. Open a new one to keep working.');
      }
      if (shift.terminal.propertyId !== propertyId) {
        throw new BadRequestException('That shift is at another property.');
      }
      resolvedShiftId = shift.id;
    }

    const resolved = await this.destinations.resolvePaymentMethod(propertyId, {
      ...body,
      method: inferPassPaymentMethod(body.method, body.destinationId),
    });
    return {
      method: resolved.method,
      destinationId: resolved.destination?.id ?? null,
      destinationName: resolved.destination?.displayName ?? null,
      checkNumber: resolved.checkNumber,
      checkBank: resolved.checkBank,
      checkDate: resolved.checkDate,
      shiftId: resolvedShiftId,
    };
  }

  private auditActor(actor: PassActor): AuditActor {
    return { id: actor.id, name: actor.name, email: actor.email };
  }
}

/**
 * The Manila day a sale or renewal was paid: today, or the earlier day an admin named. A
 * shift's cash is counted live, so a payment on a shift never carries a date.
 */
function resolvePaymentDay(
  actor: PassActor,
  requested: string | undefined,
  shiftId: string | undefined,
  today: Date,
): Date {
  if (!requested) return today;
  if (shiftId) throw new BadRequestException('A payment on a shift is dated today. Leave the date out.');
  const day = new Date(requested);
  if (day > today) throw new BadRequestException("The date can't be after today.");
  if (day < today && !actor.permissions.includes('parking_passes:administer')) {
    throw new ForbiddenException({
      code: 'FORBIDDEN',
      message: 'Your role can only record a pass payment for today. Ask an admin to enter an earlier date.',
    });
  }
  return day;
}

/** What `paidAt` stores for a past day. Undefined for today, which leaves the column its default of now. */
function backdatedPaidAt(paymentDay: Date, today: Date): Date | undefined {
  return paymentDay < today ? paymentDay : undefined;
}

function toPassCheck(pass: PassCheckRow | null, today: Date): PassCheck {
  const reason = plateCheckReason(pass, pass?.property.parkingPassSettings?.graceDays ?? 0, today);
  return {
    reason,
    valid: reason === 'valid',
    passId: pass?.id ?? null,
    holderName: pass?.holderName ?? null,
    paidUntil: pass ? dayIso(pass.paidUntil) : null,
  };
}

/** Everything about a pass but its payments. */
function toPassFields(row: PassListRow, today: Date): Omit<ParkingPassResponse, 'payments'> {
  const graceDays = row.property.parkingPassSettings?.graceDays ?? 0;
  const valid = row.endedAt === null && passCovers(row.paidUntil, graceDays, today);
  const linked = row.leaseId !== null || row.ownershipId !== null;
  return {
    id: row.id,
    plateDisplay: row.plateDisplay,
    plateKey: row.plateKey,
    holderName: row.holderName,
    holderContact: row.holderContact,
    propertyId: row.propertyId,
    propertyName: row.property.name,
    vehicleTypeId: row.vehicleTypeId,
    vehicleTypeName: row.vehicleType.name,
    leaseId: row.leaseId,
    ownershipId: row.ownershipId,
    paidUntil: dayIso(row.paidUntil),
    graceDays,
    valid,
    autoRenew: linked && row.autoRenew,
    endedAt: row.endedAt,
    endReason: row.endReason,
    cardUid: row.cardUid,
    openBills: row.bills.map((bill) => toPassBillResponse(bill, row, today)),
  };
}

function toPassListItem(row: PassListRow, today: Date): ParkingPassListItemResponse {
  const latest = row.payments.at(-1);
  // Paid months are in order of their start, so of two that end together the later one counts.
  const lastToEnd = row.payments.reduce<PassListRow['payments'][number] | null>(
    (last, payment) => (last && last.periodEnd > payment.periodEnd ? last : payment),
    null,
  );
  return {
    ...toPassFields(row, today),
    latestPayment: latest ? { amount: latest.amount.toFixed(2), paidAt: latest.paidAt } : null,
    anchorDay: lastToEnd?.anchorDay ?? null,
    hasUnrefundedPayment: row.payments.some((payment) => payment.amount.greaterThan(refundedAmount(payment))),
  };
}

function refundedAmount(payment: { refunds: { amount: Prisma.Decimal }[] }): Prisma.Decimal {
  return payment.refunds.reduce((sum, refund) => sum.add(refund.amount), ZERO);
}

function toPassResponse(row: PassRow, today: Date): ParkingPassResponse {
  return {
    ...toPassFields(row, today),
    payments: row.payments.map((payment) => {
      const refunded = refundedAmount(payment);
      return {
        id: payment.id,
        amount: payment.amount.toFixed(2),
        periodStart: dayIso(payment.periodStart),
        periodEnd: dayIso(payment.periodEnd),
        method: payment.method,
        destinationId: payment.destinationId,
        destinationName: payment.destinationName,
        checkNumber: payment.checkNumber,
        checkBank: payment.checkBank,
        checkDate: payment.checkDate ? dayIso(payment.checkDate) : null,
        takenById: payment.takenById,
        shiftId: payment.shiftId,
        billId: payment.billId,
        anchorDay: payment.anchorDay,
        refundedAmount: refunded.toFixed(2),
        paidAt: payment.paidAt,
        createdAt: payment.createdAt,
        refunds: payment.refunds.map((refund) => ({
          id: refund.id,
          amount: refund.amount.toFixed(2),
          reason: refund.reason,
          refundedById: refund.refundedById,
          createdAt: refund.createdAt,
        })),
      };
    }),
  };
}

function toPassBillResponse(bill: PassListRow['bills'][number], pass: PassListRow, today: Date): ParkingPassBillResponse {
  const { paid, balance } = billBalance({
    amount: bill.amount,
    payments: bill.payments.filter((payment) => payment.voidedAt === null),
  });
  const reviewReason = passBillReviewReason(
    {
      id: bill.id,
      billingPeriod: bill.billingPeriod ?? bill.dueDate,
      dueDate: bill.dueDate,
      hasActivity: bill.payments.length > 0 || bill._count.submissions > 0,
    },
    { endDay: pass.endedAt && manilaDay(pass.endedAt), autoRenew: pass.autoRenew, paid: pass.payments },
    today,
  );
  return {
    id: bill.id,
    amount: bill.amount.toFixed(2),
    paidAmount: paid.toFixed(2),
    balance: balance.toFixed(2),
    dueDate: dayIso(bill.dueDate),
    billingPeriod: bill.billingPeriod ? dayIso(bill.billingPeriod) : null,
    needsReview: reviewReason !== null,
    reviewReason,
  };
}

function dayIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function residentName(resident: { firstName: string; lastName: string }): string {
  return `${resident.firstName} ${resident.lastName}`.trim();
}

function contactOf(typed: string | undefined, contactNo: string | null, email: string | null): string | null {
  const explicit = typed?.trim();
  if (explicit) return explicit;
  return contactNo?.trim() || email?.trim() || null;
}
