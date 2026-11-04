import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, AuditTargetType, PaymentMethod, Prisma } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { Audience } from '../../core/auth/organization-roles';
import { Permission } from '../../core/auth/permissions';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { PaymentDestinationsService } from '../payment-destinations/payment-destinations.service';
import { ChangeParkingPassPlateDTO } from './dto/change-parking-pass-plate.dto';
import { EndParkingPassDTO } from './dto/end-parking-pass.dto';
import { FilterParkingPassesDTO } from './dto/filter-parking-passes.dto';
import { RefundParkingPassPaymentDTO } from './dto/refund-parking-pass-payment.dto';
import { RenewParkingPassDTO } from './dto/renew-parking-pass.dto';
import { ReplaceParkingPassPricesDTO } from './dto/replace-parking-pass-prices.dto';
import { SellParkingPassDTO } from './dto/sell-parking-pass.dto';
import {
  PlateCheckReason,
  firstPassPeriod,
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
  takenById: string;
  shiftId: string | null;
  refundedAmount: string;
  refunds: ParkingPassRefundResponse[];
  createdAt: Date;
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
  endedAt: Date | null;
  endReason: string | null;
  payments: ParkingPassPaymentResponse[];
}

export interface PlateCheckResponse {
  plateKey: string;
  reason: PlateCheckReason;
  valid: boolean;
  passId: string | null;
  holderName: string | null;
  paidUntil: string | null;
}

const DUPLICATE_PLATE = 'This plate already has a pass at this property.';
const NO_PRICE = 'This vehicle type has no monthly pass price at this property.';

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
} satisfies Prisma.ParkingPassInclude;

type PassRow = Prisma.ParkingPassGetPayload<{ include: typeof passInclude }>;

interface HolderLink {
  leaseId: string | null;
  ownershipId: string | null;
  holderName: string;
  holderContact: string | null;
}

interface CollectedPayment {
  method: PaymentMethod;
  destinationId: string | null;
  destinationName: string | null;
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

