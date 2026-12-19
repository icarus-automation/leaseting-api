import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  AuditAction,
  AuditTargetType,
  BillStatus,
  DepositTransactionType,
  PaymentMethod,
  PaymentSource,
  PaymentSubmissionStatus,
  Prisma,
} from '@prisma/client';

import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { dateOnlyToday } from '../../common/utils/date.util';
import { isoDay, money } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { allocateAcknowledgementNo } from '../bills/acknowledgement-number';
import { leaseBillSource } from '../bills/bill-source';
import { billLabel } from '../bills/bill-type-labels.const';
import { resolveBillCharge } from '../bills/bills.service';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../bills/confirmed-payment.const';
import { emailPaymentReceipt } from '../bills/payment-email';
import { lockBill, recomputeBillSettlement, sumConfirmedPayments } from '../bills/payments.service';
import {
  type DepositLeaseStatus,
  DepositTotals,
  depositTotals,
  leaseStatusOn,
  postDepositTransaction,
  toDepositActor,
} from './deposit-ledger';
import { ApplyDepositDTO, WithholdingBillDTO } from './dto/apply-deposit.dto';
import { RefundDepositDTO } from './dto/refund-deposit.dto';

export interface DepositTransactionResponse {
  id: string;
  type: DepositTransactionType;
  amount: string;
  occurredOn: string;
  note: string | null;
  referenceNo: string | null;
  /** The deposit bill a hold came from, or the bill an application paid. */
  bill: { id: string; label: string } | null;
  paymentId: string | null;
  /** On a reversal: the transaction it undoes. */
  reversedTransactionId: string | null;
  /** True once a void has reversed this transaction. */
  isReversed: boolean;
  createdByName: string | null;
  createdAt: Date;
}

/** A deposit bill not yet fully paid. It is AR until paid, then held. */
export interface PendingDepositCharge {
  billId: string;
  label: string;
  amount: string;
  paid: string;
  balance: string;
  dueDate: string;
}

export interface LeaseDepositResponse {
  leaseId: string;
  heldBalance: string;
  held: string;
  refunded: string;
  applied: string;
  pendingCharges: PendingDepositCharge[];
  /** Newest first. */
  transactions: DepositTransactionResponse[];
  /** Every bill on the lease still owed, deposit bills included: what is left after an apply or a refund. */
  unpaidBills: { count: number; balance: string };
}

export interface ResidentDepositSummary {
  leaseId: string;
  unitNo: string;
  propertyName: string;
  heldBalance: string;
  /** Unpaid on deposit bills: owed, not held yet. */
  pendingAmount: string;
}

/**
 * One lease on the tenant profile's Deposits held card, for every lease that ever had a
 * deposit. The status says whether the lease has ended while still holding money. A lease
 * with nothing held and nothing pending is settled.
 */
export interface ResidentLeaseDeposit extends ResidentDepositSummary {
  startDate: Date;
  endDate: Date;
  terminatedAt: Date | null;
  /** Where the lease stands today. */
  leaseStatus: DepositLeaseStatus;
  /** Received from deposit payments, less voided ones. */
  held: string;
  /** Applied to the lease's bills, less voided applications. */
  applied: string;
  refunded: string;
}

const TRANSACTION_SELECT = {
  id: true,
  type: true,
  amount: true,
  occurredOn: true,
  note: true,
  referenceNo: true,
  paymentId: true,
  reversedTransactionId: true,
  createdByName: true,
  createdAt: true,
  bill: { select: { id: true, type: true, chargeName: true } },
  reversedTransaction: { select: { type: true } },
  reversal: { select: { id: true } },
} satisfies Prisma.DepositTransactionSelect;

type TransactionRow = Prisma.DepositTransactionGetPayload<{ select: typeof TRANSACTION_SELECT }>;

const PENDING_DEPOSIT_BILL_SELECT = {
  id: true,
  type: true,
  chargeName: true,
  amount: true,
  dueDate: true,
  leaseId: true,
  payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
} satisfies Prisma.BillSelect;

const LEASE_LABEL_SELECT = {
  id: true,
  residentId: true,
  terminatedAt: true,
  resident: { select: { firstName: true, lastName: true } },
  unit: { select: { unitNo: true, propertyId: true } },
} satisfies Prisma.LeaseSelect;

type LeaseForDeposit = Prisma.LeaseGetPayload<{ select: typeof LEASE_LABEL_SELECT }>;

