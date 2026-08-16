import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, Prisma } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../../common/utils/lease-filters.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateLeaseDTO } from './dto/create-lease.dto';
import { FilterLeasesDTO } from './dto/filter-leases.dto';
import { UpdateLeaseDTO } from './dto/update-lease.dto';

export interface LeaseResponse {
  id: string;
  startDate: Date;
  endDate: Date;
  monthlyRent: Prisma.Decimal;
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

      return tx.lease.create({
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
    });
  }

  async getAllLeases(query: FilterLeasesDTO): Promise<PaginatedResponse<LeaseListItem>> {
    const today = dateOnlyToday();
    const where: Prisma.LeaseWhereInput = {
      ...(query.unitId && { unitId: query.unitId }),
      ...(query.tenantId && { tenantId: query.tenantId }),
      ...(query.active === true && activeLeaseFilter(today)),
      ...(query.active === false && { NOT: activeLeaseFilter(today) }),
    };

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

    return toPaginated(leases, total, query);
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
    return lease;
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
    return lease;
  }

  async terminateLease(id: string): Promise<LeaseResponse> {
    // Date-only compare: a lease ending today must still be terminable.
    const today = dateOnlyToday();
    const existing = await this.tenantPrisma.client.lease.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Lease not found');
    if (existing.terminatedAt) throw new ConflictException('Lease is already terminated');
    if (existing.endDate < today) throw new ConflictException('Lease has already ended');

    return this.tenantPrisma.client.lease.update({
      where: { id },
      data: { terminatedAt: new Date() },
    });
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
