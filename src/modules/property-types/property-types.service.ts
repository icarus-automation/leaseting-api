import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, PropertyType } from '@prisma/client';

import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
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
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  private readonly propertyCountInclude = {
    _count: { select: { properties: { where: { isArchived: false } } } },
  } as const;

  async createPropertyType(body: CreatePropertyTypeDTO, actor: AuditActor | null = null): Promise<PropertyTypeResponse> {
    try {
      const propertyType = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const created = await tx.propertyType.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            name: body.name.trim(),
          },
          include: this.propertyCountInclude,
        });
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.PROPERTY_TYPE_CREATED,
          actor,
          target: { type: AuditTargetType.PROPERTY_TYPE, id: created.id, label: created.name },
          propertyId: null,
          after: { name: created.name },
        });
        return created;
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

  async updatePropertyType(
    id: string,
    body: UpdatePropertyTypeDTO,
    actor: AuditActor | null = null,
  ): Promise<PropertyTypeResponse> {
    const existing = await this.assertPropertyTypeExists(id);

    try {
      const propertyType = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const updated = await tx.propertyType.update({
          where: { id },
          data: { name: body.name?.trim() },
          include: this.propertyCountInclude,
        });
        if (existing.name !== updated.name) {
          await this.audit.record(tx, {
            organizationId: this.tenantPrisma.organizationId,
            action: AuditAction.PROPERTY_TYPE_EDITED,
            actor,
            target: { type: AuditTargetType.PROPERTY_TYPE, id: updated.id, label: updated.name },
            propertyId: null,
            before: { name: existing.name },
            after: { name: updated.name },
          });
        }
        return updated;
      });
      return this.toPropertyTypeResponse(propertyType);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Property type name already in use');
    }
  }

  async archivePropertyType(id: string, actor: AuditActor | null = null): Promise<PropertyTypeResponse> {
    return this.setArchived(id, true, actor);
  }

  async restorePropertyType(id: string): Promise<PropertyTypeResponse> {
    return this.setArchived(id, false);
  }

  private async setArchived(
    id: string,
    isArchived: boolean,
    actor: AuditActor | null = null,
  ): Promise<PropertyTypeResponse> {
    const existing = await this.assertPropertyTypeExists(id);

    const propertyType = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.propertyType.update({
        where: { id },
        data: { isArchived },
        include: this.propertyCountInclude,
      });
      if (isArchived) {
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.PROPERTY_TYPE_ARCHIVED,
          actor,
          target: { type: AuditTargetType.PROPERTY_TYPE, id: updated.id, label: existing.name },
          propertyId: null,
          before: { status: 'Active' },
          after: { status: 'Archived' },
        });
      }
      return updated;
    });
    return this.toPropertyTypeResponse(propertyType);
  }

  private async assertPropertyTypeExists(id: string): Promise<{ id: string; name: string }> {
    const existing = await this.tenantPrisma.client.propertyType.findFirst({
      where: { id },
      select: { id: true, name: true },
    });
    if (!existing) throw new NotFoundException('Property type not found');
    return existing;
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