@Injectable()
export class DepositsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
  ) {}

  async getLeaseDeposit(leaseId: string): Promise<LeaseDepositResponse> {
    await this.loadLease(leaseId);
    return runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, (tx) => this.readLeaseDeposit(tx, leaseId));
  }

  /**
   * One summary per lease the tenant ever held or owed a deposit on, settled and ended
   * leases included, with what each received, applied and refunded.
   */
  async getResidentDeposits(residentId: string): Promise<ResidentLeaseDeposit[]> {
    const scope = await this.propertyScope.assertResident(residentId);
    const leases = await this.tenantPrisma.client.lease.findMany({
      where: scope.leaseWhere({ residentId }),
      select: {
        id: true,
        startDate: true,
        endDate: true,
        terminatedAt: true,
        unit: { select: { unitNo: true, property: { select: { name: true } } } },
      },
      orderBy: { startDate: 'desc' },
    });
    const { summaries, movements } = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => ({
      summaries: await summarizeDeposits(tx, leases),
      movements: await tx.depositTransaction.findMany({
        where: { ledger: { leaseId: { in: leases.map((lease) => lease.id) } } },
        select: { type: true, amount: true, reversedTransaction: { select: { type: true } }, ledger: { select: { leaseId: true } } },
      }),
    }));

    const today = dateOnlyToday();
    const byId = new Map(leases.map((lease) => [lease.id, lease]));
    return summaries.flatMap((summary) => {
      const lease = byId.get(summary.leaseId);
      if (!lease) return [];
      const totals = depositTotals(movements.filter((row) => row.ledger.leaseId === lease.id).map(toTotalsRow));
      return [
        {
          ...summary,
          startDate: lease.startDate,
          endDate: lease.endDate,
          terminatedAt: lease.terminatedAt,
          leaseStatus: leaseStatusOn(lease, today),
          held: totals.held.toFixed(2),
          applied: totals.applied.toFixed(2),
          refunded: totals.refunded.toFixed(2),
        },
      ];
    });
  }

  /** Returns held funds to the tenant. Never more than the lease holds. */
  async refund(leaseId: string, body: RefundDepositDTO, actor: AuditActor | null): Promise<LeaseDepositResponse> {
    const lease = await this.loadLease(leaseId);
    const refundedOn = notAfterToday(body.refundedOn, 'refundedOn');
    const amount = new Prisma.Decimal(body.amount);

    return runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const { transaction, heldBalance } = await postDepositTransaction(
        tx,
        {
          organizationId: this.tenantPrisma.organizationId,
          leaseId,
          type: DepositTransactionType.REFUND,
          amount,
          occurredOn: refundedOn,
          note: body.note,
          referenceNo: body.referenceNo,
          actor: toDepositActor(actor),
        },
        (held) => `This lease holds only ${held.toFixed(2)} in deposits, so it can refund up to that.`,
      );
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.DEPOSIT_REFUNDED,
        actor,
        target: { type: AuditTargetType.LEASE, id: leaseId, label: leaseLabel(lease) },
        propertyId: lease.unit.propertyId,
        after: {
          amount: money(transaction.amount),
          refundedOn: isoDay(transaction.occurredOn),
          ...(transaction.referenceNo && { reference: transaction.referenceNo }),
          note: transaction.note,
          heldBalance: money(heldBalance),
        },
      });
      return this.readLeaseDeposit(tx, leaseId);
    });
  }

  /**
   * Pays one of the lease's bills from its held deposit, such as unpaid rent or damages
   * at move-out. The bill gets a DEPOSIT payment, so that portion becomes revenue now.
   * Never more than the lease holds or the bill still owes.
   */
  async apply(leaseId: string, body: ApplyDepositDTO, actor: AuditActor | null): Promise<LeaseDepositResponse> {
    if (Boolean(body.billId) === Boolean(body.newBill)) {
      throw new BadRequestException('Pick the bill to apply the deposit to, or add a new one.');
    }
    const lease = await this.loadLease(leaseId);
    const appliedOn = body.appliedOn ? notAfterToday(body.appliedOn, 'appliedOn') : dateOnlyToday();
    const amount = new Prisma.Decimal(body.amount);
    const newCharge = body.newBill ? await this.resolveWithholdingCharge(body.newBill) : null;

    return runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const billId = body.newBill && newCharge
        ? await this.createWithholdingBill(tx, lease, body.newBill, newCharge, appliedOn, actor)
        : body.billId!;

      // Bill first, then the ledger, as every payment path locks them.
      await lockBill(tx, billId);
      const bill = await this.loadTargetBill(tx, leaseId, billId);
      const balance = bill.amount.minus(await sumConfirmedPayments(tx, billId));
      if (amount.greaterThan(balance)) {
        throw new ConflictException(`This bill owes only ${balance.toFixed(2)}. Apply that much or less.`);
      }

      // A withholding bill already says what it is for, so its notes stand in for an empty note.
      const note = body.note?.trim() || body.newBill?.notes?.trim() || 'Paid from held deposit';
      const payment = await tx.payment.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          billId,
          amount,
          paidOn: appliedOn,
          method: PaymentMethod.DEPOSIT,
          acknowledgementNo: await allocateAcknowledgementNo(tx, this.tenantPrisma.organizationId),
          notes: note,
          source: PaymentSource.STAFF,
          createdByUserId: actor?.id ?? null,
        },
      });
      await recomputeBillSettlement(tx, billId);
      const { heldBalance } = await postDepositTransaction(
        tx,
        {
          organizationId: this.tenantPrisma.organizationId,
          leaseId,
          type: DepositTransactionType.APPLY_TO_BILL,
          amount,
          occurredOn: appliedOn,
          note,
          referenceNo: payment.acknowledgementNo,
          paymentId: payment.id,
          billId,
          actor: toDepositActor(actor),
        },
        (held) => `This lease holds only ${held.toFixed(2)} in deposits, so it can apply up to that.`,
      );
      await emailPaymentReceipt(tx, this.tenantPrisma.organizationId, payment);
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.DEPOSIT_APPLIED,
        actor,
        target: { type: AuditTargetType.LEASE, id: leaseId, label: leaseLabel(lease) },
        propertyId: lease.unit.propertyId,
        after: {
          amount: money(amount),
          bill: billLabel(bill),
          appliedOn: isoDay(appliedOn),
          acknowledgementNo: payment.acknowledgementNo,
          note,
          heldBalance: money(heldBalance),
        },
      });
      return this.readLeaseDeposit(tx, leaseId);
    });
  }

  private async loadLease(leaseId: string): Promise<LeaseForDeposit> {
    const lease = await this.tenantPrisma.client.lease.findFirst({ where: { id: leaseId }, select: LEASE_LABEL_SELECT });
    if (!lease) throw new NotFoundException('Lease not found');
    await this.propertyScope.assertProperty(lease.unit.propertyId);
    return lease;
  }

  private async resolveWithholdingCharge(newBill: WithholdingBillDTO) {
    const charge = await resolveBillCharge(this.tenantPrisma.client, newBill);
    if (charge.isDeposit) {
      throw new BadRequestException('A deposit can only pay a regular bill. Pick a charge that is not a deposit.');
    }
    return charge;
  }

  private async createWithholdingBill(
    tx: Prisma.TransactionClient,
    lease: LeaseForDeposit,
    newBill: WithholdingBillDTO,
    charge: Awaited<ReturnType<typeof resolveBillCharge>>,
    appliedOn: Date,
    actor: AuditActor | null,
  ): Promise<string> {
    const created = await tx.bill.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        ...leaseBillSource(lease),
        type: charge.type,
        chargeName: charge.chargeName,
        amount: new Prisma.Decimal(newBill.amount),
        dueDate: newBill.dueDate ? new Date(newBill.dueDate) : appliedOn,
        notes: newBill.notes?.trim() || null,
      },
    });
    await this.audit.record(tx, {
      organizationId: this.tenantPrisma.organizationId,
      action: AuditAction.BILL_CREATED,
      actor,
      target: { type: AuditTargetType.BILL, id: created.id, label: billLabel(created) },
      propertyId: lease.unit.propertyId,
      after: {
        label: billLabel(created),
        amount: money(created.amount),
        dueDate: isoDay(created.dueDate),
        status: 'Unpaid',
      },
    });
    return created.id;
  }

  /** The bill must be this lease's, unpaid, not a deposit, and have no proof awaiting review. */
  private async loadTargetBill(tx: Prisma.TransactionClient, leaseId: string, billId: string) {
    const bill = await tx.bill.findFirst({
      where: { id: billId },
      select: { id: true, leaseId: true, type: true, chargeName: true, amount: true, status: true, isDeposit: true },
    });
    if (!bill || bill.leaseId !== leaseId) throw new NotFoundException('That bill is not on this lease.');
    if (bill.isDeposit) {
      throw new BadRequestException('A deposit can only pay a regular bill, not another deposit.');
    }
    if (bill.status === BillStatus.PAID) throw new ConflictException('That bill is already paid.');
    if (bill.status === BillStatus.CANCELLED) throw new ConflictException('That bill is cancelled.');
    const pendingProof = await tx.paymentSubmission.count({
      where: { billId, status: PaymentSubmissionStatus.PENDING_REVIEW },
    });
    if (pendingProof > 0) {
      throw new ConflictException('A Residence Care proof for this bill is awaiting review. Approve or reject it first.');
    }
    return bill;
  }

  private async readLeaseDeposit(client: Prisma.TransactionClient, leaseId: string): Promise<LeaseDepositResponse> {
    const [transactions, unpaidBills] = await Promise.all([
      client.depositTransaction.findMany({
        where: { ledger: { leaseId } },
        select: TRANSACTION_SELECT,
        orderBy: [{ occurredOn: 'desc' }, { createdAt: 'desc' }],
      }),
      client.bill.findMany({
        where: { leaseId, status: BillStatus.UNPAID },
        select: { ...PENDING_DEPOSIT_BILL_SELECT, isDeposit: true },
        orderBy: { dueDate: 'asc' },
      }),
    ]);
    const totals = depositTotals(transactions.map(toTotalsRow));
    const owed = unpaidBills.map((bill) => ({ bill, charge: toPendingCharge(bill) })).filter(({ charge }) => new Prisma.Decimal(charge.balance).gt(0));
    return {
      leaseId,
      ...formatTotals(totals),
      pendingCharges: owed.filter(({ bill }) => bill.isDeposit).map(({ charge }) => charge),
      transactions: transactions.map(toTransactionResponse),
      unpaidBills: {
        count: owed.length,
        balance: owed.reduce((sum, { charge }) => sum.plus(charge.balance), new Prisma.Decimal(0)).toFixed(2),
      },
    };
  }
}

