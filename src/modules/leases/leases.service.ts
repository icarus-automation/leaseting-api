import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, BillStatus, BillType, PricingBasis, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import {
  SearchTiers,
  containsText,
  findExactFirst,
  personNameTerm,
  searchTerms,
  searchTiers,
} from '../../common/utils/text-search.util';
import { activeLeaseFilter } from './lease-filters.util';
import {
  LeaseRentCharge,
  toRentCharges,
} from './lease-rent-charges.util';
import { isoDay, money, changedFields } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { findCloseResidents } from '../../core/database/close-names';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { NOT_CANCELLED } from '../bills/bill-cancellation';
import { totalBalance, withPaidAmount } from '../bills/bill-balance';
import { addDaysUtc } from '../bills/billing-period.util';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../bills/confirmed-payment.const';
import { CreateLeaseDTO } from './dto/create-lease.dto';
import { FilterLeasesDTO } from './dto/filter-leases.dto';
import { UpdateLeaseDTO } from './dto/update-lease.dto';
import { PROPERTY_UTILITY_DEFAULTS_SELECT, resolveLeaseUtilityBilling } from './lease-utility-billing.util';
import { assertLeaseAllowed } from '../properties/property-mode.util';
import { defaultLateFeePolicy, leaseLateFeeColumns } from '../late-fees/late-fee-policy';
import { UpdateLeaseLateFeesDTO } from './dto/update-lease-late-fees.dto';
import { LeaseLateFeesResponse, readLeaseLateFees, updateLeaseLateFees } from './lease-late-fees';
import { assertLeaseRentEditable, snapshotLeaseRent, toLeaseRentWire } from '../properties/rent-pricing';

