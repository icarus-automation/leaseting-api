import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  AuditAction,
  AuditTargetType,
  BillStatus,
  BillType,
  ChargeItem,
  PaymentSubmissionStatus,
  PricingBasis,
  Prisma,
} from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { closeSearchWord, isCloseTo } from '../../common/utils/close-match.util';
import {
  NullableTextMatch,
  SearchTiers,
  containsText,
  everyTerm,
  findExactFirst,
  personNameTerm,
  searchTerms,
  searchTiers,
  singularTerm,
} from '../../common/utils/text-search.util';
import { overdueBillFilter } from '../leases/lease-filters.util';
import { isoDay, money, changedFields } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { findCloseResidents } from '../../core/database/close-names';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { CANCELLED_BILL_REFUSAL, NOT_CANCELLED, SYSTEM_CANCELLER, cancelBillRecord } from './bill-cancellation';
import { CancelBillDTO } from './dto/cancel-bill.dto';
import { CreateBillDTO } from './dto/create-bill.dto';
import { FilterBillsDTO } from './dto/filter-bills.dto';
import { UpdateBillDTO } from './dto/update-bill.dto';
import {
  billSourceUnit,
  billSourceUnitSelect,
  billSourceUnitWhere,
  leaseBillSource,
  ownershipBillSource,
} from './bill-source';
import {
  BILL_TYPE_LABELS,
  MANUAL_BILL_TYPE_MESSAGE,
  MANUAL_BILL_TYPES,
  billLabel,
  billTypesLabelled,
} from './bill-type-labels.const';
import { OWNERSHIP_DEPOSIT_REFUSAL, manualBillChargeRefusal } from '../charge-items/charge-item.rules';
import { PostDepositChargeDTO } from '../deposits/dto/post-deposit-charge.dto';
import { billBalance } from './bill-balance';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from './confirmed-payment.const';
import {
  PAYMENT_DESTINATION_INCLUDE,
  lockBill,
  recomputeBillSettlement,
  sumConfirmedPayments,
} from './bill-settlement';
import { PaymentResponse, assertBillNotCancelled, toPaymentResponse } from './payments.service';
import {
  UTILITY_BILL_TYPES,
  assertUtilityBillType,
  storedTaxBasis,
  utilityBillFields,
} from './utility-detail.util';
import { toLeaseRentWire, type LeaseRentWire } from '../properties/rent-pricing';
import { assertLeaseBillsType, assertOwnershipBillsType } from '../leases/lease-utility-billing.util';
import { utcDay } from '../parking-passes/parking-pass.util';

export interface BillResponse {
  id: string;
  type: BillType;
  amount: Prisma.Decimal;
  dueDate: Date;
  status: BillStatus;
  paidAt: Date | null;
  notes: string | null;
  /** The bill's lease source, or null when the bill belongs to an ownership. */
  leaseId: string | null;
  ownershipId?: string;
  createdAt: Date;
  updatedAt: Date;
  utilityDetail: Prisma.JsonValue | null;
  chargeName: string | null;
  /** A refundable deposit: unpaid it is AR like any bill; paid, it is held on the lease's deposit ledger. */
  isDeposit: boolean;
  label: string;
  paidAmount: Prisma.Decimal;
  /** What is still owed. Zero on a paid or cancelled bill. */
  balance: Prisma.Decimal;
  /** Set on a cancelled bill only, with its reason and who cancelled it. */
  cancelledAt: Date | null;
  cancellationReason: string | null;
  /** The person who cancelled it, or parking pass billing. */
  cancelledByName: string | null;
}

interface BillLeaseSummary {
  id: string;
  resident: { id: string; firstName: string; lastName: string };
  unit: { id: string; unitNo: string; property: { id: string; name: string } };
}

interface BillOwnershipSummary {
  id: string;
  resident: { id: string; firstName: string; lastName: string };
  unit: { id: string; unitNo: string; property: { id: string; name: string } };
}

export interface BillListItem extends BillResponse {
  lease: BillLeaseSummary | null;
  ownership?: BillOwnershipSummary;
}

