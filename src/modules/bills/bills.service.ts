import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { overdueBillFilter } from '../../common/utils/lease-filters.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { CreateBillDTO } from './dto/create-bill.dto';
import { FilterBillsDTO } from './dto/filter-bills.dto';
import { UpdateBillDTO } from './dto/update-bill.dto';
import { billLabel } from '../../common/constants/bill-type-labels.const';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../../common/constants/confirmed-payment.const';
import { PaymentResponse, toPaymentResponse } from './payments.service';
import {
  UTILITY_BILL_TYPES,
  assertUtilityBillType,
  computeUtilityBreakdown,
  toUtilityDetailJson,
} from './utility-detail.util';

export interface BillResponse {
  id: string;
  type: BillType;
  amount: Prisma.Decimal;
  dueDate: Date;
  status: BillStatus;
  paidAt: Date | null;
  notes: string | null;
  leaseId: string;
  createdAt: Date;
  updatedAt: Date;
  /** Meter-reading breakdown for utility bills; null for flat amounts. */
  utilityDetail: Prisma.JsonValue | null;
  chargeName: string | null;
  label: string;
  /** Sum of recorded payments; bills settled before payments existed show 0. */
  paidAmount: Prisma.Decimal;
  /** What's still owed. Always 0 on PAID bills, even legacy ones. */
  balance: Prisma.Decimal;
}

export interface BillListItem extends BillResponse {
  lease: {
    id: string;
    tenant: { id: string; firstName: string; lastName: string };
    unit: { id: string; unitNo: string; property: { id: string; name: string } };
  };
}

export interface BillDetail extends BillListItem {
  payments: PaymentResponse[];
}

interface BillsSummaryBucket {
  count: number;
  /** Outstanding balance (amount − payments), not face value. */
  amountDue: Prisma.Decimal;
}

export interface BillsSummary {
  unpaid: BillsSummaryBucket;
  overdue: BillsSummaryBucket;
  dueToday: BillsSummaryBucket;
}

const billLeaseSelect = {
  lease: {
    select: {
      id: true,
      tenant: { select: { id: true, firstName: true, lastName: true } },
      unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
    },
  },
} as const;

const billListInclude = {
  ...billLeaseSelect,
  payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
} as const;

type BillWithPaymentAmounts = Prisma.BillGetPayload<{ include: typeof billListInclude }>;

function withPaymentTotals(bill: BillWithPaymentAmounts): BillListItem {
  const { payments, ...rest } = bill;
  const paidAmount = payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
  const openBalance = bill.amount.minus(paidAmount);
  const balance =
    bill.status === BillStatus.PAID || openBalance.lessThan(0) ? new Prisma.Decimal(0) : openBalance;
  return {
    ...rest,
    chargeName: rest.chargeName ?? null,
    label: billLabel({ type: rest.type, chargeName: rest.chargeName ?? null }),
    paidAmount,
    balance,
  };
}

/**
 * The lease-side narrowings, merged into one clause.
 *
 * Kept together because Prisma takes a single `lease` key: spreading tenant,
 * property and name filters separately would leave only the last one standing,
 * so a search for one tenant inside one property would quietly return every
 * tenant in it.
 */
function buildLeaseWhere(query: FilterBillsDTO): Prisma.LeaseWhereInput {
  return {
    ...(query.tenantId && { tenantId: query.tenantId }),
    ...(query.propertyId && { unit: { propertyId: query.propertyId } }),
    ...(query.q && {
      tenant: {
        OR: [
          { firstName: { contains: query.q, mode: 'insensitive' as const } },
          { lastName: { contains: query.q, mode: 'insensitive' as const } },
        ],
      },
    }),
  };
}

/**
 * Due-date bounds, merged for the same reason as the lease clause above — and
 * because `overdue` and `dueToday` also write to `dueDate`. Those two win when
 * present: they are one-click views, and a quick filter that silently loses to
 * a leftover date range is worse than one that overrides it.
 */
function buildDueDateWhere(query: FilterBillsDTO): Prisma.BillWhereInput {
  const today = dateOnlyToday();
  if (query.dueToday) return { status: BillStatus.UNPAID, dueDate: today };
  if (query.overdue) return overdueBillFilter(today);
  if (!query.dueFrom && !query.dueTo) return {};

  return {
    dueDate: {
      ...(query.dueFrom && { gte: new Date(query.dueFrom) }),
      ...(query.dueTo && { lte: new Date(query.dueTo) }),
    },
  };
}

function buildBillWhere(query: FilterBillsDTO): Prisma.BillWhereInput {
  const lease = buildLeaseWhere(query);
  const amountBounds = {
    ...(query.amountMin !== undefined && { gte: query.amountMin }),
    ...(query.amountMax !== undefined && { lte: query.amountMax }),
  };

  return {
    ...(query.billId && { id: query.billId }),
    ...(query.leaseId && { leaseId: query.leaseId }),
    ...(Object.keys(lease).length > 0 && { lease }),
    ...(query.status && { status: query.status }),
    ...(query.type && { type: query.type }),
    ...(query.hasReading && { utilityDetail: { not: Prisma.DbNull } }),
    ...(Object.keys(amountBounds).length > 0 && { amount: amountBounds }),
    ...buildDueDateWhere(query),
  };
}

