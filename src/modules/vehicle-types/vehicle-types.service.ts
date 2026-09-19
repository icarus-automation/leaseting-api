import { Injectable, NotFoundException } from '@nestjs/common';
import { VehicleType } from '@prisma/client';

import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { sortLookupRows } from '../../common/utils/lookup-order.util';
import { CreateVehicleTypeDTO } from './dto/create-vehicle-type.dto';
import { UpdateVehicleTypeDTO } from './dto/update-vehicle-type.dto';

export interface VehicleTypeResponse {
  id: string;
  name: string;
  isArchived: boolean;
  ratePlanCount: number;
  createdAt: Date;
  updatedAt: Date;
}

type VehicleTypeWithCount = VehicleType & { _count: { ratePlanAmounts: number } };

@Injectable()
export class VehicleTypesService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  private readonly ratePlanCountInclude = {
    _count: { select: { ratePlanAmounts: true } },
  } as const;

  async createVehicleType(body: CreateVehicleTypeDTO): Promise<VehicleTypeResponse> {
    try {
      const vehicleType = await this.tenantPrisma.client.vehicleType.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          name: body.name.trim(),
        },
        include: this.ratePlanCountInclude,
      });
      return this.toVehicleTypeResponse(vehicleType);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Vehicle type name already in use');
    }
  }

  async getAllVehicleTypes(): Promise<VehicleTypeResponse[]> {
    const vehicleTypes = await this.tenantPrisma.client.vehicleType.findMany({
      include: this.ratePlanCountInclude,
    });
    return sortLookupRows(vehicleTypes).map((vehicleType) => this.toVehicleTypeResponse(vehicleType));
  }

  async updateVehicleType(id: string, body: UpdateVehicleTypeDTO): Promise<VehicleTypeResponse> {
    await this.assertVehicleTypeExists(id);

    try {
      const vehicleType = await this.tenantPrisma.client.vehicleType.update({
        where: { id },
        data: { name: body.name?.trim() },
        include: this.ratePlanCountInclude,
      });
      return this.toVehicleTypeResponse(vehicleType);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Vehicle type name already in use');
    }
  }

  async archiveVehicleType(id: string): Promise<VehicleTypeResponse> {
    return this.setArchived(id, true);
  }

  async restoreVehicleType(id: string): Promise<VehicleTypeResponse> {
    return this.setArchived(id, false);
  }

  private async setArchived(id: string, isArchived: boolean): Promise<VehicleTypeResponse> {
    await this.assertVehicleTypeExists(id);

    const vehicleType = await this.tenantPrisma.client.vehicleType.update({
      where: { id },
      data: { isArchived },
      include: this.ratePlanCountInclude,
    });
    return this.toVehicleTypeResponse(vehicleType);
  }

  private async assertVehicleTypeExists(id: string): Promise<void> {
    const existing = await this.tenantPrisma.client.vehicleType.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Vehicle type not found');
  }

  private toVehicleTypeResponse(vehicleType: VehicleTypeWithCount): VehicleTypeResponse {
    return {
      id: vehicleType.id,
      name: vehicleType.name,
      isArchived: vehicleType.isArchived,
      ratePlanCount: vehicleType._count.ratePlanAmounts,
      createdAt: vehicleType.createdAt,
      updatedAt: vehicleType.updatedAt,
    };
  }
}
