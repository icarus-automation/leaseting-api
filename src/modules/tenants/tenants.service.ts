import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, Prisma, Tenant } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../../common/utils/lease-filters.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { CreateTenantDTO } from './dto/create-tenant.dto';
import { FilterTenantsDTO } from './dto/filter-tenants.dto';
import { UpdateTenantDTO } from './dto/update-tenant.dto';
import { TenantDocumentResponse, toTenantDocumentResponse } from './tenant-documents.service';

export interface TenantResponse {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  contactNo: string;
  photoUrl: string | null;
  notes: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface TenantLeaseBillItem {
  id: string;
  type: BillType;
  amount: Prisma.Decimal;
  dueDate: Date;
  status: BillStatus;
  paidAt: Date | null;
}

export interface TenantLeaseItem {
  id: string;
  startDate: Date;
  endDate: Date;
  monthlyRent: Prisma.Decimal;
  dueDay: number;
  terminatedAt: Date | null;
  unit: {
    id: string;
    unitNo: string;
    property: { id: string; name: string };
  };
  /** Ordered by dueDate descending — powers the profile's billing history. */
  bills: TenantLeaseBillItem[];
}

export interface TenantDetail extends TenantResponse {
  leases: TenantLeaseItem[];
  documents: TenantDocumentResponse[];
  /** Sum of UNPAID bill amounts across all of the tenant's leases. */
  outstandingBalance: Prisma.Decimal;
  unpaidBillCount: number;
  /** Earliest UNPAID due date (past-due counts), or null when settled. */
  nextDueDate: Date | null;
}

@Injectable()
export class TenantsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
  ) {}

  async createTenant(body: CreateTenantDTO, photo: Express.Multer.File | undefined): Promise<TenantResponse> {
    const photoKey = photo ? await this.storage.uploadObject(photo, 'tenants') : null;

    try {
      const tenant = await this.tenantPrisma.client.tenant.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          firstName: body.firstName,
          lastName: body.lastName,
          email: body.email,
          contactNo: body.contactNo,
          notes: body.notes,
          photoKey,
        },
      });
      return this.toTenantResponse(tenant);
    } catch (error) {
      if (photoKey) await this.storage.deleteObject(photoKey);
      throw error;
    }
  }

  async getAllTenants(query: FilterTenantsDTO): Promise<PaginatedResponse<TenantResponse>> {
    const where: Prisma.TenantWhereInput = {
      isArchived: false,
      ...(query.q && {
        OR: [
          { firstName: { contains: query.q, mode: 'insensitive' } },
          { lastName: { contains: query.q, mode: 'insensitive' } },
        ],
      }),
    };

    const [tenants, total] = await Promise.all([
      this.tenantPrisma.client.tenant.findMany({
        where,
        // Newest first — a freshly added tenant lands at the top of the list
        // instead of popping in mid-table under alphabetical order.
        orderBy: [{ createdAt: 'desc' }, { lastName: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.tenantPrisma.client.tenant.count({ where }),
    ]);

    return toPaginated(
      tenants.map((tenant) => this.toTenantResponse(tenant)),
      total,
      query,
    );
  }

  async getTenant(id: string): Promise<TenantDetail> {
    const tenant = await this.tenantPrisma.client.tenant.findFirst({
      where: { id, isArchived: false },
      include: {
        leases: {
          orderBy: { startDate: 'desc' },
          select: {
            id: true,
            startDate: true,
            endDate: true,
            monthlyRent: true,
            dueDay: true,
            terminatedAt: true,
            unit: {
              select: {
                id: true,
                unitNo: true,
                property: { select: { id: true, name: true } },
              },
            },
            bills: {
              orderBy: { dueDate: 'desc' },
              select: {
                id: true,
                type: true,
                amount: true,
                dueDate: true,
                status: true,
                paidAt: true,
              },
            },
          },
        },
        documents: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!tenant) throw new NotFoundException('Tenant not found');

    const { leases, documents, ...rest } = tenant;
    const unpaidBills = leases
      .flatMap((lease) => lease.bills)
      .filter((bill) => bill.status === BillStatus.UNPAID);

    return {
      ...this.toTenantResponse(rest),
      leases,
      documents: documents.map((document) => toTenantDocumentResponse(document, this.storage)),
      outstandingBalance: unpaidBills.reduce(
        (sum, bill) => sum.plus(bill.amount),
        new Prisma.Decimal(0),
      ),
      unpaidBillCount: unpaidBills.length,
      nextDueDate: unpaidBills.reduce<Date | null>(
        (earliest, bill) => (earliest === null || bill.dueDate < earliest ? bill.dueDate : earliest),
        null,
      ),
    };
  }

  async updateTenant(
    id: string,
    body: UpdateTenantDTO,
    photo: Express.Multer.File | undefined,
  ): Promise<TenantResponse> {
    const existing = await this.tenantPrisma.client.tenant.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Tenant not found');

    const photoKey = photo ? await this.storage.uploadObject(photo, 'tenants') : undefined;
    const removeExisting = !photo && body.removePhoto === true;

    try {
      const tenant = await this.tenantPrisma.client.tenant.update({
        where: { id },
        data: {
          firstName: body.firstName,
          lastName: body.lastName,
          email: body.email,
          contactNo: body.contactNo,
          notes: body.notes,
          photoKey: removeExisting ? null : photoKey,
        },
      });
      if ((photoKey || removeExisting) && existing.photoKey) {
        await this.storage.deleteObject(existing.photoKey);
      }
      return this.toTenantResponse(tenant);
    } catch (error) {
      if (photoKey) await this.storage.deleteObject(photoKey);
      throw error;
    }
  }

  async archiveTenant(id: string): Promise<TenantResponse> {
    const today = dateOnlyToday();
    const existing = await this.tenantPrisma.client.tenant.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Tenant not found');

    const activeLease = await this.tenantPrisma.client.lease.findFirst({
      where: { tenantId: id, ...activeLeaseFilter(today) },
      select: { id: true },
    });
    if (activeLease) throw new ConflictException('Cannot archive a tenant with an active lease');

    const tenant = await this.tenantPrisma.client.tenant.update({
      where: { id },
      data: { isArchived: true },
    });
    return this.toTenantResponse(tenant);
  }

  private toTenantResponse(tenant: Tenant): TenantResponse {
    return {
      id: tenant.id,
      firstName: tenant.firstName,
      lastName: tenant.lastName,
      email: tenant.email,
      contactNo: tenant.contactNo,
      photoUrl: this.storage.publicUrl(tenant.photoKey),
      notes: tenant.notes,
      createdAt: tenant.createdAt,
      updatedAt: tenant.updatedAt,
    };
  }
}