  async getParkingPassPrices(propertyId: string): Promise<ParkingPassPricesResponse> {
    await this.requireProperty(propertyId);
    const [settings, prices] = await Promise.all([
      this.tenantPrisma.client.parkingPassSettings.findUnique({ where: { propertyId } }),
      this.tenantPrisma.client.parkingPassPrice.findMany({
        where: { propertyId },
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
        select: { id: true },
      });
      if (found.length !== typeIds.length) throw new NotFoundException('Vehicle type not found');
    }

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.parkingPassSettings.upsert({
        where: { propertyId },
        create: { organizationId: this.tenantPrisma.organizationId, propertyId, graceDays: body.graceDays },
        update: { graceDays: body.graceDays },
      });
      await tx.parkingPassPrice.deleteMany({ where: { propertyId } });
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
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const rows = await this.tenantPrisma.client.parkingPass.findMany({
      where: {
        ...(query.propertyId
          ? { propertyId: query.propertyId }
          : scope.isLimited
            ? { propertyId: { in: [...(scope.propertyIds ?? [])] } }
            : {}),
        ...(query.plate ? { plateKey: plateMatchKey(query.plate) } : {}),
      },
      include: passInclude,
      orderBy: [{ paidUntil: 'desc' }, { plateDisplay: 'asc' }],
    });
    return rows.map((row) => this.toPass(row, today));
  }

  async getParkingPass(id: string, today = dateOnlyToday()): Promise<ParkingPassResponse> {
    return this.toPass(await this.requirePass(id), today);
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
      select: {
        id: true,
        holderName: true,
        paidUntil: true,
        property: { select: { parkingPassSettings: { select: { graceDays: true } } } },
      },
    });
    const reason = plateCheckReason(
      pass ? { paidUntil: pass.paidUntil } : null,
      pass?.property.parkingPassSettings?.graceDays ?? 0,
      today,
    );
    return {
      plateKey,
      reason,
      valid: reason === 'valid',
      passId: pass?.id ?? null,
      holderName: pass?.holderName ?? null,
      paidUntil: pass ? dayIso(pass.paidUntil) : null,
    };
  }

  async sellParkingPass(actor: PassActor, body: SellParkingPassDTO, today = dateOnlyToday()): Promise<ParkingPassResponse> {
    this.assertCanSell(actor);
    await this.requireProperty(body.propertyId);
    const plateKey = this.requirePlateKey(body.plate);
    const holder = await this.resolveHolder(body);
    const amount = await this.requirePrice(body.propertyId, body.vehicleTypeId);
    const collected = await this.collectPayment(actor, body.propertyId, body.destinationId, body.shiftId);
    const period = firstPassPeriod(today);

    try {
      const created = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const open = await tx.parkingPass.findFirst({
          where: { propertyId: body.propertyId, plateKey, endedAt: null },
          select: { id: true },
        });
        if (open) throw new ConflictException(DUPLICATE_PLATE);
        return tx.parkingPass.create({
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
            paidUntil: period.periodEnd,
            payments: {
              create: {
                organizationId: this.tenantPrisma.organizationId,
                amount,
                periodStart: period.periodStart,
                periodEnd: period.periodEnd,
                method: collected.method,
                destinationId: collected.destinationId,
                destinationName: collected.destinationName,
                takenById: actor.id,
                shiftId: collected.shiftId,
              },
            },
          },
          include: passInclude,
        });
      });
      return this.toPass(created, today);
    } catch (error) {
      throw mapPrismaWriteError(error, DUPLICATE_PLATE);
    }
  }

  async renewParkingPass(
    actor: PassActor,
    id: string,
    body: RenewParkingPassDTO,
    today = dateOnlyToday(),
  ): Promise<ParkingPassResponse> {
    this.assertCanSell(actor);
    const pass = await this.requirePass(id);
    if (pass.endedAt) throw new ConflictException('This pass has ended.');
    const amount = await this.requirePrice(pass.propertyId, pass.vehicleTypeId);
    const collected = await this.collectPayment(actor, pass.propertyId, body.destinationId, body.shiftId);
    const graceDays = pass.property.parkingPassSettings?.graceDays ?? 0;
    const period = renewedPassPeriod(pass.paidUntil, today, graceDays);

    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.parkingPassPayment.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          passId: pass.id,
          amount,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          method: collected.method,
          destinationId: collected.destinationId,
          destinationName: collected.destinationName,
          takenById: actor.id,
          shiftId: collected.shiftId,
        },
      });
      return tx.parkingPass.update({
        where: { id: pass.id },
        data: { paidUntil: period.periodEnd },
        include: passInclude,
      });
    });
    return this.toPass(updated, today);
  }

  async changeParkingPassPlate(
    actor: PassActor,
    id: string,
    body: ChangeParkingPassPlateDTO,
    today = dateOnlyToday(),
  ): Promise<ParkingPassResponse> {
    const pass = await this.requirePass(id);
    if (pass.endedAt) throw new ConflictException('This pass has ended.');
    const plateKey = this.requirePlateKey(body.plate);
    const nextDisplay = plateDisplay(body.plate);
    if (plateKey === pass.plateKey && nextDisplay === pass.plateDisplay) return this.toPass(pass, today);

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
      return this.toPass(updated, today);
    } catch (error) {
      throw mapPrismaWriteError(error, DUPLICATE_PLATE);
    }
  }

  async endParkingPass(actor: PassActor, id: string, body: EndParkingPassDTO, today = dateOnlyToday()): Promise<ParkingPassResponse> {
    const pass = await this.requirePass(id);
    if (pass.endedAt) throw new ConflictException('This pass has ended.');
    const endedAt = new Date();
    const updated = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const row = await tx.parkingPass.update({
        where: { id: pass.id },
        data: { endedAt, endReason: body.reason.trim(), endedById: actor.id },
        include: passInclude,
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.PARKING_PASS_ENDED,
        actor: this.auditActor(actor),
        target: { type: AuditTargetType.PARKING_PASS, id: pass.id, label: pass.plateDisplay },
        before: { endedAt: null },
        after: { endedAt: endedAt.toISOString(), endReason: body.reason.trim() },
      });
      return row;
    });
    return this.toPass(updated, today);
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

  private async requirePrice(propertyId: string, vehicleTypeId: string): Promise<Prisma.Decimal> {
    const price = await this.tenantPrisma.client.parkingPassPrice.findUnique({
      where: { propertyId_vehicleTypeId: { propertyId, vehicleTypeId } },
    });
    if (!price) throw new BadRequestException(NO_PRICE);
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
        holderName: body.holderName?.trim() || residentName(lease.resident),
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
        holderName: body.holderName?.trim() || residentName(ownership.resident),
        holderContact: contactOf(body.holderContact, ownership.resident.contactNo, ownership.resident.email),
      };
    }
    const holderName = body.holderName?.trim() ?? '';
    if (!holderName) throw new BadRequestException('Holder name is required.');
    return {
      leaseId: null,
      ownershipId: null,
      holderName,
      holderContact: body.holderContact?.trim() || null,
    };
  }

  private async collectPayment(
    actor: PassActor,
    propertyId: string,
    destinationId: string | undefined,
    shiftId: string | undefined,
  ): Promise<CollectedPayment> {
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

    if (!destinationId) {
      return { method: PaymentMethod.CASH, destinationId: null, destinationName: null, shiftId: resolvedShiftId };
    }
    const available = await this.destinations.getEffectiveDestinations(propertyId);
    const destination = available.find((row) => row.id === destinationId);
    if (!destination) throw new BadRequestException('That payment destination is not available at this property.');
    return {
      method: destination.method,
      destinationId: destination.id,
      destinationName: destination.displayName,
      shiftId: resolvedShiftId,
    };
  }

  private auditActor(actor: PassActor): AuditActor {
    return { id: actor.id, name: actor.name, email: actor.email };
  }

  private toPass(row: PassRow, today: Date): ParkingPassResponse {
    const graceDays = row.property.parkingPassSettings?.graceDays ?? 0;
    const valid = row.endedAt === null && passCovers(row.paidUntil, graceDays, today);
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
      endedAt: row.endedAt,
      endReason: row.endReason,
      payments: row.payments.map((payment) => {
        const refunded = payment.refunds.reduce((sum, refund) => sum.add(refund.amount), new Prisma.Decimal(0));
        return {
          id: payment.id,
          amount: payment.amount.toFixed(2),
          periodStart: dayIso(payment.periodStart),
          periodEnd: dayIso(payment.periodEnd),
          method: payment.method,
          destinationId: payment.destinationId,
          destinationName: payment.destinationName,
          takenById: payment.takenById,
          shiftId: payment.shiftId,
          refundedAmount: refunded.toFixed(2),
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
