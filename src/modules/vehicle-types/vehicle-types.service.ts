import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { sortLookupRows } from '../../common/utils/lookup-order.util';
import { OPEN_STAY } from '../parking-operations/open-stay.const';
import { CreateVehicleTypeDTO } from './dto/create-vehicle-type.dto';
import { UpdateVehicleTypeDTO } from './dto/update-vehicle-type.dto';

export interface VehicleTypeResponse {
  id: string;
  name: string;
  isArchived: boolean;
  ratePlanCount: number;
  /** Never used by a stay, a pass, or a stored price, so it can be deleted for good. */
  deletable: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/** With stays, every record that keeps a vehicle type: deleting one any of these name is refused. */
const usageInclude = {
  _count: {
    select: {
      ratePlanAmounts: true,
      ratePlanDurationTierAmounts: true,
      ratePlanOvertimeAmounts: true,
      parkingPasses: true,
      parkingPassPrices: true,
    },
  },
} as const;

type VehicleTypeWithUsage = Prisma.VehicleTypeGetPayload<{ include: typeof usageInclude }>;

const isUsed = (vehicleType: VehicleTypeWithUsage, hasStays: boolean): boolean =>
  hasStays || Object.values(vehicleType._count).some((count) => count > 0);

const usedMessage = (name: string) =>
  `${name} has been used by parking stays, passes, or prices, so it can only be archived.`;

@Injectable()
export class VehicleTypesService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async createVehicleType(body: CreateVehicleTypeDTO): Promise<VehicleTypeResponse> {
    try {
      const vehicleType = await this.tenantPrisma.client.vehicleType.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          name: body.name.trim(),
        },
        include: usageInclude,
      });
      return this.toVehicleTypeResponse(vehicleType, false);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Vehicle type name already in use');
    }
  }

  async getAllVehicleTypes(): Promise<VehicleTypeResponse[]> {
    const [vehicleTypes, withStays] = await Promise.all([
      this.tenantPrisma.client.vehicleType.findMany({ include: usageInclude }),
      this.findIdsWithStays(),
    ]);
    return sortLookupRows(vehicleTypes).map((vehicleType) =>
      this.toVehicleTypeResponse(vehicleType, withStays.has(vehicleType.id)),
    );
  }

  async updateVehicleType(id: string, body: UpdateVehicleTypeDTO): Promise<VehicleTypeResponse> {
    await this.requireVehicleType(id);

    try {
      const vehicleType = await this.tenantPrisma.client.vehicleType.update({
        where: { id },
        data: { name: body.name?.trim() },
        include: usageInclude,
      });
      return this.toVehicleTypeResponse(vehicleType, await this.hasStays(id));
    } catch (error) {
      throw mapPrismaWriteError(error, 'Vehicle type name already in use');
    }
  }

  /**
   * Refused while a vehicle of this type is still parked: an archived type is priced by no
   * fee calculation, so its stay could not be closed at the gate.
   */
  async archiveVehicleType(id: string): Promise<VehicleTypeResponse> {
    const vehicleType = await this.requireVehicleType(id);
    const parked = await this.tenantPrisma.client.parkingSession.count({
      where: { vehicleTypeId: id, ...OPEN_STAY },
    });
    if (parked > 0) {
      const vehicles = parked === 1 ? '1 vehicle is' : `${parked} vehicles are`;
      throw new ConflictException(
        `${vehicles} still parked as ${vehicleType.name}. Archive it after they exit.`,
      );
    }
    return this.setArchived(id, true);
  }

  async restoreVehicleType(id: string): Promise<VehicleTypeResponse> {
    await this.requireVehicleType(id);
    return this.setArchived(id, false);
  }

  /** Deletes a type for good, only when nothing has ever used it. Anything else is archived instead. */
  async deleteVehicleType(id: string): Promise<{ id: string }> {
    const vehicleType = await this.requireVehicleType(id);
    if (isUsed(vehicleType, await this.hasStays(id))) throw new ConflictException(usedMessage(vehicleType.name));

    try {
      await this.tenantPrisma.client.vehicleType.delete({ where: { id } });
    } catch (error) {
      // A stay, pass, or price saved since the check above: every reference restricts the delete.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
        throw new ConflictException(usedMessage(vehicleType.name));
      }
      throw error;
    }
    return { id };
  }

  private async setArchived(id: string, isArchived: boolean): Promise<VehicleTypeResponse> {
    const vehicleType = await this.tenantPrisma.client.vehicleType.update({
      where: { id },
      data: { isArchived },
      include: usageInclude,
    });
    return this.toVehicleTypeResponse(vehicleType, await this.hasStays(id));
  }

  private async hasStays(id: string): Promise<boolean> {
    return (await this.findIdsWithStays(id)).has(id);
  }

  /** The types a stay names. Each type stops at its first stay: counting them would read every stay ever made. */
  private async findIdsWithStays(id?: string): Promise<Set<string>> {
    const used = await this.tenantPrisma.client.vehicleType.findMany({
      where: { ...(id && { id }), parkingSessions: { some: {} } },
      select: { id: true },
    });
    return new Set(used.map((vehicleType) => vehicleType.id));
  }

  private async requireVehicleType(id: string): Promise<VehicleTypeWithUsage> {
    const existing = await this.tenantPrisma.client.vehicleType.findFirst({
      where: { id },
      include: usageInclude,
    });
    if (!existing) throw new NotFoundException('Vehicle type not found');
    return existing;
  }

  private toVehicleTypeResponse(vehicleType: VehicleTypeWithUsage, hasStays: boolean): VehicleTypeResponse {
    return {
      id: vehicleType.id,
      name: vehicleType.name,
      isArchived: vehicleType.isArchived,
      ratePlanCount: vehicleType._count.ratePlanAmounts,
      deletable: !isUsed(vehicleType, hasStays),
      createdAt: vehicleType.createdAt,
      updatedAt: vehicleType.updatedAt,
    };
  }
}
