import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, PricingBasis, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { overdueBillFilter } from '../leases/lease-filters.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { CreateBillDTO } from './dto/create-bill.dto';
import { FilterBillsDTO } from './dto/filter-bills.dto';
import { UpdateBillDTO } from './dto/update-bill.dto';
import { billLabel } from './bill-type-labels.const';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from './confirmed-payment.const';
import { PaymentResponse, toPaymentResponse } from './payments.service';
import {
  UTILITY_BILL_TYPES,
  assertUtilityBillType,
  computeUtilityBreakdown,
  toUtilityDetailJson,
} from './utility-detail.util';
import { toLeaseRentWire, type LeaseRentWire } from '../properties/rent-pricing';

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
  utilityDetail: Prisma.JsonValue | null;
  chargeName: string | null;
  label: string;
  paidAmount: Prisma.Decimal;
  balance: Prisma.Decimal;
}

export interface BillListItem extends BillResponse {
  lease: {
    id: string;
    resident: { id: string; firstName: string; lastName: string };
    unit: { id: string; unitNo: string; property: { id: string; name: string } };
  };
}

export interface BillDetail extends BillListItem {
  payments: PaymentResponse[];
  lease: BillListItem['lease'] & LeaseRentWire & { monthlyRent: Prisma.Decimal };
}

interface BillsSummaryBucket {
  count: number;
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
      resident: { select: { id: true, firstName: true, lastName: true } },
      unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
    },
  },
} as const;

const billDetailLeaseSelect = {
  lease: {
    select: {
      id: true,
      monthlyRent: true,
      rentPricingBasis: true,
      rentFloorAreaSqm: true,
      rentRatePerSqm: true,
      resident: { select: { id: true, firstName: true, lastName: true } },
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

function buildLeaseWhere(query: FilterBillsDTO): Prisma.LeaseWhereInput {
  return {
    ...(query.residentId && { residentId: query.residentId }),
    ...(query.propertyId && { unit: { propertyId: query.propertyId } }),
    ...(query.q && {
      resident: {
        OR: [
          { firstName: { contains: query.q, mode: 'insensitive' as const } },
          { lastName: { contains: query.q, mode: 'insensitive' as const } },
        ],
      },
    }),
  };
}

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
    private readonly propertyScope: PropertyScopeService,
  ) {}

  /**
   * 403 for a bill at a property outside the caller's limits (404 if it does
   * not exist). Free for callers without limits.
   */
  async assertBillInScope(id: string): Promise<void> {
    const scope = await this.propertyScope.resolve();
    if (!scope.isLimited) return;
    const bill = await this.tenantPrisma.client.bill.findFirst({
      where: { id },
      select: { lease: { select: { unit: { select: { propertyId: true } } } } },
    });
    if (!bill) throw new NotFoundException('Bill not found');
    scope.assertIncludes(bill.lease.unit.propertyId);
  }

  async createBill(leaseId: string, body: CreateBillDTO): Promise<BillListItem> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { id: leaseId },
      select: { id: true, unit: { select: { propertyId: true } } },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    await this.propertyScope.assertProperty(lease.unit.propertyId);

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
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const where = scope.billWhere(buildBillWhere(query));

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

  async getBillsSummary(): Promise<BillsSummary> {
    const today = dateOnlyToday();
    const scope = await this.propertyScope.resolve();
    const bills = await this.tenantPrisma.client.bill.findMany({
      where: scope.billWhere({ status: BillStatus.UNPAID }),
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
      include: { ...billDetailLeaseSelect, payments: { orderBy: { paidOn: 'desc' as const } } },
    });
    if (!bill) throw new NotFoundException('Bill not found');
    await this.propertyScope.assertProperty(bill.lease.unit.property.id);

    const { payments, ...rest } = bill;
    const confirmed = payments.filter((payment) => payment.voidedAt === null);
    const leaseRow = bill.lease;
    const listLease = { id: leaseRow.id, resident: leaseRow.resident, unit: leaseRow.unit };
    return {
      ...withPaymentTotals({ ...rest, lease: listLease, payments: confirmed.map(({ amount }) => ({ amount })) }),
      lease: {
        ...listLease,
        monthlyRent: leaseRow.monthlyRent,
        ...toLeaseRentWire({
          rentPricingBasis: leaseRow.rentPricingBasis ?? PricingBasis.FIXED,
          rentFloorAreaSqm: leaseRow.rentFloorAreaSqm ?? null,
          rentRatePerSqm: leaseRow.rentRatePerSqm ?? null,
        }),
      },
      payments: payments.map(toPaymentResponse),
    };
  }

  async updateBill(id: string, body: UpdateBillDTO): Promise<BillListItem> {
    const existing = await this.tenantPrisma.client.bill.findFirst({
      where: { id },
      include: { lease: { select: { unit: { select: { propertyId: true } } } } },
    });
    if (!existing) throw new NotFoundException('Bill not found');
    await this.propertyScope.assertProperty(existing.lease.unit.propertyId);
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

  async deleteBill(id: string): Promise<BillResponse> {
    const existing = await this.tenantPrisma.client.bill.findFirst({
      where: { id },
      include: { ...billListInclude, lateFeeBill: { select: { id: true } } },
    });
    if (!existing) throw new NotFoundException('Bill not found');
    await this.propertyScope.assertProperty(existing.lease.unit.property.id);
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