@Injectable()
export class BillsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
  ) {}

  // Bills may target ended/terminated leases too - final utility readings
  // usually arrive after move-out.
  async createBill(leaseId: string, body: CreateBillDTO): Promise<BillListItem> {
    const lease = await this.tenantPrisma.client.lease.findFirst({ where: { id: leaseId }, select: { id: true } });
    if (!lease) throw new NotFoundException('Lease not found');

    if (body.utilityDetail) assertUtilityBillType(body.type);
    const amount = body.utilityDetail ? computeUtilityBreakdown(body.utilityDetail).netDue : body.amount;

    const bill = await this.tenantPrisma.client.bill.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        leaseId,
        type: body.type,
        amount,
        dueDate: new Date(body.dueDate),
        notes: body.notes,
        utilityDetail: body.utilityDetail ? toUtilityDetailJson(body.utilityDetail) : undefined,
      },
      include: billListInclude,
    });
    return withPaymentTotals(bill);
  }

  async getAllBills(query: FilterBillsDTO): Promise<PaginatedResponse<BillListItem>> {
    const where = buildBillWhere(query);

    const [bills, total] = await Promise.all([
      this.tenantPrisma.client.bill.findMany({
        where,
        orderBy: { dueDate: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: billListInclude,
      }),
      this.tenantPrisma.client.bill.count({ where }),
    ]);

    return toPaginated(bills.map(withPaymentTotals), total, query);
  }

  // One query, derived in JS: open-bill volumes are small and the buckets
  // overlap (overdue ⊂ unpaid), which SQL grouping expresses poorly.
  async getBillsSummary(): Promise<BillsSummary> {
    const today = dateOnlyToday();
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: { status: BillStatus.UNPAID },
      select: { amount: true, dueDate: true, payments: CONFIRMED_PAYMENT_AMOUNT_SELECT },
    });

    const empty = (): BillsSummaryBucket => ({ count: 0, amountDue: new Prisma.Decimal(0) });
    const summary: BillsSummary = { unpaid: empty(), overdue: empty(), dueToday: empty() };
    const add = (bucket: BillsSummaryBucket, outstanding: Prisma.Decimal) => {
      bucket.count += 1;
      bucket.amountDue = bucket.amountDue.plus(outstanding);
    };

    for (const bill of bills) {
      const paid = bill.payments.reduce((sum, payment) => sum.plus(payment.amount), new Prisma.Decimal(0));
      const openBalance = bill.amount.minus(paid);
      const outstanding = openBalance.lessThan(0) ? new Prisma.Decimal(0) : openBalance;
      add(summary.unpaid, outstanding);
      if (bill.dueDate < today) add(summary.overdue, outstanding);
      else if (bill.dueDate.getTime() === today.getTime()) add(summary.dueToday, outstanding);
    }
    return summary;
  }

  async getBill(id: string): Promise<BillDetail> {
    const bill = await this.tenantPrisma.client.bill.findFirst({
      where: { id },
      include: { ...billLeaseSelect, payments: { orderBy: { paidOn: 'desc' as const } } },
    });
    if (!bill) throw new NotFoundException('Bill not found');

    const { payments, ...rest } = bill;
    const confirmed = payments.filter((payment) => payment.voidedAt === null);
    return {
      ...withPaymentTotals({ ...rest, payments: confirmed.map(({ amount }) => ({ amount })) }),
      lease: bill.lease,
      payments: payments.map(toPaymentResponse),
    };
  }

  async updateBill(id: string, body: UpdateBillDTO): Promise<BillListItem> {
    const existing = await this.tenantPrisma.client.bill.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Bill not found');
    if (existing.status === BillStatus.PAID) {
      throw new ConflictException('Cannot update a paid bill');
    }

    const finalType = body.type ?? existing.type;
    let utilityDetail: Prisma.InputJsonObject | typeof Prisma.DbNull | undefined;
    let amount = body.amount;

    if (body.utilityDetail === null) {
      utilityDetail = Prisma.DbNull;
    } else if (body.utilityDetail) {
      assertUtilityBillType(finalType);
      utilityDetail = toUtilityDetailJson(body.utilityDetail);
      amount = undefined;
    } else if (existing.utilityDetail !== null) {
      if (!UTILITY_BILL_TYPES.includes(finalType)) {
        // Type moved away from utility — the reading no longer applies.
        utilityDetail = Prisma.DbNull;
      } else if (body.amount !== undefined) {
        throw new BadRequestException('This amount comes from the meter reading. Edit the reading, or clear it first.');
      }
    }

    const bill = await this.tenantPrisma.client.bill.update({
      where: { id },
      data: {
        type: body.type,
        amount: body.utilityDetail ? computeUtilityBreakdown(body.utilityDetail).netDue : amount,
        dueDate: body.dueDate ? new Date(body.dueDate) : undefined,
        notes: body.notes,
        utilityDetail,
      },
      include: billListInclude,
    });
    return withPaymentTotals(bill);
  }

  // Hard delete is for wrongly-entered bills only; paid bills and bills with
  // any payment history (including voided) stay as financial record.
  async deleteBill(id: string): Promise<BillResponse> {
    const existing = await this.tenantPrisma.client.bill.findFirst({
      where: { id },
      include: { ...billListInclude, lateFeeBill: { select: { id: true } } },
    });
    if (!existing) throw new NotFoundException('Bill not found');
    if (existing.status === BillStatus.PAID) {
      throw new ConflictException('Cannot delete a paid bill');
    }
    const paymentCount = await this.tenantPrisma.client.payment.count({ where: { billId: id } });
    if (paymentCount > 0) {
      throw new ConflictException('This bill has payment history and cannot be deleted');
    }
    if (existing.sourceRentBillId) {
      throw new ConflictException('This late fee bill cannot be deleted');
    }
    if (existing.lateFeeBill) {
      throw new ConflictException('This rent bill has a late fee and cannot be deleted');
    }

    const { lateFeeBill: _, ...forResponse } = existing;
    await this.tenantPrisma.client.bill.delete({ where: { id } });
    return withPaymentTotals(forResponse);
  }
}
