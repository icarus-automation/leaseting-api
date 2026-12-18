import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  AuditAction,
  AuditTargetType,
  BillStatus,
  BillType,
  KitEventStatus,
  Payment,
  PaymentMethod,
  PaymentSource,
  PaymentSubmissionStatus,
  Prisma,
} from '@prisma/client';

import { MAX_IDEMPOTENCY_KEY_LENGTH } from '../maintenance-requests/maintenance-request.constants';
import { isoDay, money } from '../audit-events/audit-display';
import { allocateAcknowledgementNo } from './acknowledgement-number';
import { emailPaymentReceipt, emailPaymentVoided } from './payment-email';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { dateOnlyToday } from '../../common/utils/date.util';
import { overdueBillFilter } from '../leases/lease-filters.util';
import { billSourceUnit, billSourceUnitSelect } from './bill-source';
import { CONFIRMED_PAYMENT_WHERE } from './confirmed-payment.const';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { rentOverdueKey } from '../kit/rules/kit-event.util';
import { reopenParkingPassBill, settleParkingPassBill } from '../parking-passes/parking-pass-billing';
import {
  PAYMENT_DESTINATION_SUMMARY_SELECT,
  PaymentDestinationsService,
  type PaymentDestinationSummary,
} from '../payment-destinations/payment-destinations.service';
import { holdDepositPayment, reverseDepositPayment, toDepositActor } from '../deposits/deposit-ledger';
import { CANCELLED_BILL_REFUSAL } from './bill-cancellation';
import { CreatePaymentDTO } from './dto/create-payment.dto';
import { VoidPaymentDTO } from './dto/void-payment.dto';

export async function retireOverdueNotice(
  tx: Prisma.TransactionClient,
  residentId: string,
  settledBillId: string,
): Promise<void> {
  const stillOverdue = await tx.bill.count({
    where: {
      ...overdueBillFilter(dateOnlyToday()),
      type: BillType.RENT,
      id: { not: settledBillId },
      residentId,
    },
  });
  if (stillOverdue > 0) return;

  await tx.kitEvent.updateMany({
    where: { dedupeKey: rentOverdueKey(residentId), status: KitEventStatus.ACTIVE },
    data: { status: KitEventStatus.RESOLVED, resolvedAt: new Date() },
  });
}

