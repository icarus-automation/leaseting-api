import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, Property } from '@prisma/client';

import { PaginationQueryDTO } from '../../common/dto/pagination-query.dto';
import { PaginatedResponse, toPaginated } from '../../common/responses/paginated-api.response';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter, overdueBillFilter } from '../../common/utils/lease-filters.util';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { CreatePropertyDTO } from './dto/create-property.dto';
import { UpdatePropertyDTO } from './dto/update-property.dto';
import { deriveUnitState, summarizeUnits, UnitSummary } from './unit-status.util';

export interface PropertyResponse {
  id: string;
  name: string;
  type: { id: string; name: string };
  addressLine: string;
  city: string;
  imageUrl: string | null;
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
  ) {}

  async createProperty(body: CreatePropertyDTO, image: Express.Multer.File | undefined): Promise<PropertyResponse> {
    await this.assertActivePropertyType(body.propertyTypeId);
    const imageKey = image ? await this.storage.uploadObject(image, 'properties') : null;

    try {
      const property = await this.tenantPrisma.client.property.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          name: body.name,
          propertyTypeId: body.propertyTypeId,
          addressLine: body.addressLine,
          city: body.city,
          imageKey,
        },
        include: propertyTypeInclude,
      });
      return this.toPropertyResponse(property);
    } catch (error) {
      if (imageKey) await this.storage.deleteObject(imageKey);
      throw mapPrismaWriteError(error, 'Property name already in use');
    }
  }

  async getAllProperties(query: PaginationQueryDTO): Promise<PaginatedResponse<PropertyListItem>> {
    const today = dateOnlyToday();
    const where: Prisma.PropertyWhereInput = { isArchived: false };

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
            },
          },
        },
      }),
      this.tenantPrisma.client.property.count({ where }),
    ]);

    const data = properties.map(({ units, ...property }) => ({
      ...this.toPropertyResponse(property),
      unitSummary: summarizeUnits(units.map((unit) => deriveUnitState(unit.leases))),
    }));

    return toPaginated(data, total, query);
  }

  async getProperty(id: string): Promise<PropertyDetail> {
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
        planImageUrl: this.storage.publicUrl(floor.planImageKey),
      })),
    };
  }

  async updateProperty(
    id: string,
    body: UpdatePropertyDTO,
    image: Express.Multer.File | undefined,
  ): Promise<PropertyResponse> {
    const existing = await this.tenantPrisma.client.property.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Property not found');

    // Re-assigning to an archived type is rejected; leaving the field untouched
    // keeps whatever type the property already has (archived or not).
    if (body.propertyTypeId && body.propertyTypeId !== existing.propertyTypeId) {
      await this.assertActivePropertyType(body.propertyTypeId);
    }

    const imageKey = image ? await this.storage.uploadObject(image, 'properties') : undefined;
    const removeExisting = !image && body.removeImage === true;

    try {
      const property = await this.tenantPrisma.client.property.update({
        where: { id },
        data: {
          name: body.name,
          propertyTypeId: body.propertyTypeId,
          addressLine: body.addressLine,
          city: body.city,
          imageKey: removeExisting ? null : imageKey,
        },
        include: propertyTypeInclude,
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

  async archiveProperty(id: string): Promise<PropertyResponse> {
    const today = dateOnlyToday();
    const existing = await this.tenantPrisma.client.property.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Property not found');

    const activeLease = await this.tenantPrisma.client.lease.findFirst({
      where: { unit: { propertyId: id }, ...activeLeaseFilter(today) },
      select: { id: true },
    });
    if (activeLease) throw new ConflictException('Cannot archive a property that has active leases');

    const property = await this.tenantPrisma.client.property.update({
      where: { id },
      data: { isArchived: true },
      include: propertyTypeInclude,
    });
    return this.toPropertyResponse(property);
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
      imageUrl: this.storage.publicUrl(property.imageKey),
      createdAt: property.createdAt,
      updatedAt: property.updatedAt,
    };
  }
}