export interface BillDetail extends Omit<BillListItem, 'lease' | 'ownership'> {
  payments: PaymentResponse[];
  lease: (BillLeaseSummary & LeaseRentWire & { monthlyRent: Prisma.Decimal }) | null;
  ownership?: BillOwnershipSummary;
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
  ownership: {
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
  ownership: {
    select: {
      id: true,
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

/**
 * The staff bill response keeps the resident under its lease or ownership
 * summary instead of duplicating it at the top level.
 */
function withPaymentTotals(bill: BillWithPaymentAmounts): BillListItem {
  const {
    payments: _payments,
    residentId: _residentId,
    cancelledByUserId: _cancelledBy,
    ownership,
    ownershipId,
    ...rest
  } = bill;
  const { paid: paidAmount, balance: openBalance } = billBalance(bill);
  // A paid or cancelled bill owes nothing on the Bills page, whatever its payments add up to.
  const balance = bill.status === BillStatus.UNPAID ? openBalance : new Prisma.Decimal(0);
  return {
    ...rest,
    ...(ownership && ownershipId ? { ownership, ownershipId } : {}),
    chargeName: rest.chargeName ?? null,
    label: billLabel({ type: rest.type, chargeName: rest.chargeName ?? null }),
    cancelledByName: bill.status === BillStatus.CANCELLED ? (rest.cancelledByName ?? SYSTEM_CANCELLER) : null,
    paidAmount,
    balance,
  };
}

/**
 * Runs in the transaction that creates a bill, after its audit event. A caller's own
 * write commits with the bill, and a throw rolls the bill back.
 */
export type BillCreatedHook = (tx: Prisma.TransactionClient, bill: { id: string }) => Promise<void>;

export interface ResolvedBillCharge {
  type: BillType;
  chargeName: string | null;
  isDeposit: boolean;
}

/**
 * What a bill staff raise by hand is charged as. A bill picked from a charge item is
 * named after it and takes its bill type, and is a deposit bill when the item is
 * tracked as a refundable deposit.
 */
export async function resolveBillCharge(
  client: { chargeItem: { findFirst(args: Prisma.ChargeItemFindFirstArgs): PromiseLike<unknown> } },
  input: { type: BillType; chargeItemId?: string },
): Promise<ResolvedBillCharge> {
  if (!input.chargeItemId) return { type: input.type, chargeName: null, isDeposit: false };
  const item = (await client.chargeItem.findFirst({
    where: { id: input.chargeItemId },
    select: { name: true, billType: true, isArchived: true, systemKey: true, isDeposit: true },
  })) as Pick<ChargeItem, 'name' | 'billType' | 'isArchived' | 'systemKey' | 'isDeposit'> | null;
  if (!item) throw new NotFoundException('Charge item not found');
  const refusal = manualBillChargeRefusal(item);
  if (refusal) throw new BadRequestException(refusal);
  if (!MANUAL_BILL_TYPES.includes(item.billType)) throw new BadRequestException(MANUAL_BILL_TYPE_MESSAGE);
  return { type: item.billType, chargeName: item.name, isDeposit: item.isDeposit };
}

/** A bill from a meter reading takes its amount and stored breakdown from the reading; any other bill, the amount given. */
function billAmountFields(body: CreateBillDTO): { amount: Prisma.Decimal | number; utilityDetail?: Prisma.InputJsonObject } {
  return body.utilityDetail ? utilityBillFields(body.utilityDetail) : { amount: body.amount };
}

/**
 * One word in a bill's label: its charge name, or the type's label when it has
 * none, so "late fees" finds "Late fee" and "parking pass" finds a pass bill
 * from before charge names were snapshotted.
 */
function billLabelTerm(term: string, nullableText: NullableTextMatch = containsText): Prisma.BillWhereInput[] {
  const word = singularTerm(term);
  const types = billTypesLabelled(word);
  return [{ chargeName: nullableText(word) }, ...(types.length ? [{ chargeName: null, type: { in: types } }] : [])];
}

/** A word of the search box: in the tenant's name, the bill's label, or its notes. */
function billSearchTerm(term: string, nullableText: NullableTextMatch = containsText): Prisma.BillWhereInput {
  return {
    OR: [{ resident: personNameTerm(term) }, ...billLabelTerm(term, nullableText), { notes: nullableText(term) }],
  };
}

/** Under AND so they never replace the property filter's own OR. */
function buildBillSearchWhere(query: FilterBillsDTO, search: Prisma.BillWhereInput | null): Prisma.BillWhereInput {
  const clauses = [
    search,
    everyTerm(query.charge, (term) => ({ OR: billLabelTerm(term) })),
  ].filter((clause) => clause !== null);
  return clauses.length ? { AND: clauses } : {};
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

/** Resident filters go on the bill itself, so they reach a resident's bills whatever their source. */
function buildBillWhere(query: FilterBillsDTO, search: Prisma.BillWhereInput | null): Prisma.BillWhereInput {
  const amountBounds = {
    ...(query.amountMin !== undefined && { gte: query.amountMin }),
    ...(query.amountMax !== undefined && { lte: query.amountMax }),
  };

  return {
    ...(query.billId && { id: query.billId }),
    ...(query.leaseId && { leaseId: query.leaseId }),
    ...(query.ownershipId && { ownershipId: query.ownershipId }),
    ...(query.residentId && { residentId: query.residentId }),
    ...(query.propertyId && billSourceUnitWhere({ propertyId: query.propertyId })),
    // A cancelled bill shows under its own Cancelled filter, or when it is asked for by id.
    ...(query.status ? { status: query.status } : query.billId ? {} : NOT_CANCELLED),
    ...(query.type && { type: query.type }),
    ...(query.hasReading && { utilityDetail: { not: Prisma.DbNull } }),
    ...(Object.keys(amountBounds).length > 0 && { amount: amountBounds }),
    ...buildDueDateWhere(query),
    ...buildBillSearchWhere(query, search),
  };
}

@Injectable()
export class BillsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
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
      select: billSourceUnitSelect({ propertyId: true }),
    });
    if (!bill) throw new NotFoundException('Bill not found');
    scope.assertIncludes(billSourceUnit(bill).propertyId);
  }

  async createBill(
    leaseId: string,
    body: CreateBillDTO,
    actor: AuditActor | null = null,
    onCreated?: BillCreatedHook,
  ): Promise<BillListItem> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { id: leaseId },
      select: {
        id: true,
        residentId: true,
        billsElectricity: true,
        billsWater: true,
        unit: { select: { propertyId: true } },
      },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    await this.propertyScope.assertProperty(lease.unit.propertyId);
    const charge = await this.resolveCharge(body);
    assertLeaseBillsType(lease, charge.type);

    if (body.utilityDetail) assertUtilityBillType(charge.type);
    return this.insertBill(
      lease.unit.propertyId,
      actor,
      {
        organizationId: this.tenantPrisma.organizationId,
        ...leaseBillSource(lease),
        type: charge.type,
        chargeName: charge.chargeName,
        isDeposit: charge.isDeposit,
        dueDate: new Date(body.dueDate),
        notes: body.notes,
        ...billAmountFields(body),
      },
      onCreated,
    );
  }

