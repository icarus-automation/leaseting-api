import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../../common/utils/lease-filters.util';
import {
  LeaseRentCharge,
  toRentCharges,
} from '../../common/utils/lease-rent-charges.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
// Pure date helper — no billing behaviour comes along with it.
import { addDaysUtc } from '../bills/billing-period.util';
import { CreateLeaseDTO } from './dto/create-lease.dto';
import { FilterLeasesDTO } from './dto/filter-leases.dto';
import { UpdateLeaseDTO } from './dto/update-lease.dto';

export interface LeaseResponse {
  id: string;
  startDate: Date;
  endDate: Date;
  monthlyRent: Prisma.Decimal;
  /** null for older, hand-entered, or malformed rent charge snapshots. */
  rentCharges: LeaseRentCharge[] | null;
  dueDay: number;
  terminatedAt: Date | null;
  notes: string | null;
  unitId: string;
  tenantId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface LeaseListItem extends LeaseResponse {
  tenant: { id: string; firstName: string; lastName: string };
  unit: { id: string; unitNo: string; property: { id: string; name: string } };
}

export interface LeaseBillItem {
  id: string;
  type: BillType;
  amount: Prisma.Decimal;
  dueDate: Date;
  status: BillStatus;
  paidAt: Date | null;
}

export interface LeaseDetail extends LeaseListItem {
  bills: LeaseBillItem[];
}

const leaseRelationsSelect = {
  tenant: { select: { id: true, firstName: true, lastName: true } },
  unit: { select: { id: true, unitNo: true, property: { select: { id: true, name: true } } } },
} as const;

function withValidatedRentCharges<T extends { rentCharges: Prisma.JsonValue | null }>(
  lease: T,
): Omit<T, 'rentCharges'> & { rentCharges: LeaseRentCharge[] | null } {
  const { rentCharges, ...rest } = lease;
  return { ...rest, rentCharges: toRentCharges(rentCharges) };
}

/**
 * End-date bounds for the renewal queue.
 *
 * `expiringInDays` is expressed as a window starting today rather than as a
 * bare upper bound, so a lease that ended last March cannot surface in a list
 * headed "expiring in the next 30 days".
 */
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

/**
 * Every narrowing the grid offers, merged into one clause.
 *
 * `active` and the end-date filters both write `terminatedAt` and `endDate`,
 * so they are composed through an `AND` rather than spread over each other —
 * "active leases expiring in 30 days" has to mean both conditions, not
 * whichever one was written last.
 */
function buildLeaseWhere(query: FilterLeasesDTO, today: Date): Prisma.LeaseWhereInput {
  const conditions: Prisma.LeaseWhereInput[] = [];
  if (query.active === true) conditions.push(activeLeaseFilter(today));
  if (query.active === false) conditions.push({ NOT: activeLeaseFilter(today) });

  const endDate = buildEndDateWhere(query, today);
  if (Object.keys(endDate).length > 0) conditions.push(endDate);

  return {
    ...(query.unitId && { unitId: query.unitId }),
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
    ...(conditions.length > 0 && { AND: conditions }),
  };
}

@Injectable()
export class LeasesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
  ) {}

  async createLease(body: CreateLeaseDTO): Promise<LeaseListItem> {
    const startDate = new Date(body.startDate);
    const endDate = new Date(body.endDate);
    this.validateDateRange(startDate, endDate);

    // Atomic check-then-create: without the transaction, two concurrent
    // requests could both pass the overlap check and double-book the unit.
    return runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const [unit, tenant] = await Promise.all([
        tx.unit.findFirst({ where: { id: body.unitId, isArchived: false }, select: { id: true } }),
        tx.tenant.findFirst({ where: { id: body.tenantId, isArchived: false }, select: { id: true } }),
      ]);
      if (!unit) throw new NotFoundException('Unit not found');
      if (!tenant) throw new NotFoundException('Tenant not found');

      await this.assertNoOverlappingLease(tx, body.unitId, startDate, endDate);

      const lease = await tx.lease.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          unitId: body.unitId,
          tenantId: body.tenantId,
          startDate,
          endDate,
          monthlyRent: body.monthlyRent,
          dueDay: body.dueDay,
          notes: body.notes,
        },
        include: leaseRelationsSelect,
      });
      return withValidatedRentCharges(lease);
    });
  }

  async getAllLeases(query: FilterLeasesDTO): Promise<PaginatedResponse<LeaseListItem>> {
    const where = buildLeaseWhere(query, dateOnlyToday());

    const [leases, total] = await Promise.all([
      this.tenantPrisma.client.lease.findMany({
        where,
        orderBy: { startDate: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: leaseRelationsSelect,
      }),
      this.tenantPrisma.client.lease.count({ where }),
    ]);

    return toPaginated(leases.map(withValidatedRentCharges), total, query);
  }

  async getLease(id: string): Promise<LeaseDetail> {
    const lease = await this.tenantPrisma.client.lease.findFirst({
      where: { id },
      include: {
        ...leaseRelationsSelect,
        bills: {
          orderBy: { dueDate: 'desc' },
          select: { id: true, type: true, amount: true, dueDate: true, status: true, paidAt: true },
        },
      },
    });
    if (!lease) throw new NotFoundException('Lease not found');
    return withValidatedRentCharges(lease);
  }

  async updateLease(id: string, body: UpdateLeaseDTO): Promise<LeaseListItem> {
    const existing = await this.tenantPrisma.client.lease.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Lease not found');
    if (existing.terminatedAt) throw new ConflictException('Cannot update a terminated lease');

    const startDate = body.startDate ? new Date(body.startDate) : existing.startDate;
    const endDate = body.endDate ? new Date(body.endDate) : existing.endDate;
    if (body.startDate || body.endDate) {
      this.validateDateRange(startDate, endDate);
      await this.assertNoOverlappingLease(this.tenantPrisma.client, existing.unitId, startDate, endDate, id);
    }

    const lease = await this.tenantPrisma.client.lease.update({
      where: { id },
      data: {
        startDate: body.startDate ? startDate : undefined,
        endDate: body.endDate ? endDate : undefined,
        monthlyRent: body.monthlyRent,
        dueDay: body.dueDay,
        notes: body.notes,
      },
      include: leaseRelationsSelect,
    });
    return withValidatedRentCharges(lease);
  }

  async terminateLease(id: string): Promise<LeaseResponse> {
    // Date-only compare: a lease ending today must still be terminable.
    const today = dateOnlyToday();
    const existing = await this.tenantPrisma.client.lease.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Lease not found');
    if (existing.terminatedAt) throw new ConflictException('Lease is already terminated');
    if (existing.endDate < today) throw new ConflictException('Lease has already ended');

    const lease = await this.tenantPrisma.client.lease.update({
      where: { id },
      data: { terminatedAt: new Date() },
    });
    return withValidatedRentCharges(lease);
  }

  private validateDateRange(startDate: Date, endDate: Date): void {
    if (endDate <= startDate) {
      throw new BadRequestException('endDate must be after startDate');
    }
  }

  // One lease per unit per period. Terminated leases vacated the unit early,
  // so they never block a new lease. Takes the DB handle so it can run on a
  // transaction connection (create) or the tenant client (update).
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
