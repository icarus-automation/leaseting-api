import { Injectable, NotFoundException } from '@nestjs/common';
import { PropertyType } from '@prisma/client';

import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { sortLookupRows } from '../../common/utils/lookup-order.util';
import { CreatePropertyTypeDTO } from './dto/create-property-type.dto';
import { UpdatePropertyTypeDTO } from './dto/update-property-type.dto';

export interface PropertyTypeResponse {
  id: string;
  name: string;
  isArchived: boolean;
  propertyCount: number;
  createdAt: Date;
  updatedAt: Date;
}

type PropertyTypeWithCount = PropertyType & { _count: { properties: number } };

@Injectable()
export class PropertyTypesService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  private readonly propertyCountInclude = {
    _count: { select: { properties: { where: { isArchived: false } } } },
  } as const;

  async createPropertyType(body: CreatePropertyTypeDTO): Promise<PropertyTypeResponse> {
    try {
      const propertyType = await this.tenantPrisma.client.propertyType.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          name: body.name.trim(),
        },
        include: this.propertyCountInclude,
      });
      return this.toPropertyTypeResponse(propertyType);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Property type name already in use');
    }
  }

  async getAllPropertyTypes(): Promise<PropertyTypeResponse[]> {
    const propertyTypes = await this.tenantPrisma.client.propertyType.findMany({
      include: this.propertyCountInclude,
    });
    return sortLookupRows(propertyTypes).map((propertyType) => this.toPropertyTypeResponse(propertyType));
  }

  async updatePropertyType(id: string, body: UpdatePropertyTypeDTO): Promise<PropertyTypeResponse> {
    await this.assertPropertyTypeExists(id);

    try {
      const propertyType = await this.tenantPrisma.client.propertyType.update({
        where: { id },
        data: { name: body.name?.trim() },
        include: this.propertyCountInclude,
      });
      return this.toPropertyTypeResponse(propertyType);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Property type name already in use');
    }
  }

  async archivePropertyType(id: string): Promise<PropertyTypeResponse> {
    return this.setArchived(id, true);
  }

  async restorePropertyType(id: string): Promise<PropertyTypeResponse> {
    return this.setArchived(id, false);
  }

  private async setArchived(id: string, isArchived: boolean): Promise<PropertyTypeResponse> {
    await this.assertPropertyTypeExists(id);

    const propertyType = await this.tenantPrisma.client.propertyType.update({
      where: { id },
      data: { isArchived },
      include: this.propertyCountInclude,
    });
    return this.toPropertyTypeResponse(propertyType);
  }

  private async assertPropertyTypeExists(id: string): Promise<void> {
    const existing = await this.tenantPrisma.client.propertyType.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Property type not found');
  }

  private toPropertyTypeResponse(propertyType: PropertyTypeWithCount): PropertyTypeResponse {
    return {
      id: propertyType.id,
      name: propertyType.name,
      isArchived: propertyType.isArchived,
      propertyCount: propertyType._count.properties,
      createdAt: propertyType.createdAt,
      updatedAt: propertyType.updatedAt,
    };
  }
}