/** Held balances and unpaid deposit bills for the given leases, leaving out leases with neither. */
export async function summarizeDeposits(
  client: Prisma.TransactionClient,
  leases: { id: string; unit: { unitNo: string; property: { name: string } } }[],
): Promise<ResidentDepositSummary[]> {
  if (leases.length === 0) return [];
  const leaseIds = leases.map((lease) => lease.id);
  const [ledgers, pendingBills] = await Promise.all([
    client.depositLedger.findMany({ where: { leaseId: { in: leaseIds } }, select: { leaseId: true, heldBalance: true } }),
    client.bill.findMany({
      where: { leaseId: { in: leaseIds }, isDeposit: true, status: BillStatus.UNPAID },
      select: PENDING_DEPOSIT_BILL_SELECT,
    }),
  ]);
  const held = new Map(ledgers.map((ledger) => [ledger.leaseId, ledger.heldBalance]));
  const pending = new Map<string, Prisma.Decimal>();
  for (const bill of pendingBills) {
    const balance = new Prisma.Decimal(toPendingCharge(bill).balance);
    if (balance.lte(0) || !bill.leaseId) continue;
    pending.set(bill.leaseId, (pending.get(bill.leaseId) ?? new Prisma.Decimal(0)).plus(balance));
  }
  return leases
    .map((lease) => ({
      leaseId: lease.id,
      unitNo: lease.unit.unitNo,
      propertyName: lease.unit.property.name,
      heldBalance: (held.get(lease.id) ?? new Prisma.Decimal(0)).toFixed(2),
      pendingAmount: (pending.get(lease.id) ?? new Prisma.Decimal(0)).toFixed(2),
    }))
    .filter((summary) => held.has(summary.leaseId) || pending.has(summary.leaseId));
}