  /**
   * Bills a refundable deposit on a lease after move-in, such as the system Security
   * Deposit. Staff then record its payment as for any bill, and the payment is held on
   * the lease's deposit ledger.
   */
  async createDepositBill(
    leaseId: string,
    body: PostDepositChargeDTO,
    actor: AuditActor | null = null,
    onCreated?: BillCreatedHook,
  ): Promise<BillListItem> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { id: leaseId },
      select: { id: true, residentId: true, terminatedAt: true, unit: { select: { propertyId: true } } },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    await this.propertyScope.assertProperty(lease.unit.propertyId);
    if (lease.terminatedAt) throw new ConflictException('This lease is terminated, so it takes no new deposits.');
    const item = await this.tenantPrisma.client.chargeItem.findFirst({
      where: { id: body.chargeItemId },
      select: { name: true, billType: true, isArchived: true, isDeposit: true },
    });
    if (!item) throw new NotFoundException('Charge item not found');
    if (!item.isDeposit) {
      throw new BadRequestException(
        `${item.name} is not tracked as a refundable deposit. Turn it on in Settings › Charge items, or add it as a regular bill.`,
      );
    }
    if (item.isArchived) throw new BadRequestException(`${item.name} is archived. Restore it in Settings › Charge items first.`);

    return this.insertBill(
      lease.unit.propertyId,
      actor,
      {
        organizationId: this.tenantPrisma.organizationId,
        ...leaseBillSource(lease),
        type: item.billType,
        chargeName: item.name,
        isDeposit: true,
        amount: body.amount,
        dueDate: new Date(body.dueDate),
        notes: body.notes?.trim() || null,
      },
      onCreated,
    );
  }

  async createOwnershipBill(
    ownershipId: string,
    body: CreateBillDTO,
    actor: AuditActor | null = null,
    onCreated?: BillCreatedHook,
  ): Promise<BillListItem> {
    const ownership = await this.tenantPrisma.client.unitOwnership.findFirst({
      where: { id: ownershipId },
      select: {
        id: true,
        residentId: true,
        billsElectricity: true,
        billsWater: true,
        unit: { select: { propertyId: true } },
      },
    });
    if (!ownership) throw new NotFoundException('Ownership not found');
    await this.propertyScope.assertProperty(ownership.unit.propertyId);
    const charge = await this.resolveCharge(body);
    if (charge.isDeposit) throw new BadRequestException(OWNERSHIP_DEPOSIT_REFUSAL);
    assertOwnershipBillsType(ownership, charge.type);

    if (body.utilityDetail) assertUtilityBillType(charge.type);
    return this.insertBill(
      ownership.unit.propertyId,
      actor,
      {
        organizationId: this.tenantPrisma.organizationId,
        ...ownershipBillSource(ownership),
        type: charge.type,
        chargeName: charge.chargeName,
        dueDate: new Date(body.dueDate),
        notes: body.notes,
        ...billAmountFields(body),
      },
      onCreated,
    );
  }

  private async resolveCharge(body: CreateBillDTO): Promise<ResolvedBillCharge> {
    return resolveBillCharge(this.tenantPrisma.client, body);
  }

  async getAllBills(query: FilterBillsDTO): Promise<PaginatedResponse<BillListItem>> {
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const whereFor = (search: Prisma.BillWhereInput | null) => scope.billWhere(buildBillWhere(query, search));

    const search = await this.searchBills(query.q);
    const { rows: bills, total } = await findExactFirst(
      query,
      { exactWhere: whereFor(search.exact), closeWhere: search.close && whereFor(search.close) },
      {
        find: (where, window) =>
          this.tenantPrisma.client.bill.findMany({
            where,
            // Many bills share a due date; the id keeps their order the same from page to page.
            orderBy: [{ dueDate: 'desc' }, { id: 'desc' }],
            ...window,
            include: billListInclude,
          }),
        count: (where) => this.tenantPrisma.client.bill.count({ where }),
      },
    );

    return toPaginated(bills.map(withPaymentTotals), total, query);
  }

  /**
   * Bills with every word as typed, then those a likely typo away: in the tenant's name,
   * or in the bill's label when no tenant has a name like it. A word from a bill type's
   * label is never read as a tenant's name, so "rent" does not add Renz's other bills.
   */
  private async searchBills(q: string | undefined): Promise<SearchTiers<Prisma.BillWhereInput>> {
    const terms = searchTerms(q);
    const unlabelled = terms.filter((term) => billTypesLabelled(singularTerm(term)).length === 0);
    const closeResidentIds = await findCloseResidents(this.tenantPrisma, unlabelled);

    const closeMatches = new Map<string, Prisma.BillWhereInput>();
    for (const term of unlabelled) {
      const residentIds = closeResidentIds.get(term);
      const match = residentIds ? { residentId: { in: residentIds } } : await this.closeBillLabel(term);
      if (match) closeMatches.set(term, match);
    }
    return searchTiers(terms, billSearchTerm, closeMatches);
  }

  /** Bills whose label is a likely typo away from `term`. Null when a tenant has that name: Walter is not Water. */
  private async closeBillLabel(term: string): Promise<Prisma.BillWhereInput | null> {
    const word = closeSearchWord(term);
    if (!word) return null;
    const { client } = this.tenantPrisma;
    const namesake = await client.resident.findFirst({ where: personNameTerm(term), select: { id: true } });
    if (namesake) return null;

    const charges = await client.bill.groupBy({ by: ['chargeName'], where: { chargeName: { not: null } } });
    const isClose = (label: string) => !label.toLowerCase().includes(term) && isCloseTo(word, label);
    const chargeNames = charges.flatMap(({ chargeName }) => (chargeName && isClose(chargeName) ? [chargeName] : []));
    const types = Object.values(BillType).filter((type) => isClose(BILL_TYPE_LABELS[type]));
    if (chargeNames.length === 0 && types.length === 0) return null;
    return { OR: [{ chargeName: { in: chargeNames } }, { chargeName: null, type: { in: types } }] };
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
      const outstanding = billBalance(bill).balance;
      add(summary.unpaid, outstanding);
      if (bill.dueDate < today) add(summary.overdue, outstanding);
      else if (bill.dueDate.getTime() === today.getTime()) add(summary.dueToday, outstanding);
    }
    return summary;
  }

  async getBill(id: string): Promise<BillDetail> {
    const bill = await this.tenantPrisma.client.bill.findFirst({
      where: { id },
      include: {
        ...billDetailLeaseSelect,
        payments: { orderBy: { paidOn: 'desc' as const }, include: PAYMENT_DESTINATION_INCLUDE },
      },
    });
    if (!bill) throw new NotFoundException('Bill not found');
    await this.propertyScope.assertProperty(billSourceUnit(bill).property.id);

    const { payments, lease: leaseRow, ownership, ...rest } = bill;
    const confirmed = payments.filter((payment) => payment.voidedAt === null);
    const listLease = leaseRow && { id: leaseRow.id, resident: leaseRow.resident, unit: leaseRow.unit };
    const listOwnership = ownership && { id: ownership.id, resident: ownership.resident, unit: ownership.unit };
    return {
      ...withPaymentTotals({
        ...rest,
        ownership: listOwnership,
        lease: listLease,
        payments: confirmed.map(({ amount }) => ({ amount })),
      }),
      lease: leaseRow && {
        ...leaseRow,
        ...toLeaseRentWire({
          rentPricingBasis: leaseRow.rentPricingBasis ?? PricingBasis.FIXED,
          rentFloorAreaSqm: leaseRow.rentFloorAreaSqm ?? null,
          rentRatePerSqm: leaseRow.rentRatePerSqm ?? null,
        }),
      },
      ...(listOwnership ? { ownership: listOwnership } : {}),
      payments: payments.map(toPaymentResponse),
    };
  }

  async updateBill(id: string, body: UpdateBillDTO, actor: AuditActor | null = null): Promise<BillListItem> {
    const existing = await this.tenantPrisma.client.bill.findFirst({
      where: { id },
      include: {
        lease: { select: { billsElectricity: true, billsWater: true, unit: { select: { propertyId: true } } } },
        ownership: {
          select: {
            billsElectricity: true,
            billsWater: true,
            unit: { select: { propertyId: true } },
          },
        },
      },
    });
    if (!existing) throw new NotFoundException('Bill not found');
    await this.propertyScope.assertProperty(billSourceUnit(existing).propertyId);
    if (existing.status === BillStatus.CANCELLED) throw new ConflictException(CANCELLED_BILL_REFUSAL);
    const nextAmount = body.amount === undefined ? undefined : new Prisma.Decimal(body.amount);
    const changesAmount = nextAmount !== undefined && !nextAmount.equals(existing.amount);
    const changesSomethingElse =
      (body.type !== undefined && body.type !== existing.type) ||
      (body.dueDate !== undefined && new Date(body.dueDate).getTime() !== existing.dueDate.getTime()) ||
      (body.notes !== undefined && body.notes !== existing.notes) ||
      body.utilityDetail !== undefined;
    if (existing.status === BillStatus.PAID && (changesSomethingElse || !changesAmount)) {
      throw new ConflictException('Cannot update a paid bill');
    }
    const changesType = body.type !== undefined && body.type !== existing.type;
    if (changesType && existing.isDeposit) {
      throw new BadRequestException('A deposit bill keeps its type, so its payments stay on the deposit ledger.');
    }
    if (changesType && existing.type === BillType.PARKING_PASS) {
      throw new BadRequestException('A parking pass bill keeps its type. To stop it, turn off auto-renew or end the pass.');
    }
    if (changesType && body.type === BillType.PARKING_PASS) {
      throw new BadRequestException(MANUAL_BILL_TYPE_MESSAGE);
    }

    const finalType = body.type ?? existing.type;
    // Turning a bill into electricity or water counts as billing it; an existing utility bill stays editable.
    if (finalType !== existing.type && existing.lease) assertLeaseBillsType(existing.lease, finalType);
    if (finalType !== existing.type && existing.ownership) assertOwnershipBillsType(existing.ownership, finalType);
    let utilityDetail: Prisma.InputJsonObject | typeof Prisma.DbNull | undefined;
    let amount: Prisma.Decimal | number | undefined = body.amount;

    if (body.utilityDetail === null) {
      utilityDetail = Prisma.DbNull;
    } else if (body.utilityDetail) {
      assertUtilityBillType(finalType);
      // An edited reading keeps the tax basis the bill was created with unless the edit names one.
      ({ amount, utilityDetail } = utilityBillFields({
        ...body.utilityDetail,
        taxBasis: body.utilityDetail.taxBasis ?? storedTaxBasis(existing.utilityDetail),
      }));
    } else if (existing.utilityDetail !== null) {
      if (!UTILITY_BILL_TYPES.includes(finalType)) {
        utilityDetail = Prisma.DbNull;
      } else if (body.amount !== undefined) {
        throw new BadRequestException('This amount comes from the meter reading. Edit the reading, or clear it first.');
      }
    }

    const propertyId = billSourceUnit(existing).propertyId;
    const resolvedAmount = amount === undefined ? undefined : new Prisma.Decimal(amount);
    const bill = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockBill(tx, id);
      await assertBillNotCancelled(tx, id);
      if (resolvedAmount !== undefined) {
        const paid = await sumConfirmedPayments(tx, id);
        if (resolvedAmount.lt(paid)) {
          throw new ConflictException(`Amount cannot be below the ${paid.toFixed(2)} already paid on this bill.`);
        }
      }
      const updated = await tx.bill.update({
        where: { id },
        data: {
          type: body.type,
          amount,
          dueDate: body.dueDate ? new Date(body.dueDate) : undefined,
          notes: body.notes,
          utilityDetail,
        },
        include: billListInclude,
      });
      const diff = changedFields({
        label: [billLabel(existing), billLabel(updated)],
        amount: [money(existing.amount), money(updated.amount)],
        dueDate: [isoDay(existing.dueDate), isoDay(updated.dueDate)],
        notes: [existing.notes, updated.notes],
      });
      if (diff) {
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.BILL_EDITED,
          actor,
          target: { type: AuditTargetType.BILL, id: updated.id, label: billLabel(updated) },
          propertyId,
          before: diff.before,
          after: diff.after,
        });
      }
      if (resolvedAmount !== undefined) await recomputeBillSettlement(tx, id);
      return updated;
    });
    return withPaymentTotals(bill);
  }

  /**
   * Cancels an unpaid bill with a reason. It stays on record as cancelled, with who
   * cancelled it and when, is no longer owed, and frees its billing period. Refused for the
   * bills deletion was refused for (paid, with payment history, a late fee, rent with a
   * late fee, a month a renewing pass bills by itself), and while a Residence Care proof
   * for it awaits review.
   */
  async cancelBill(id: string, body: CancelBillDTO, actor: AuditActor | null = null): Promise<BillListItem> {
    const reason = body.reason.trim();
    if (!reason) throw new BadRequestException('Give a reason for cancelling this bill.');
    const existing = await this.tenantPrisma.client.bill.findFirst({
      where: { id },
      select: { id: true, ...billSourceUnitSelect({ propertyId: true }) },
    });
    if (!existing) throw new NotFoundException('Bill not found');
    await this.propertyScope.assertProperty(billSourceUnit(existing).propertyId);

    await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      await lockBill(tx, id);
      await this.assertCancellable(tx, id);
      await cancelBillRecord(tx, id, { reason, actor });
    });
    const cancelled = await this.tenantPrisma.client.bill.findFirstOrThrow({ where: { id }, include: billListInclude });
    return withPaymentTotals(cancelled);
  }

  /** Read under the bill's lock, so a payment or proof cannot land between the check and the cancel. */
  private async assertCancellable(tx: Prisma.TransactionClient, id: string): Promise<void> {
    const bill = await tx.bill.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        sourceRentBillId: true,
        parkingPassId: true,
        billingPeriod: true,
        lateFeeBill: { select: { id: true } },
        _count: { select: { payments: true } },
      },
    });
    if (bill.status === BillStatus.CANCELLED) throw new ConflictException('This bill is already cancelled.');
    if (bill.status === BillStatus.PAID) throw new ConflictException('Cannot cancel a paid bill');
    if (bill._count.payments > 0) {
      throw new ConflictException('This bill has payment history and cannot be cancelled');
    }
    if (bill.sourceRentBillId) throw new ConflictException('This late fee bill cannot be cancelled');
    if (bill.lateFeeBill) throw new ConflictException('This rent bill has a late fee and cannot be cancelled');
    const pendingProof = await tx.paymentSubmission.count({
      where: { billId: id, status: PaymentSubmissionStatus.PENDING_REVIEW },
    });
    if (pendingProof > 0) {
      throw new ConflictException(
        'A Residence Care proof for this bill is awaiting review. Approve or reject it first.',
      );
    }
    await this.assertNotRenewingPassBill(tx, bill);
  }

  private async insertBill(
    propertyId: string,
    actor: AuditActor | null,
    data: Prisma.BillUncheckedCreateInput,
    onCreated?: BillCreatedHook,
  ): Promise<BillListItem> {
    const bill = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const created = await tx.bill.create({ data, include: billListInclude });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.BILL_CREATED,
        actor,
        target: { type: AuditTargetType.BILL, id: created.id, label: billLabel(created) },
        propertyId,
        after: {
          label: billLabel(created),
          amount: money(created.amount),
          dueDate: isoDay(created.dueDate),
          status: 'Unpaid',
        },
      });
      await onCreated?.(tx, created);
      return created;
    });
    return withPaymentTotals(bill);
  }

  /**
   * An open auto-renew pass bills the month after its latest billed month by itself, so
   * cancelling that latest bill would only raise it again. It is stopped from the pass.
   * Earlier unpaid months, a bill raised with auto-renew off, and any bill of an ended
   * pass can be cancelled here.
   */
  private async assertNotRenewingPassBill(
    tx: Prisma.TransactionClient,
    bill: { parkingPassId: string | null; billingPeriod: Date | null },
  ): Promise<void> {
    if (!bill.parkingPassId || !bill.billingPeriod) return;
    const pass = await tx.parkingPass.findFirst({
      where: { id: bill.parkingPassId },
      select: { plateDisplay: true, paidUntil: true, autoRenew: true, endedAt: true },
    });
    const renewing = pass !== null && pass.endedAt === null && pass.autoRenew;
    if (!renewing || utcDay(bill.billingPeriod).getTime() <= utcDay(pass.paidUntil).getTime()) return;
    const laterMonths = await tx.bill.count({
      where: { parkingPassId: bill.parkingPassId, billingPeriod: { gt: bill.billingPeriod }, ...NOT_CANCELLED },
    });
    if (laterMonths > 0) return;
    throw new ConflictException(
      `This bill keeps parking pass ${pass.plateDisplay} renewing. Turn off auto-renew on the pass to cancel it.`,
    );
  }
}