export async function sumConfirmedPayments(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<Prisma.Decimal> {
  const { _sum } = await tx.payment.aggregate({
    where: { billId, ...CONFIRMED_PAYMENT_WHERE },
    _sum: { amount: true },
  });
  return _sum.amount ?? new Prisma.Decimal(0);
}

const billPropertySelect = billSourceUnitSelect({ propertyId: true });

export async function lockBill(tx: Prisma.TransactionClient, billId: string): Promise<void> {
  // ids are TEXT (Prisma String @default(uuid())), not Postgres uuid.
  await tx.$executeRaw`SELECT 1 FROM bills WHERE id = ${billId} FOR UPDATE`;
}

/** For money paths, under the bill's lock: a bill cancelled since it was read takes no payment. */
export async function assertBillNotCancelled(tx: Prisma.TransactionClient, billId: string): Promise<void> {
  const bill = await tx.bill.findUnique({ where: { id: billId }, select: { status: true } });
  if (bill?.status === BillStatus.CANCELLED) throw new ConflictException(CANCELLED_BILL_REFUSAL);
}

/**
 * Every bill payment path (staff payment, approved submission, void) ends here, so a
 * PARKING_PASS bill extends its pass when it becomes paid and takes that month back when
 * a void reopens it.
 */
export async function recomputeBillSettlement(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<void> {
  const bill = await tx.bill.findFirstOrThrow({ where: { id: billId } });
  // Never reopened or settled: a cancelled bill has no payments and owes nothing.
  if (bill.status === BillStatus.CANCELLED) return;
  const paid = await sumConfirmedPayments(tx, billId);
  if (paid.gte(bill.amount)) {
    if (bill.status !== BillStatus.PAID) {
      await tx.bill.update({
        where: { id: billId },
        data: { status: BillStatus.PAID, paidAt: new Date() },
      });
      await settleParkingPassBill(tx, bill);
    }
    await retireOverdueNotice(tx, bill.residentId, billId);
    return;
  }

  if (bill.status === BillStatus.PAID) {
    await tx.bill.update({
      where: { id: billId },
      data: { status: BillStatus.UNPAID, paidAt: null },
    });
    await reopenParkingPassBill(tx, bill);
  }
}

/** Include on any payment read that is turned into a PaymentResponse. */
export const PAYMENT_DESTINATION_INCLUDE = {
  destination: { select: PAYMENT_DESTINATION_SUMMARY_SELECT },
} as const;

export type PaymentWithDestination = Payment & { destination?: PaymentDestinationSummary | null };

export interface PaymentResponse {
  id: string;
  amount: Prisma.Decimal;
  paidOn: Date;
  method: Payment['method'];
  /** Set on ONLINE payments; null on cash, check, and online payments recorded before destinations were linked. */
  destinationId: string | null;
  destination: PaymentDestinationSummary | null;
  checkNumber: string | null;
  checkBank: string | null;
  checkDate: Date | null;
  referenceNo: string | null;
  notes: string | null;
  acknowledgementNo: string;
  hasReceipt: boolean;
  source: PaymentSource;
  isVoided: boolean;
  voidedAt: Date | null;
  voidReason: string | null;
  createdByUserId: string | null;
  billId: string;
  submissionId: string | null;
  createdAt: Date;
}

export function toPaymentResponse(payment: PaymentWithDestination): PaymentResponse {
  return {
    id: payment.id,
    amount: payment.amount,
    paidOn: payment.paidOn,
    method: payment.method,
    destinationId: payment.destinationId,
    destination: payment.destination ?? null,
    checkNumber: payment.checkNumber,
    checkBank: payment.checkBank,
    checkDate: payment.checkDate,
    referenceNo: payment.referenceNo,
    notes: payment.notes,
    acknowledgementNo: payment.acknowledgementNo,
    hasReceipt: Boolean(payment.receiptKey),
    source: payment.source,
    isVoided: payment.voidedAt !== null,
    voidedAt: payment.voidedAt,
    voidReason: payment.voidReason,
    createdByUserId: payment.createdByUserId,
    billId: payment.billId,
    submissionId: payment.submissionId,
    createdAt: payment.createdAt,
  };
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
    private readonly destinations: PaymentDestinationsService,
    private readonly audit: AuditEventsService,
  ) {}

  async recordPayment(
    billId: string,
    body: CreatePaymentDTO,
    actorUserId: string,
    receipt?: Express.Multer.File,
    actor: AuditActor | null = null,
    idempotencyKey?: string,
  ): Promise<PaymentResponse> {
    const memo = body.notes.trim();
    if (!memo) throw new UnprocessableEntityException('A collection memo is required');
    const replayKey = readIdempotencyKey(idempotencyKey);
    if (body.paidOn.slice(0, 10) > dateOnlyToday().toISOString().slice(0, 10)) {
      throw new UnprocessableEntityException('paidOn cannot be after today');
    }

    const bill = await this.tenantPrisma.client.bill.findFirst({ where: { id: billId }, include: billPropertySelect });
    if (!bill) throw new NotFoundException('Bill not found');
    const propertyId = billSourceUnit(bill).propertyId;
    await this.propertyScope.assertProperty(propertyId);
    if (bill.status === BillStatus.PAID) {
      throw new ConflictException('Bill is already settled');
    }
    if (bill.status === BillStatus.CANCELLED) throw new ConflictException(CANCELLED_BILL_REFUSAL);
    const collected = await this.destinations.resolvePaymentMethod(propertyId, body);

    const receiptKey = receipt ? await this.storage.uploadObject(receipt, 'payment-receipts') : null;
    try {
      const payment = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        await lockBill(tx, billId);
        const replay = await this.findIdempotentPayment(tx, replayKey);
        if (replay) {
          if (replay.billId !== billId) {
            throw new ConflictException('This Idempotency-Key was already used on a different bill.');
          }
          return replay;
        }
        await assertBillNotCancelled(tx, billId);
        await this.assertNoPendingProof(tx, billId, body.confirmPendingProof === true);
        const paid = await sumConfirmedPayments(tx, billId);
        const amount = new Prisma.Decimal(body.amount);
        if (paid.plus(amount).greaterThan(bill.amount)) {
          const balance = bill.amount.minus(paid);
          throw new ConflictException(`Payment exceeds the remaining balance of ${balance.toFixed(2)}`);
        }

        const created = await tx.payment.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            billId,
            amount,
            paidOn: new Date(body.paidOn),
            method: collected.method,
            destinationId: collected.destination?.id ?? null,
            checkNumber: collected.checkNumber,
            checkBank: collected.checkBank,
            checkDate: collected.checkDate,
            referenceNo: body.referenceNo?.trim() || null,
            acknowledgementNo: await allocateAcknowledgementNo(tx, this.tenantPrisma.organizationId),
            idempotencyKey: replayKey,
            notes: memo,
            receiptKey,
            source: PaymentSource.STAFF,
            createdByUserId: actorUserId,
          },
          include: PAYMENT_DESTINATION_INCLUDE,
        });

        await recomputeBillSettlement(tx, billId);
        await holdDepositPayment(tx, created, toDepositActor(actor, actorUserId));
        await emailPaymentReceipt(tx, this.tenantPrisma.organizationId, created);
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.PAYMENT_RECORDED,
          actor,
          target: { type: AuditTargetType.PAYMENT, id: created.id, label: paymentLabel(created.amount, created.method) },
          propertyId,
          after: {
            amount: money(created.amount),
            method: paymentMethodWord(created.method),
            paidOn: isoDay(created.paidOn),
            status: 'Recorded',
          },
        });
        return created;
      });
      return toPaymentResponse(payment);
    } catch (error) {
      if (receiptKey) await this.storage.deleteObject(receiptKey);
      if (replayKey && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.tenantPrisma.client.payment.findFirst({
          where: { organizationId: this.tenantPrisma.organizationId, idempotencyKey: replayKey },
          include: PAYMENT_DESTINATION_INCLUDE,
        });
        if (existing?.billId === billId) return toPaymentResponse(existing);
        if (existing) throw new ConflictException('This Idempotency-Key was already used on a different bill.');
      }
      throw error;
    }
  }

  async getBillPayments(billId: string): Promise<PaymentResponse[]> {
    const bill = await this.tenantPrisma.client.bill.findFirst({
      where: { id: billId },
      select: { id: true, ...billPropertySelect },
    });
    if (!bill) throw new NotFoundException('Bill not found');
    await this.propertyScope.assertProperty(billSourceUnit(bill).propertyId);

    const payments = await this.tenantPrisma.client.payment.findMany({
      where: { billId },
      orderBy: { paidOn: 'desc' },
      include: PAYMENT_DESTINATION_INCLUDE,
    });
    return payments.map(toPaymentResponse);
  }

  async getPayment(id: string): Promise<Payment> {
    return (await this.loadPayment(id)).payment;
  }

  async voidPayment(
    id: string,
    body: VoidPaymentDTO,
    actorUserId: string,
    actor: AuditActor | null = null,
  ): Promise<PaymentResponse> {
    const { payment: existing, propertyId } = await this.loadPayment(id);
    if (existing.voidedAt) {
      throw new ConflictException('Payment is already voided');
    }

    const reason = body.reason.trim();
    if (!reason) throw new UnprocessableEntityException('A void reason is required');

    const payment = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockBill(tx, existing.billId);
      const current = await tx.payment.findFirst({ where: { id } });
      if (!current) throw new NotFoundException('Payment not found');
      if (current.voidedAt) throw new ConflictException('Payment is already voided');

      const updated = await tx.payment.update({
        where: { id },
        data: {
          voidedAt: new Date(),
          voidedByUserId: actorUserId,
          voidReason: reason,
        },
        include: PAYMENT_DESTINATION_INCLUDE,
      });
      await recomputeBillSettlement(tx, existing.billId);
      await reverseDepositPayment(tx, updated.id, {
        on: dateOnlyToday(),
        reason,
        actor: toDepositActor(actor, actorUserId),
      });
      if (updated.acknowledgementNo) {
        await emailPaymentVoided(tx, this.tenantPrisma.organizationId, {
          id: updated.id,
          billId: updated.billId,
          amount: updated.amount,
          paidOn: updated.paidOn,
          acknowledgementNo: updated.acknowledgementNo,
          voidReason: reason,
        });
      }
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.PAYMENT_VOIDED,
        actor,
        target: { type: AuditTargetType.PAYMENT, id: updated.id, label: paymentLabel(updated.amount, updated.method) },
        propertyId,
        before: { status: 'Recorded', amount: money(updated.amount) },
        after: { status: 'Voided' },
      });
      return updated;
    });

    return toPaymentResponse(payment);
  }

  private async findIdempotentPayment(
    tx: Prisma.TransactionClient,
    idempotencyKey: string | null,
  ): Promise<PaymentWithDestination | null> {
    if (!idempotencyKey) return null;
    return tx.payment.findFirst({
      where: { organizationId: this.tenantPrisma.organizationId, idempotencyKey },
      include: PAYMENT_DESTINATION_INCLUDE,
    });
  }

  private async assertNoPendingProof(
    tx: Prisma.TransactionClient,
    billId: string,
    confirmPendingProof: boolean,
  ): Promise<void> {
    const pending = await tx.paymentSubmission.findFirst({
      where: { billId, status: PaymentSubmissionStatus.PENDING_REVIEW },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, amount: true, paidOn: true },
    });
    if (!pending || confirmPendingProof) return;
    throw new ConflictException({
      message: 'A Residence Care proof for this bill is still awaiting review. Confirm to record this payment anyway.',
      pendingProof: {
        id: pending.id,
        amount: pending.amount.toFixed(2),
        paidOn: pending.paidOn.toISOString().slice(0, 10),
      },
    });
  }

  private async loadPayment(id: string): Promise<{ payment: Payment; propertyId: string }> {
    const found = await this.tenantPrisma.client.payment.findFirst({
      where: { id },
      include: { bill: { select: billPropertySelect } },
    });
    if (!found) throw new NotFoundException('Payment not found');
    const { bill, ...payment } = found;
    const propertyId = billSourceUnit(bill).propertyId;
    await this.propertyScope.assertProperty(propertyId);
    return { payment, propertyId };
  }
}

export function paymentMethodWord(method: PaymentMethod): string {
  if (method === PaymentMethod.CASH) return 'Cash';
  if (method === PaymentMethod.CHECK) return 'Check';
  if (method === PaymentMethod.DEPOSIT) return 'Deposit';
  return 'Online';
}

export function paymentLabel(amount: Prisma.Decimal, method: PaymentMethod): string {
  return `${paymentMethodWord(method)} ${amount.toFixed(2)}`;
}

function readIdempotencyKey(idempotencyKey: string | undefined): string | null {
  const key = idempotencyKey?.trim() ?? '';
  if (!key) return null;
  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new BadRequestException(`Idempotency-Key must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters.`);
  }
  return key;
}
