import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BillStatus,
  BillType,
  KitEventStatus,
  Payment,
  PaymentSource,
  Prisma,
} from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { overdueBillFilter } from '../../common/utils/lease-filters.util';
import { CONFIRMED_PAYMENT_WHERE } from '../../common/constants/confirmed-payment.const';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { rentOverdueKey } from '../kit/kit-event.util';
import { CreatePaymentDTO } from './dto/create-payment.dto';
import { VoidPaymentDTO } from './dto/void-payment.dto';

/**
 * Retires Kit's overdue notice for a tenant whose rent bill just got settled —
 * but only when nothing else of theirs is still overdue. The notice is merged
 * per tenant (kit-event.util.ts), so paying off one of two overdue bills must
 * refresh the picture, not silently close a notice about a debt that is only
 * half gone.
 *
 * Kit's own sweep would catch this anyway, but not until 03:00 — long enough
 * for a manager who settled a bill at breakfast to be told all day that they
 * hadn't. Leaving the figures themselves stale until that sweep is the same
 * tradeoff the sweep already makes for every other row ("5 days overdue"
 * becomes "6" only once a day) — this only closes the notice the moment it
 * stops being true, it does not keep it live.
 *
 * A pure key builder is imported rather than the Kit service, so bills gain no
 * dependency on the Kit module.
 */
export async function retireOverdueNotice(
  tx: Prisma.TransactionClient,
  tenantId: string,
  settledBillId: string,
): Promise<void> {
  const stillOverdue = await tx.bill.count({
    where: {
      ...overdueBillFilter(dateOnlyToday()),
      type: BillType.RENT,
      id: { not: settledBillId },
      lease: { tenantId },
    },
  });
  if (stillOverdue > 0) return;

  await tx.kitEvent.updateMany({
    where: { dedupeKey: rentOverdueKey(tenantId), status: KitEventStatus.ACTIVE },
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

export async function lockBill(tx: Prisma.TransactionClient, billId: string): Promise<void> {
  // ids are TEXT (Prisma String @default(uuid())), not Postgres uuid.
  await tx.$executeRaw`SELECT 1 FROM bills WHERE id = ${billId} FOR UPDATE`;
}

export async function recomputeBillSettlement(
  tx: Prisma.TransactionClient,
  billId: string,
): Promise<void> {
  const bill = await tx.bill.findFirstOrThrow({
    where: { id: billId },
    include: { lease: { select: { tenantId: true } } },
  });
  const paid = await sumConfirmedPayments(tx, billId);
  if (paid.gte(bill.amount)) {
    if (bill.status !== BillStatus.PAID) {
      await tx.bill.update({
        where: { id: billId },
        data: { status: BillStatus.PAID, paidAt: new Date() },
      });
    }
    await retireOverdueNotice(tx, bill.lease.tenantId, billId);
    return;
  }

  if (bill.status === BillStatus.PAID) {
    await tx.bill.update({
      where: { id: billId },
      data: { status: BillStatus.UNPAID, paidAt: null },
    });
  }
}

export interface PaymentResponse {
  id: string;
  amount: Prisma.Decimal;
  paidOn: Date;
  method: Payment['method'];
  referenceNo: string | null;
  notes: string | null;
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

export function toPaymentResponse(payment: Payment): PaymentResponse {
  return {
    id: payment.id,
    amount: payment.amount,
    paidOn: payment.paidOn,
    method: payment.method,
    referenceNo: payment.referenceNo,
    notes: payment.notes,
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
  ) {}

  async recordPayment(
    billId: string,
    body: CreatePaymentDTO,
    actorUserId: string,
    receipt?: Express.Multer.File,
  ): Promise<PaymentResponse> {
    const memo = body.notes.trim();
    if (!memo) throw new UnprocessableEntityException('A collection memo is required');

    const bill = await this.tenantPrisma.client.bill.findFirst({ where: { id: billId } });
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.status === BillStatus.PAID) {
      throw new ConflictException('Bill is already settled');
    }

    const receiptKey = receipt ? await this.storage.uploadObject(receipt, 'payment-receipts') : null;
    try {
      const payment = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        await lockBill(tx, billId);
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
            method: body.method,
            referenceNo: body.referenceNo?.trim() || null,
            notes: memo,
            receiptKey,
            source: PaymentSource.STAFF,
            createdByUserId: actorUserId,
          },
        });

        await recomputeBillSettlement(tx, billId);
        return created;
      });
      return toPaymentResponse(payment);
    } catch (error) {
      if (receiptKey) await this.storage.deleteObject(receiptKey);
      throw error;
    }
  }

  async getBillPayments(billId: string): Promise<PaymentResponse[]> {
    const bill = await this.tenantPrisma.client.bill.findFirst({ where: { id: billId }, select: { id: true } });
    if (!bill) throw new NotFoundException('Bill not found');

    const payments = await this.tenantPrisma.client.payment.findMany({
      where: { billId },
      orderBy: { paidOn: 'desc' },
    });
    return payments.map(toPaymentResponse);
  }

  async getPayment(id: string): Promise<Payment> {
    const payment = await this.tenantPrisma.client.payment.findFirst({ where: { id } });
    if (!payment) throw new NotFoundException('Payment not found');
    return payment;
  }

  async voidPayment(id: string, body: VoidPaymentDTO, actorUserId: string): Promise<PaymentResponse> {
    const existing = await this.tenantPrisma.client.payment.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Payment not found');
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
      });
      await recomputeBillSettlement(tx, existing.billId);
      return updated;
    });

    return toPaymentResponse(payment);
  }
}