export interface LeaseResponse {
  id: string;
  startDate: Date;
  endDate: Date;
  monthlyRent: Prisma.Decimal;
  rentCharges: LeaseRentCharge[] | null;
  rentPricingBasis: PricingBasis;
  rentFloorAreaSqm: number | null;
  rentRatePerSqm: number | null;
  dueDay: number;
  terminatedAt: Date | null;
  notes: string | null;
  billsElectricity: boolean;
  billsWater: boolean;
  /** Whether late fees post on this lease's overdue rent, from the policy locked on it. Off by default. */
  autoLateFeesEnabled: boolean;
  unitId: string;
  residentId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface LeaseListItem extends LeaseResponse {
  resident: { id: string; firstName: string; lastName: string };
  unit: { id: string; unitNo: string; property: { id: string; name: string } };
}

/** A row of the Leases list. */
export interface LeaseListRow extends LeaseListItem {
  /** Refundable deposit the lease holds, or null when the viewer may not see payments. */
  heldDeposit: string | null;
}

/** What is still open on a lease, for the End lease confirmation. */
export interface LeaseMoveOutSummary {
  heldDeposit: string;
  unpaidBills: { count: number; balance: string };
}

export interface LeaseBillItem {
  id: string;
  type: BillType;
  amount: Prisma.Decimal;
  dueDate: Date;
  status: BillStatus;
  paidAt: Date | null;
  /** Confirmed payments so far. Above zero on an unpaid bill means it is partly paid. */
  paidAmount: Prisma.Decimal;
  /** A refundable deposit: held on the lease's deposit ledger once paid. */
  isDeposit: boolean;
}

export interface LeaseDetail extends LeaseListItem {
  bills: LeaseBillItem[];
  lateFees: LeaseLateFeesResponse;
}

const leaseRelationsSelect = {
  resident: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
} as const;

function withValidatedRentCharges<
  T extends {
    rentCharges?: Prisma.JsonValue | null;
    rentPricingBasis?: PricingBasis;
    rentFloorAreaSqm?: Prisma.Decimal | null;
    rentRatePerSqm?: Prisma.Decimal | null;
  },
>(
  lease: T,
): Omit<T, 'rentCharges' | 'rentPricingBasis' | 'rentFloorAreaSqm' | 'rentRatePerSqm' | LeaseLateFeeSnapshotKey> & {
  rentCharges: LeaseRentCharge[] | null;
} & ReturnType<typeof toLeaseRentWire> {
  const {
    rentCharges = null,
    rentPricingBasis = PricingBasis.FIXED,
    rentFloorAreaSqm = null,
    rentRatePerSqm = null,
    ...rest
  } = lease;
  // Lease detail shows the locked late-fee policy as `lateFees`, so the raw columns stay out.
  const wire: Record<string, unknown> = { ...rest };
  for (const key of LEASE_LATE_FEE_SNAPSHOT_KEYS) delete wire[key];
  return {
    ...(wire as Omit<T, 'rentCharges' | 'rentPricingBasis' | 'rentFloorAreaSqm' | 'rentRatePerSqm' | LeaseLateFeeSnapshotKey>),
    rentCharges: toRentCharges(rentCharges),
    ...toLeaseRentWire({ rentPricingBasis, rentFloorAreaSqm, rentRatePerSqm }),
  };
}

type LeaseLateFeeSnapshotKey =
  | 'lateFeeSource'
  | 'lateFeeGraceDays'
  | 'lateFeeBasis'
  | 'lateFeeFixedAmount'
  | 'lateFeePercentRate'
  | 'lateFeePolicyAt';

const LEASE_LATE_FEE_SNAPSHOT_KEYS: readonly LeaseLateFeeSnapshotKey[] = [
  'lateFeeSource',
  'lateFeeGraceDays',
  'lateFeeBasis',
  'lateFeeFixedAmount',
  'lateFeePercentRate',
  'lateFeePolicyAt',
];

function buildEndDateWhere(query: FilterLeasesDTO, today: Date): Prisma.LeaseWhereInput {
  if (query.expiringInDays !== undefined) {
    return {
      terminatedAt: null,
      endDate: { gte: today, lte: addDaysUtc(today, query.expiringInDays) },
    };
  }
  if (!query.endFrom && !query.endTo) return {};

  return {
    endDate: {
      ...(query.endFrom && { gte: new Date(query.endFrom) }),
      ...(query.endTo && { lte: new Date(query.endTo) }),
    },
  };
}

/** A word of the search box: in the tenant's name or the unit number. */
function leaseSearchTerm(term: string): Prisma.LeaseWhereInput {
  return { OR: [{ resident: personNameTerm(term) }, { unit: { unitNo: containsText(term) } }] };
}

function buildLeaseWhere(
  query: FilterLeasesDTO,
  today: Date,
  search: Prisma.LeaseWhereInput | null,
): Prisma.LeaseWhereInput {
  const conditions: Prisma.LeaseWhereInput[] = [];
  if (query.active === true) conditions.push(activeLeaseFilter(today));
  if (query.active === false) conditions.push({ NOT: activeLeaseFilter(today) });

  const endDate = buildEndDateWhere(query, today);
  if (Object.keys(endDate).length > 0) conditions.push(endDate);

  // Under AND: a unit number search would otherwise collide with the property filter's `unit`.
  if (search) conditions.push(search);

  return {
    ...(query.unitId && { unitId: query.unitId }),
    ...(query.residentId && { residentId: query.residentId }),
    ...(query.propertyId && { unit: { propertyId: query.propertyId } }),
    ...(conditions.length > 0 && { AND: conditions }),
  };
}

@Injectable()
export class LeasesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly audit: AuditEventsService,
  ) {}

  async createLease(body: CreateLeaseDTO, actor: AuditActor | null = null): Promise<LeaseListItem> {
    const startDate = new Date(body.startDate);
    const endDate = new Date(body.endDate);
    this.validateDateRange(startDate, endDate);

    return runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const [unit, resident] = await Promise.all([
        tx.unit.findFirst({
          where: { id: body.unitId, isArchived: false },
          select: {
            id: true,
            propertyId: true,
            pricingBasis: true,
            floorAreaSqm: true,
            ratePerSqmOverride: true,
            property: { select: { mode: true, defaultRatePerSqm: true, ...PROPERTY_UTILITY_DEFAULTS_SELECT } },
          },
        }),
        tx.resident.findFirst({ where: { id: body.residentId, isArchived: false }, select: { id: true } }),
      ]);
      if (!unit) throw new NotFoundException('Unit not found');
      if (!resident) throw new NotFoundException('Tenant not found');
      await this.propertyScope.assertProperty(unit.propertyId);
      await this.propertyScope.assertResident(body.residentId);
      assertLeaseAllowed(unit.property.mode);

      await this.assertNoOverlappingLease(tx, body.unitId, startDate, endDate);
      // Locked now and off: staff turn late fees on from Lease detail.
      const lateFeePolicy = await defaultLateFeePolicy(tx, unit.propertyId);

      const snapshot = snapshotLeaseRent(
        {
          pricingBasis: unit.pricingBasis ?? PricingBasis.FIXED,
          floorAreaSqm: unit.floorAreaSqm ?? null,
          ratePerSqmOverride: unit.ratePerSqmOverride ?? null,
          defaultRatePerSqm: unit.property?.defaultRatePerSqm ?? null,
        },
        new Prisma.Decimal(body.monthlyRent),
      );

      const lease = await tx.lease.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          unitId: body.unitId,
          residentId: body.residentId,
          startDate,
          endDate,
          dueDay: body.dueDay,
          notes: body.notes,
          monthlyRent: snapshot.monthlyRent,
          rentPricingBasis: snapshot.rentPricingBasis,
          rentFloorAreaSqm: snapshot.rentFloorAreaSqm,
          rentRatePerSqm: snapshot.rentRatePerSqm,
          ...resolveLeaseUtilityBilling(unit.property, body),
          ...leaseLateFeeColumns(lateFeePolicy, false),
        },
        include: leaseRelationsSelect,
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.LEASE_CREATED,
        actor,
        target: { type: AuditTargetType.LEASE, id: lease.id, label: leaseLabel(lease) },
        propertyId: lease.unit.property.id,
        after: {
          unit: lease.unit.unitNo,
          tenant: `${lease.resident.firstName} ${lease.resident.lastName}`.trim(),
          startDate: isoDay(lease.startDate),
          endDate: isoDay(lease.endDate),
          rent: money(lease.monthlyRent),
          status: 'Active',
        },
      });
      return withValidatedRentCharges(lease);
    });
  }

  /** `canViewDeposits` is whether the caller may see payments, which covers held deposits. */
  async getAllLeases(
    query: FilterLeasesDTO,
    { canViewDeposits = false }: { canViewDeposits?: boolean } = {},
  ): Promise<PaginatedResponse<LeaseListRow>> {
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const today = dateOnlyToday();
    const whereFor = (search: Prisma.LeaseWhereInput | null) => scope.leaseWhere(buildLeaseWhere(query, today, search));

    const search = await this.searchLeases(query.q);
    const { rows: leases, total } = await findExactFirst(
      query,
      { exactWhere: whereFor(search.exact), closeWhere: search.close && whereFor(search.close) },
      {
        find: (where, window) =>
          this.tenantPrisma.client.lease.findMany({
            where,
            orderBy: { startDate: 'desc' },
            ...window,
            include: { ...leaseRelationsSelect, depositLedger: { select: { heldBalance: true } } },
          }),
        count: (where) => this.tenantPrisma.client.lease.count({ where }),
      },
    );

    const rows = leases.map(({ depositLedger, ...lease }) => ({
      ...withValidatedRentCharges(lease),
      heldDeposit: canViewDeposits ? (depositLedger?.heldBalance ?? new Prisma.Decimal(0)).toFixed(2) : null,
    }));
    return toPaginated(rows, total, query);
  }

  /** Leases whose tenant or unit has every word, then those whose tenant's name is a likely typo away. */
  private async searchLeases(q: string | undefined): Promise<SearchTiers<Prisma.LeaseWhereInput>> {
    const terms = searchTerms(q);
    const closeIds = await findCloseResidents(this.tenantPrisma, terms);
    return searchTiers(
      terms,
      leaseSearchTerm,
      new Map([...closeIds].map(([term, ids]) => [term, { residentId: { in: ids } }])),
    );
  }

  /** The held deposit and unpaid bills the End lease confirmation mentions. */
  async getMoveOutSummary(id: string): Promise<LeaseMoveOutSummary> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { id },
      select: {
        unit: { select: { propertyId: true } },
        depositLedger: { select: { heldBalance: true } },
        bills: {
          where: { status: BillStatus.UNPAID },
          select: { amount: true, payments: CONFIRMED_PAYMENT_AMOUNT_SELECT },
        },
      },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    await this.propertyScope.assertProperty(lease.unit.propertyId);
    const balance = totalBalance(lease.bills);
    return {
      heldDeposit: (lease.depositLedger?.heldBalance ?? new Prisma.Decimal(0)).toFixed(2),
      unpaidBills: { count: lease.bills.length, balance: balance.toFixed(2) },
    };
  }

  async getLease(id: string): Promise<LeaseDetail> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { id },
      include: {
        ...leaseRelationsSelect,
        bills: {
          where: NOT_CANCELLED,
          orderBy: { dueDate: 'desc' },
          select: {
            id: true,
            type: true,
            chargeName: true,
            amount: true,
            dueDate: true,
            status: true,
            paidAt: true,
            isDeposit: true,
            payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
          },
        },
      },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    await this.propertyScope.assertProperty(lease.unit.property.id);
    const lateFees = await readLeaseLateFees(this.tenantPrisma.client, lease, lease.unit.property.id);
    return { ...withValidatedRentCharges(lease), bills: lease.bills.map(withPaidAmount), lateFees };
  }

  /** Turns automatic late fees on or off for the lease, locking the chosen policy on it. */
  async updateLateFees(
    id: string,
    body: UpdateLeaseLateFeesDTO,
    actor: AuditActor | null = null,
  ): Promise<LeaseLateFeesResponse> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { id },
      select: { unit: { select: { propertyId: true } } },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    await this.propertyScope.assertProperty(lease.unit.propertyId);
    return runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, (tx) =>
      updateLeaseLateFees(tx, this.audit, {
        organizationId: this.tenantPrisma.organizationId,
        leaseId: id,
        body,
        actor,
      }),
    );
  }

  async updateLease(id: string, body: UpdateLeaseDTO, actor: AuditActor | null = null): Promise<LeaseListItem> {
    const existing = await this.tenantPrisma.client.lease.findFirst({
      where: { id },
      include: { unit: { select: { propertyId: true } } },
    });
    if (!existing) throw new NotFoundException('Lease not found');
    await this.propertyScope.assertProperty(existing.unit.propertyId);
    if (existing.terminatedAt) throw new ConflictException('Cannot update a terminated lease');

    assertLeaseRentEditable(existing, body);

    const startDate = body.startDate ? new Date(body.startDate) : existing.startDate;
    const endDate = body.endDate ? new Date(body.endDate) : existing.endDate;
    if (body.startDate || body.endDate) {
      this.validateDateRange(startDate, endDate);
      await this.assertNoOverlappingLease(this.tenantPrisma.client, existing.unitId, startDate, endDate, id);
    }

    const lease = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.lease.update({
        where: { id },
        data: {
          startDate: body.startDate ? startDate : undefined,
          endDate: body.endDate ? endDate : undefined,
          monthlyRent: existing.rentPricingBasis === PricingBasis.PER_SQM ? undefined : body.monthlyRent,
          dueDay: body.dueDay,
          notes: body.notes,
          // Only future utility runs read these: bills already raised stay as they are.
          billsElectricity: body.billsElectricity,
          billsWater: body.billsWater,
        },
        include: leaseRelationsSelect,
      });
      const diff = changedFields({
        startDate: [isoDay(existing.startDate), isoDay(updated.startDate)],
        endDate: [isoDay(existing.endDate), isoDay(updated.endDate)],
        rent: [money(existing.monthlyRent), money(updated.monthlyRent)],
        dueDay: [existing.dueDay, updated.dueDay],
        notes: [existing.notes, updated.notes],
        electricity: [existing.billsElectricity ? 'Billed' : 'Not billed', updated.billsElectricity ? 'Billed' : 'Not billed'],
        water: [existing.billsWater ? 'Billed' : 'Not billed', updated.billsWater ? 'Billed' : 'Not billed'],
      });
      if (diff) {
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.LEASE_EDITED,
          actor,
          target: { type: AuditTargetType.LEASE, id: updated.id, label: leaseLabel(updated) },
          propertyId: updated.unit.property.id,
          before: diff.before,
          after: diff.after,
        });
      }
      return updated;
    });
    return withValidatedRentCharges(lease);
  }

  async terminateLease(id: string, actor: AuditActor | null = null): Promise<LeaseResponse> {
    const today = dateOnlyToday();
    const existing = await this.tenantPrisma.client.lease.findFirst({
      where: { id },
      include: { unit: { select: { propertyId: true } } },
    });
    if (!existing) throw new NotFoundException('Lease not found');
    await this.propertyScope.assertProperty(existing.unit.propertyId);
    if (existing.terminatedAt) throw new ConflictException('Lease is already terminated');
    if (existing.endDate < today) throw new ConflictException('Lease has already ended');

    const lease = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.lease.update({
        where: { id },
        data: { terminatedAt: new Date() },
        include: leaseRelationsSelect,
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.LEASE_TERMINATED,
        actor,
        target: { type: AuditTargetType.LEASE, id: updated.id, label: leaseLabel(updated) },
        propertyId: updated.unit.property.id,
        before: { status: 'Active' },
        after: { status: 'Terminated' },
      });
      return updated;
    });
    return withValidatedRentCharges(lease);
  }

  private validateDateRange(startDate: Date, endDate: Date): void {
    if (endDate <= startDate) {
      throw new BadRequestException('The end date must be after the start date.');
    }
  }

  private async assertNoOverlappingLease(
    db: { lease: { findFirst(args: Prisma.LeaseFindFirstArgs): Promise<unknown> } },
    unitId: string,
    startDate: Date,
    endDate: Date,
    excludeLeaseId?: string,
  ): Promise<void> {
    const overlapping = await db.lease.findFirst({
      where: {
        unitId,
        terminatedAt: null,
        startDate: { lte: endDate },
        endDate: { gte: startDate },
        ...(excludeLeaseId && { id: { not: excludeLeaseId } }),
      },
      select: { id: true },
    });
    if (overlapping) {
      throw new ConflictException('Unit already has a lease overlapping this period');
    }
  }
}

function leaseLabel(lease: {
  resident: { firstName: string; lastName: string };
  unit: { unitNo: string };
}): string {
  return `${lease.resident.firstName} ${lease.resident.lastName}`.trim() + ` · ${lease.unit.unitNo}`;
}