function toTotalsRow(row: Pick<TransactionRow, 'type' | 'amount' | 'reversedTransaction'>) {
  return { type: row.type, amount: row.amount, reversedType: row.reversedTransaction?.type ?? null };
}

function formatTotals(totals: DepositTotals): Pick<LeaseDepositResponse, 'heldBalance' | 'held' | 'refunded' | 'applied'> {
  return {
    heldBalance: totals.balance.toFixed(2),
    held: totals.held.toFixed(2),
    refunded: totals.refunded.toFixed(2),
    applied: totals.applied.toFixed(2),
  };
}

function toPendingCharge(bill: Prisma.BillGetPayload<{ select: typeof PENDING_DEPOSIT_BILL_SELECT }>): PendingDepositCharge {
  const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
  return {
    billId: bill.id,
    label: billLabel(bill),
    amount: bill.amount.toFixed(2),
    paid: paid.toFixed(2),
    balance: bill.amount.minus(paid).toFixed(2),
    dueDate: toDay(bill.dueDate),
  };
}

function toTransactionResponse(row: TransactionRow): DepositTransactionResponse {
  return {
    id: row.id,
    type: row.type,
    amount: row.amount.toFixed(2),
    occurredOn: toDay(row.occurredOn),
    note: row.note,
    referenceNo: row.referenceNo,
    bill: row.bill ? { id: row.bill.id, label: billLabel(row.bill) } : null,
    paymentId: row.paymentId,
    reversedTransactionId: row.reversedTransactionId,
    isReversed: row.reversal !== null,
    createdByName: row.createdByName,
    createdAt: row.createdAt,
  };
}

function leaseLabel(lease: LeaseForDeposit): string {
  return `${lease.resident.firstName} ${lease.resident.lastName}`.trim() + ` · ${lease.unit.unitNo}`;
}

/** A @db.Date value as yyyy-mm-dd. */
export function toDay(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/** A yyyy-mm-dd the user entered, refused when it is after today on the Manila clock. */
function notAfterToday(value: string, field: string): Date {
  const day = value.slice(0, 10);
  if (day > toDay(dateOnlyToday())) throw new UnprocessableEntityException(`${field} cannot be after today`);
  return new Date(day);
}
