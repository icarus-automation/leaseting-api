import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, KitEventStatus, Payment, PaymentMethod, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { rentOverdueKey } from '../kit/kit-event.util';
import { CreatePaymentDTO } from './dto/create-payment.dto';

/**
 * Retires Kit's overdue notice for a bill that has just been settled.
 *
 * Kit's own sweep would resolve this, but not until 03:00 — long enough for a
 * manager who settled a bill at breakfast to be told all day that they hadn't.
 * A pure key builder is imported rather than the Kit service, so bills gain no
 * dependency on the Kit module.
 */
async function retireOverdueNotice(tx: Prisma.TransactionClient, billId: string): Promise<void> {
  await tx.kitEvent.updateMany({
    where: { dedupeKey: rentOverdueKey(billId), status: KitEventStatus.ACTIVE },
    data: { status: KitEventStatus.RESOLVED, resolvedAt: new Date() },
  });
}

export interface PaymentResponse {
  id: string;
  amount: Prisma.Decimal;
  paidOn: Date;
  method: PaymentMethod;
  referenceNo: string | null;
  notes: string | null;
  /** Proof of payment served through the media proxy; null when none uploaded. */
  receiptUrl: string | null;
  billId: string;
  createdAt: Date;
}

export function toPaymentResponse(payment: Payment, storage: R2StorageService): PaymentResponse {
  return {
    id: payment.id,
    amount: payment.amount,
    paidOn: payment.paidOn,
    method: payment.method,
    referenceNo: payment.referenceNo,
    notes: payment.notes,
    receiptUrl: payment.receiptKey ? storage.publicUrl(payment.receiptKey) : null,
    billId: payment.billId,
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

  // Partial payments accumulate until they cover the bill; overpaying is
  // rejected so the books never show negative balances.
  async recordPayment(
    billId: string,
    body: CreatePaymentDTO,
    receipt?: Express.Multer.File,
  ): Promise<PaymentResponse> {
    const bill = await this.tenantPrisma.client.bill.findFirst({ where: { id: billId } });
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.status === BillStatus.PAID) {
      throw new ConflictException('Bill is already settled');
    }

    const receiptKey = receipt ? await this.storage.uploadObject(receipt, 'payment-receipts') : null;
    try {
      const payment = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const paid = await this.sumPayments(tx, billId);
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
            notes: body.notes?.trim() || null,
            receiptKey,
          },
        });

        if (paid.plus(amount).gte(bill.amount)) {
          await tx.bill.update({
            where: { id: billId },
            data: { status: BillStatus.PAID, paidAt: new Date() },
          });
          await retireOverdueNotice(tx, billId);
        }
        return created;
      });
      return toPaymentResponse(payment, this.storage);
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
    return payments.map((payment) => toPaymentResponse(payment, this.storage));
  }

  // Removing a payment reopens the bill when what's left no longer covers it.
  async deletePayment(id: string): Promise<PaymentResponse> {
    const existing = await this.tenantPrisma.client.payment.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Payment not found');

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await tx.payment.delete({ where: { id } });
      const bill = await tx.bill.findFirstOrThrow({ where: { id: existing.billId } });
      const paid = await this.sumPayments(tx, existing.billId);
      if (bill.status === BillStatus.PAID && paid.lessThan(bill.amount)) {
        await tx.bill.update({
          where: { id: bill.id },
          data: { status: BillStatus.UNPAID, paidAt: null },
        });
      }
    });

    // Row is gone; a leaked object is not worth failing the request over.
    if (existing.receiptKey) await this.storage.deleteObject(existing.receiptKey);
    return toPaymentResponse(existing, this.storage);
  }

  /** One-click "mark as paid": records a cash payment for the open balance. */
  async settleBill(billId: string): Promise<PaymentResponse> {
    const bill = await this.tenantPrisma.client.bill.findFirst({ where: { id: billId } });
    if (!bill) throw new NotFoundException('Bill not found');
    if (bill.status === BillStatus.PAID) {
      throw new ConflictException('Bill is already paid');
    }

    const payment = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const paid = await this.sumPayments(tx, billId);
      const balance = bill.amount.minus(paid);
      if (balance.lte(0)) throw new ConflictException('Bill is already paid');

      const created = await tx.payment.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          billId,
          amount: balance,
          paidOn: new Date(),
          method: PaymentMethod.CASH,
          notes: 'Marked as paid',
        },
      });
      await tx.bill.update({
        where: { id: billId },
        data: { status: BillStatus.PAID, paidAt: new Date() },
      });
      await retireOverdueNotice(tx, billId);
      return created;
    });
    return toPaymentResponse(payment, this.storage);
  }

  private async sumPayments(tx: Prisma.TransactionClient, billId: string): Promise<Prisma.Decimal> {
    const { _sum } = await tx.payment.aggregate({ where: { billId }, _sum: { amount: true } });
    return _sum.amount ?? new Prisma.Decimal(0);
  }
}
