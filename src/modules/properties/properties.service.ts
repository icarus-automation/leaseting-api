import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, PricingBasis, Prisma, Property, PropertyMode } from '@prisma/client';

import { constrainSourceImage } from '../../core/media/constrain-source-image';
import { publicMediaUrl } from '../../core/media/media-registry';
import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { changedFields } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter, overdueBillFilter } from '../leases/lease-filters.util';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { CreatePropertyDTO } from './dto/create-property.dto';
import { FilterPropertiesDTO } from './dto/filter-properties.dto';
import { UpdatePropertyDTO } from './dto/update-property.dto';
import { resolveUnitDisplay, summarizeUnits, UnitSummary } from './unit-status.util';
import { LateFeeAmount, lateFeePolicyWords, propertyLateFeePolicy } from '../late-fees/late-fee-policy';
import { propertyLateFeeColumns, toPropertyLateFeePolicy } from './property-late-fee.util';

export interface PropertyResponse {
  id: string;
  name: string;
  type: { id: string; name: string };
  addressLine: string;
  city: string;
  imageUrl: string | null;
  defaultRatePerSqm: number | null;
  duesPricingBasis: PricingBasis;
  duesAmount: number | null;
  duesRatePerSqm: number | null;
  duesDueDay: number;
  billsElectricityByDefault: boolean;
  billsWaterByDefault: boolean;
  /** This property's late-fee policy for its leases, or null to use Settings › Late fees. */
  lateFeePolicy: { graceDays: number; fee: LateFeeAmount } | null;
  mode: PropertyMode;
  /** Who this property's tenants contact, shown in Residence Care. */
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  officeHours: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PropertyListItem extends PropertyResponse {
  unitSummary: UnitSummary;
}

export interface PropertyFloorItem {
  id: string;
  level: number;
  name: string | null;
  planImageUrl: string | null;
  planThumbUrl: string | null;
}

export interface PropertyDetail extends PropertyResponse {
  floors: PropertyFloorItem[];
}

type PropertyWithType = Property & { propertyType: { id: string; name: string } };

const propertyTypeInclude = { propertyType: { select: { id: true, name: true } } } as const;

@Injectable()
export class PropertiesService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  /** Someone limited to specific properties can't add one: it would sit outside their own limits. */
  async createProperty(
    body: CreatePropertyDTO,
    image: Express.Multer.File | undefined,
    actor: AuditActor | null = null,
  ): Promise<PropertyResponse> {
    await this.propertyScope.assertAllProperties();
    await this.assertActivePropertyType(body.propertyTypeId);
    const imageKey = image ? await this.storage.uploadObject(await constrainSourceImage(image), 'properties') : null;

    try {
      const property = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const created = await tx.property.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            name: body.name,
            propertyTypeId: body.propertyTypeId,
            addressLine: body.addressLine,
            city: body.city,
            mode: body.mode,
            imageKey,
            defaultRatePerSqm: body.defaultRatePerSqm ?? null,
            duesPricingBasis: body.duesPricingBasis,
            duesAmount: body.duesAmount ?? null,
            duesRatePerSqm: body.duesRatePerSqm ?? null,
            duesDueDay: body.duesDueDay,
            billsElectricityByDefault: body.billsElectricityByDefault,
            billsWaterByDefault: body.billsWaterByDefault,
            ...propertyLateFeeColumns(body, body.mode),
            contactName: body.contactName,
            contactPhone: body.contactPhone,
            contactEmail: body.contactEmail,
            officeHours: body.officeHours,
          },
          include: propertyTypeInclude,
        });
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.PROPERTY_CREATED,
          actor,
          target: { type: AuditTargetType.PROPERTY, id: created.id, label: created.name },
          propertyId: created.id,
          after: { name: created.name, address: created.addressLine, city: created.city },
        });
        return created;
      });
      return this.toPropertyResponse(property);
    } catch (error) {
      if (imageKey) await this.storage.deleteObject(imageKey);
      throw mapPrismaWriteError(error, 'Property name already in use');
    }
  }

  async getAllProperties(query: FilterPropertiesDTO): Promise<PaginatedResponse<PropertyListItem>> {
    const today = dateOnlyToday();
    const scope = await this.propertyScope.resolve();
    const where: Prisma.PropertyWhereInput = scope.propertyWhere({ isArchived: query.scope === 'archived' });

    const [properties, total] = await Promise.all([
      this.tenantPrisma.client.property.findMany({
        where,
        orderBy: { name: 'asc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          ...propertyTypeInclude,
          units: {
            where: { isArchived: false },
            select: {
              id: true,
              leases: {
                where: activeLeaseFilter(today),
                take: 1,
                select: { bills: { where: overdueBillFilter(today), take: 1, select: { id: true } } },
              },
              ownerships: {
                where: { endDate: null },
                take: 1,
                select: { bills: { where: overdueBillFilter(today), take: 1, select: { id: true } } },
              },
            },
          },
        },
      }),
      this.tenantPrisma.client.property.count({ where }),
    ]);

    const data = properties.map(({ units, ...property }) => ({
      ...this.toPropertyResponse(property),
      unitSummary: summarizeUnits(
        units.map((unit) => resolveUnitDisplay(property.mode, unit.leases, unit.ownerships[0] ?? null)),
      ),
    }));

    return toPaginated(data, total, query);
  }

  async getProperty(id: string): Promise<PropertyDetail> {
    await this.propertyScope.assertProperty(id);
    const property = await this.tenantPrisma.client.property.findFirst({
      where: { id, isArchived: false },
      include: { ...propertyTypeInclude, floors: { orderBy: { level: 'asc' } } },
    });
    if (!property) throw new NotFoundException('Property not found');

    const { floors, ...rest } = property;
    return {
      ...this.toPropertyResponse(rest),
      floors: floors.map((floor) => ({
        id: floor.id,
        level: floor.level,
        name: floor.name,
        planImageUrl: publicMediaUrl(floor.planImageKey, 'map'),
        planThumbUrl: publicMediaUrl(floor.planImageKey, 'thumb'),
      })),
    };
  }

  async updateProperty(
    id: string,
    body: UpdatePropertyDTO,
    image: Express.Multer.File | undefined,
    actor: AuditActor | null = null,
  ): Promise<PropertyResponse> {
    await this.propertyScope.assertProperty(id);
    const existing = await this.tenantPrisma.client.property.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Property not found');

    if (body.propertyTypeId && body.propertyTypeId !== existing.propertyTypeId) {
      await this.assertActivePropertyType(body.propertyTypeId);
    }

    const imageKey = image
      ? await this.storage.uploadObject(await constrainSourceImage(image), 'properties')
      : undefined;
    const removeExisting = !image && body.removeImage === true;

    try {
      const property = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const updated = await tx.property.update({
          where: { id },
          data: {
            name: body.name,
            propertyTypeId: body.propertyTypeId,
            addressLine: body.addressLine,
            city: body.city,
            imageKey: removeExisting ? null : imageKey,
            defaultRatePerSqm: body.defaultRatePerSqm === undefined ? undefined : body.defaultRatePerSqm,
            duesPricingBasis: body.duesPricingBasis,
            duesAmount: body.duesAmount,
            duesRatePerSqm: body.duesRatePerSqm,
            duesDueDay: body.duesDueDay,
            // Defaults for leases created from now on; existing leases keep their own settings.
            billsElectricityByDefault: body.billsElectricityByDefault,
            billsWaterByDefault: body.billsWaterByDefault,
            ...propertyLateFeeColumns(body, existing.mode),
            contactName: body.contactName,
            contactPhone: body.contactPhone,
            contactEmail: body.contactEmail,
            officeHours: body.officeHours,
          },
          include: propertyTypeInclude,
        });
        const nextImage = removeExisting ? null : (imageKey ?? existing.imageKey);
        const diff = changedFields({
          name: [existing.name, updated.name],
          address: [existing.addressLine, updated.addressLine],
          city: [existing.city, updated.city],
          contactName: [existing.contactName, updated.contactName],
          contactPhone: [existing.contactPhone, updated.contactPhone],
          contactEmail: [existing.contactEmail, updated.contactEmail],
          officeHours: [existing.officeHours, updated.officeHours],
          lateFees: [lateFeePolicyWords(propertyLateFeePolicy(existing)), lateFeePolicyWords(propertyLateFeePolicy(updated))],
          ...(existing.imageKey === nextImage
            ? {}
            : {
                image: [
                  existing.imageKey ? 'Set' : 'None',
                  nextImage ? (existing.imageKey ? 'Replaced' : 'Set') : 'None',
                ] as const,
              }),
        });
        if (diff) {
          await this.audit.record(tx, {
            organizationId: this.tenantPrisma.organizationId,
            action: AuditAction.PROPERTY_EDITED,
            actor,
            target: { type: AuditTargetType.PROPERTY, id: updated.id, label: updated.name },
            propertyId: updated.id,
            before: diff.before,
            after: diff.after,
          });
        }
        return updated;
      });
      if ((imageKey || removeExisting) && existing.imageKey) {
        await this.storage.deleteObject(existing.imageKey);
      }
      return this.toPropertyResponse(property);
    } catch (error) {
      if (imageKey) await this.storage.deleteObject(imageKey);
      throw mapPrismaWriteError(error, 'Property name already in use');
    }
  }

  async archiveProperty(id: string, actor: AuditActor | null = null): Promise<PropertyResponse> {
    await this.propertyScope.assertProperty(id);
    const today = dateOnlyToday();
    const existing = await this.tenantPrisma.client.property.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Property not found');

    if (existing.mode === PropertyMode.CONDO) {
      const openOwnership = await this.tenantPrisma.client.unitOwnership.findFirst({
        where: { unit: { propertyId: id }, endDate: null },
        select: { id: true },
      });
      if (openOwnership) throw new ConflictException('Cannot archive a property that has an owner');
    } else {
      const activeLease = await this.tenantPrisma.client.lease.findFirst({
        where: { unit: { propertyId: id }, ...activeLeaseFilter(today) },
        select: { id: true },
      });
      if (activeLease) throw new ConflictException('Cannot archive a property that has active leases');
    }

    const property = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.property.update({
        where: { id },
        data: { isArchived: true },
        include: propertyTypeInclude,
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.PROPERTY_ARCHIVED,
        actor,
        target: { type: AuditTargetType.PROPERTY, id: updated.id, label: updated.name },
        propertyId: updated.id,
        before: { status: 'Active' },
        after: { status: 'Archived' },
      });
      return updated;
    });
    return this.toPropertyResponse(property);
  }

  /** Brings an archived property back with its floors and units, which archiving left as they were. */
  async restoreProperty(id: string, actor: AuditActor | null = null): Promise<PropertyResponse> {
    await this.propertyScope.assertProperty(id);
    const existing = await this.tenantPrisma.client.property.findFirst({ where: { id, isArchived: true } });
    if (!existing) throw new NotFoundException('Archived property not found');

    try {
      const property = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const updated = await tx.property.update({
          where: { id },
          data: { isArchived: false },
          include: propertyTypeInclude,
        });
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.PROPERTY_RESTORED,
          actor,
          target: { type: AuditTargetType.PROPERTY, id: updated.id, label: updated.name },
          propertyId: updated.id,
          before: { status: 'Archived' },
          after: { status: 'Active' },
        });
        return updated;
      });
      return this.toPropertyResponse(property);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Property name already in use');
    }
  }

  private async assertActivePropertyType(propertyTypeId: string): Promise<void> {
    const propertyType = await this.tenantPrisma.client.propertyType.findFirst({
      where: { id: propertyTypeId, isArchived: false },
      select: { id: true },
    });
    if (!propertyType) throw new NotFoundException('Property type not found');
  }

  private toPropertyResponse(property: PropertyWithType): PropertyResponse {
    return {
      id: property.id,
      name: property.name,
      type: { id: property.propertyType.id, name: property.propertyType.name },
      addressLine: property.addressLine,
      city: property.city,
      imageUrl: publicMediaUrl(property.imageKey, 'thumb'),
      defaultRatePerSqm: property.defaultRatePerSqm == null ? null : property.defaultRatePerSqm.toNumber(),
      duesPricingBasis: property.duesPricingBasis,
      duesAmount: property.duesAmount == null ? null : property.duesAmount.toNumber(),
      duesRatePerSqm: property.duesRatePerSqm == null ? null : property.duesRatePerSqm.toNumber(),
      duesDueDay: property.duesDueDay,
      billsElectricityByDefault: property.billsElectricityByDefault,
      billsWaterByDefault: property.billsWaterByDefault,
      lateFeePolicy: toPropertyLateFeePolicy(property),
      mode: property.mode,
      contactName: property.contactName,
      contactPhone: property.contactPhone,
      contactEmail: property.contactEmail,
      officeHours: property.officeHours,
      createdAt: property.createdAt,
      updatedAt: property.updatedAt,
    };
  }
}
