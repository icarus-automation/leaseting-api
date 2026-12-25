import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, BillStatus, BillType, PricingBasis, Prisma, Resident } from '@prisma/client';

import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { dateOnlyToday } from '../../common/utils/date.util';
import {
  NullableTextMatch,
  SearchTiers,
  containsText,
  findExactFirst,
  personNameTerm,
  searchTerms,
  searchTiers,
} from '../../common/utils/text-search.util';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { changedFields } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { findCloseResidents } from '../../core/database/close-names';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { ResidentArrears, fetchResidentArrears, residentIdsOwingAtLeast } from '../reports/resident-arrears.query';
import { NOT_CANCELLED } from '../bills/bill-cancellation';
import { totalBalance, withPaidAmount } from '../bills/bill-balance';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../bills/confirmed-payment.const';
import { CreateResidentDTO } from './dto/create-resident.dto';
import { FilterResidentsDTO, ResidentScope } from './dto/filter-residents.dto';
import { UpdateResidentDTO } from './dto/update-resident.dto';
import { ResidentDocumentResponse, toResidentDocumentResponse } from './resident-documents.service';
import { toLeaseRentWire } from '../properties/rent-pricing';

export interface ResidentResponse {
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

export interface ResidentListItem extends ResidentResponse {
  outstandingBalance: Prisma.Decimal;
  unpaidBillCount: number;
  maxDaysOverdue: number;
}

export interface ResidentLeaseBillItem {
  id: string;
  type: BillType;
  amount: Prisma.Decimal;
  dueDate: Date;
  status: BillStatus;
  paidAt: Date | null;
  /** Confirmed payments so far. Above zero on an unpaid bill means it is partly paid. */
  paidAmount: Prisma.Decimal;
}

export interface ResidentLeaseItem {
  id: string;
  startDate: Date;
  endDate: Date;
  monthlyRent: Prisma.Decimal;
  rentPricingBasis: PricingBasis;
  rentFloorAreaSqm: number | null;
  rentRatePerSqm: number | null;
  dueDay: number;
  terminatedAt: Date | null;
  unit: {
    id: string;
    unitNo: string;
    property: { id: string; name: string };
  };
  bills: ResidentLeaseBillItem[];
}

export interface ResidentOwnershipItem {
  id: string;
  startDate: Date;
  endDate: Date | null;
  price: Prisma.Decimal | null;
  unit: {
    id: string;
    unitNo: string;
    property: { id: string; name: string };
  };
  bills: ResidentLeaseBillItem[];
}

export interface ResidentDetail extends ResidentResponse {
  leases: ResidentLeaseItem[];
  ownerships: ResidentOwnershipItem[];
  documents: ResidentDocumentResponse[];
  outstandingBalance: Prisma.Decimal;
  unpaidBillCount: number;
  nextDueDate: Date | null;
  /** When the tenant deleted their Residence Care account. Null while they have a login, or never had one. */
  appAccountDeletedAt: Date | null;
}

/** A word of the search box: in the tenant's name or email. */
function residentSearchTerm(
  term: string,
  nullableText: NullableTextMatch = containsText,
): Prisma.ResidentWhereInput {
  return { OR: [personNameTerm(term), { email: nullableText(term) }] };
}

function archivedWhere(scope: ResidentScope | undefined): Prisma.ResidentWhereInput {
  if (scope === 'all') return {};
  return { isArchived: scope === 'archived' };
}

@Injectable()
export class ResidentsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  /** A new resident has no lease yet, so anyone who manages residents can add one (see PropertyScope.residentWhere). */
  async createResident(
    body: CreateResidentDTO,
    photo: Express.Multer.File | undefined,
    actor: AuditActor | null = null,
  ): Promise<ResidentResponse> {
    const photoKey = photo ? await this.storage.uploadObject(photo, 'residents') : null;

    try {
      const resident = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const created = await tx.resident.create({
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
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.RESIDENT_CREATED,
          actor,
          target: { type: AuditTargetType.RESIDENT, id: created.id, label: residentName(created) },
          after: {
            name: residentName(created),
            email: created.email,
            phone: created.contactNo,
            notes: created.notes,
          },
        });
        return created;
      });
      return this.toResidentResponse(resident);
    } catch (error) {
      if (photoKey) await this.storage.deleteObject(photoKey);
      throw error;
    }
  }

  async getAllResidents(query: FilterResidentsDTO): Promise<PaginatedResponse<ResidentListItem>> {
    const today = dateOnlyToday();
    const scope = await this.propertyScope.resolve();
    if (query.propertyId) scope.assertIncludes(query.propertyId);
    const wantsArrears =
      query.hasBalance === true ||
      query.balanceMin !== undefined ||
      query.billType !== undefined ||
      query.overdueOnly === true;

    const narrowing = wantsArrears
      ? await fetchResidentArrears(this.tenantPrisma.client, {
          asOf: today,
          billType: query.billType,
          overdueOnly: query.overdueOnly,
          propertyId: query.propertyId,
          propertyScope: scope,
        })
      : null;

    const whereFor = (search: Prisma.ResidentWhereInput | null): Prisma.ResidentWhereInput => {
      // Search and property each need an OR, so they sit under AND: spread side
      // by side, the property's OR would silently replace the search's.
      const clauses: Prisma.ResidentWhereInput[] = [
        search,
        query.propertyId
          ? {
              OR: [
                { leases: { some: { unit: { propertyId: query.propertyId }, ...activeLeaseFilter(today) } } },
                { ownerships: { some: { unit: { propertyId: query.propertyId }, endDate: null } } },
              ],
            }
          : null,
      ].filter((clause) => clause !== null);

      return scope.residentWhere({
        ...archivedWhere(query.scope),
        ...(clauses.length > 0 && { AND: clauses }),
        ...(narrowing && { id: { in: residentIdsOwingAtLeast(narrowing, query.balanceMin ?? 0) } }),
      });
    };

    const search = await this.searchResidents(query.q);
    const { rows: residents, total } = await findExactFirst(
      query,
      { exactWhere: whereFor(search.exact), closeWhere: search.close && whereFor(search.close) },
      {
        find: (where, window) =>
          this.tenantPrisma.client.resident.findMany({
            where,
            orderBy: [{ createdAt: 'desc' }, { lastName: 'asc' }],
            ...window,
          }),
        count: (where) => this.tenantPrisma.client.resident.count({ where }),
      },
    );

    const arrears =
      narrowing ??
      (residents.length > 0
        ? await fetchResidentArrears(this.tenantPrisma.client, {
            asOf: today,
            residentIds: residents.map((resident) => resident.id),
            propertyScope: scope,
          })
        : new Map<string, ResidentArrears>());

    return toPaginated(
      residents.map((resident) => {
        const owed = arrears.get(resident.id);
        return {
          ...this.toResidentResponse(resident),
          outstandingBalance: owed?.balance ?? new Prisma.Decimal(0),
          unpaidBillCount: owed?.billCount ?? 0,
          maxDaysOverdue: owed?.maxDaysOverdue ?? 0,
        };
      }),
      total,
      query,
    );
  }

  /** Leases, bills and balances cover the caller's properties only. */
  async getResident(id: string): Promise<ResidentDetail> {
    const scope = await this.propertyScope.resolve();
    const resident = await this.tenantPrisma.client.resident.findFirst({
      where: { id, isArchived: false },
      include: {
        leases: {
          where: scope.leaseWhere(),
          orderBy: { startDate: 'desc' },
          select: {
            id: true,
            startDate: true,
            endDate: true,
            monthlyRent: true,
            rentPricingBasis: true,
            rentFloorAreaSqm: true,
            rentRatePerSqm: true,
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
                payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
              },
            },
          },
        },
        documents: { orderBy: { createdAt: 'desc' } },
        ownerships: {
          where: scope.ownershipWhere(),
          orderBy: { startDate: 'desc' },
          select: {
            id: true,
            startDate: true,
            endDate: true,
            price: true,
            unit: {
              select: {
                id: true,
                unitNo: true,
                property: { select: { id: true, name: true } },
              },
            },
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
                payments: CONFIRMED_PAYMENT_AMOUNT_SELECT,
              },
            },
          },
        },
      },
    });
    if (!resident) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertResident(id);

    // Every bill the resident owes, whatever its source, not only their leases' bills.
    const unpaidBills = await this.tenantPrisma.client.bill.findMany({
      where: scope.billWhere({ residentId: id, status: BillStatus.UNPAID }),
      select: { amount: true, dueDate: true, payments: CONFIRMED_PAYMENT_AMOUNT_SELECT },
    });

    const { leases, documents, ownerships, ...rest } = resident;

    return {
      ...this.toResidentResponse(rest),
      leases: leases.map((lease) => ({
        ...lease,
        ...toLeaseRentWire(lease),
        bills: lease.bills.map(withPaidAmount),
      })),
      ownerships: (ownerships ?? []).map((ownership) => ({
        ...ownership,
        bills: ownership.bills.map(withPaidAmount),
      })),
      documents: documents.map((document) => toResidentDocumentResponse(document)),
      outstandingBalance: totalBalance(unpaidBills),
      unpaidBillCount: unpaidBills.length,
      nextDueDate: unpaidBills.reduce<Date | null>(
        (earliest, bill) => (earliest === null || bill.dueDate < earliest ? bill.dueDate : earliest),
        null,
      ),
      appAccountDeletedAt: rest.appAccountDeletedAt,
    };
  }

  async updateResident(
    id: string,
    body: UpdateResidentDTO,
    photo: Express.Multer.File | undefined,
    actor: AuditActor | null = null,
  ): Promise<ResidentResponse> {
    const existing = await this.tenantPrisma.client.resident.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertResident(id);

    const photoKey = photo ? await this.storage.uploadObject(photo, 'residents') : undefined;
    const removeExisting = !photo && body.removePhoto === true;

    try {
      const resident = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const updated = await tx.resident.update({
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
        const nextPhoto = removeExisting ? null : (photoKey ?? existing.photoKey);
        const diff = changedFields({
          name: [residentName(existing), residentName(updated)],
          email: [existing.email, updated.email],
          phone: [existing.contactNo, updated.contactNo],
          notes: [existing.notes, updated.notes],
          ...(existing.photoKey === nextPhoto
            ? {}
            : {
                photo: [
                  existing.photoKey ? 'Set' : 'None',
                  nextPhoto ? (existing.photoKey ? 'Replaced' : 'Set') : 'None',
                ] as const,
              }),
        });
        if (diff) {
          await this.audit.record(tx, {
            organizationId: this.tenantPrisma.organizationId,
            action: AuditAction.RESIDENT_EDITED,
            actor,
            target: { type: AuditTargetType.RESIDENT, id: updated.id, label: residentName(updated) },
            propertyId: await this.activeLeasePropertyId(tx, id),
            before: diff.before,
            after: diff.after,
          });
        }
        return updated;
      });
      if ((photoKey || removeExisting) && existing.photoKey) {
        await this.storage.deleteObject(existing.photoKey);
      }
      return this.toResidentResponse(resident);
    } catch (error) {
      if (photoKey) await this.storage.deleteObject(photoKey);
      throw error;
    }
  }

  async archiveResident(id: string, actor: AuditActor | null = null): Promise<ResidentResponse> {
    const today = dateOnlyToday();
    const existing = await this.tenantPrisma.client.resident.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertResident(id);

    const activeLease = await this.tenantPrisma.client.lease.findFirst({
      where: { residentId: id, ...activeLeaseFilter(today) },
      select: { id: true },
    });
    if (activeLease) throw new ConflictException('Cannot archive a tenant with an active lease');

    const currentOwnership = await this.tenantPrisma.client.unitOwnership.findFirst({
      where: { residentId: id, endDate: null },
      select: { id: true },
    });
    if (currentOwnership) throw new ConflictException('Cannot archive a resident who currently owns a unit');

    const resident = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.resident.update({
        where: { id },
        data: { isArchived: true },
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.RESIDENT_ARCHIVED,
        actor,
        target: { type: AuditTargetType.RESIDENT, id: updated.id, label: residentName(updated) },
        before: { status: 'Active' },
        after: { status: 'Archived' },
      });
      return updated;
    });
    return this.toResidentResponse(resident);
  }

  /** Brings an archived resident back to the tenant list. Their leases and history never left. */
  async restoreResident(id: string, actor: AuditActor | null = null): Promise<ResidentResponse> {
    const existing = await this.tenantPrisma.client.resident.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Tenant not found');
    await this.propertyScope.assertResident(id);
    if (!existing.isArchived) throw new ConflictException('This tenant is not archived');

    const resident = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.resident.update({
        where: { id },
        data: { isArchived: false },
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.RESIDENT_RESTORED,
        actor,
        target: { type: AuditTargetType.RESIDENT, id: updated.id, label: residentName(updated) },
        before: { status: 'Archived' },
        after: { status: 'Active' },
      });
      return updated;
    });
    return this.toResidentResponse(resident);
  }

  /** Tenants whose name or email has every word, then those a likely typo away. */
  private async searchResidents(q: string | undefined): Promise<SearchTiers<Prisma.ResidentWhereInput>> {
    const terms = searchTerms(q);
    const closeIds = await findCloseResidents(this.tenantPrisma, terms, { withEmail: true });
    return searchTiers(
      terms,
      residentSearchTerm,
      new Map([...closeIds].map(([term, ids]) => [term, { id: { in: ids } }])),
    );
  }

  private async activeLeasePropertyId(tx: Prisma.TransactionClient, residentId: string): Promise<string | null> {
    const lease = await tx.lease.findFirst({
      where: { residentId, ...activeLeaseFilter(dateOnlyToday()) },
      select: { unit: { select: { propertyId: true } } },
    });
    return lease?.unit.propertyId ?? null;
  }

  private toResidentResponse(resident: Resident): ResidentResponse {
    return {
      id: resident.id,
      firstName: resident.firstName,
      lastName: resident.lastName,
      email: resident.email,
      contactNo: resident.contactNo,
      photoUrl: this.storage.publicUrl(resident.photoKey),
      notes: resident.notes,
      createdAt: resident.createdAt,
      updatedAt: resident.updatedAt,
    };
  }
}

function residentName(resident: { firstName: string; lastName: string }): string {
  return `${resident.firstName} ${resident.lastName}`.trim();
}
