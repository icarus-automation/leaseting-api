import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Floor, PricingBasis, Prisma } from '@prisma/client';

import { constrainSourceImage } from '../../core/media/constrain-source-image';
import { PUBLIC_IMAGE_VARIANTS, publicMediaUrl, resolveMediaTarget } from '../../core/media/media-registry';
import { MediaVariantService } from '../../core/media/media-variant.service';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter, overdueBillFilter } from '../leases/lease-filters.util';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { CreateFloorDTO } from './dto/create-floor.dto';
import { UpdateFloorDTO } from './dto/update-floor.dto';
import { viewUnitRent } from './rent-pricing';
import { resolveUnitDisplay, summarizeUnits, UnitSummary, UnitWireStatus } from './unit-status.util';

export interface FloorResponse {
  id: string;
  level: number;
  name: string | null;
  planImageUrl: string | null;
  planThumbUrl: string | null;
  propertyId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface FloorUnitItem {
  id: string;
  unitNo: string;
  monthlyRent: Prisma.Decimal | null;
  mapCoordinates: Prisma.JsonValue;
  notes: string | null;
  status: UnitWireStatus;
  hasOverdueBills: boolean;
  activeLease: { id: string; residentName: string } | null;
  currentOwner: { id: string; residentName: string } | null;
  pricingBasis: PricingBasis;
  floorAreaSqm: number | null;
  ratePerSqmOverride: number | null;
  effectiveRatePerSqm: number | null;
  computedMonthlyRent: number | null;
}

export interface FloorDetail extends FloorResponse {
  units: FloorUnitItem[];
  summary: UnitSummary;
}

@Injectable()
export class FloorsService {
  private readonly logger = new Logger(FloorsService.name);

  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly storage: R2StorageService,
    private readonly propertyScope: PropertyScopeService,
    private readonly variants: MediaVariantService,
  ) {}

  async createFloor(
    propertyId: string,
    body: CreateFloorDTO,
    planImage: Express.Multer.File | undefined,
  ): Promise<FloorResponse> {
    await this.propertyScope.assertProperty(propertyId);
    const property = await this.tenantPrisma.client.property.findFirst({
      where: { id: propertyId, isArchived: false },
      select: { id: true },
    });
    if (!property) throw new NotFoundException('Property not found');

    const planImageKey = planImage
      ? await this.storage.uploadObject(await constrainSourceImage(planImage), 'floor-plans')
      : null;

    try {
      const floor = await this.tenantPrisma.client.floor.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          propertyId,
          level: body.level,
          name: body.name,
          planImageKey,
        },
      });
      if (planImageKey) this.prebuildPlanVariants(floor.id, planImageKey);
      return this.toFloorResponse(floor);
    } catch (error) {
      if (planImageKey) await this.storage.deleteObject(planImageKey);
      throw mapPrismaWriteError(error, 'Floor level already exists for this property');
    }
  }

  async getFloor(id: string): Promise<FloorDetail> {
    const today = dateOnlyToday();
    const floor = await this.tenantPrisma.client.floor.findFirst({
      where: { id },
      include: {
        property: { select: { mode: true, defaultRatePerSqm: true } },
        units: {
          where: { isArchived: false },
          orderBy: { unitNo: 'asc' },
          include: {
            leases: {
              where: activeLeaseFilter(today),
              take: 1,
              select: {
                id: true,
                resident: { select: { firstName: true, lastName: true } },
                bills: { where: overdueBillFilter(today), take: 1, select: { id: true } },
              },
            },
            ownerships: {
              where: { endDate: null },
              take: 1,
              select: {
                id: true,
                resident: { select: { firstName: true, lastName: true } },
                bills: { where: overdueBillFilter(today), take: 1, select: { id: true } },
              },
            },
          },
        },
      },
    });
    if (!floor) throw new NotFoundException('Floor not found');
    await this.propertyScope.assertProperty(floor.propertyId);

    const defaultRatePerSqm = floor.property?.defaultRatePerSqm ?? null;
    const units = floor.units.map((unit): FloorUnitItem => {
      const ownership = unit.ownerships[0] ?? null;
      const state = resolveUnitDisplay(floor.property.mode, unit.leases, ownership);
      const activeLease = unit.leases[0];
      return {
        id: unit.id,
        unitNo: unit.unitNo,
        monthlyRent: unit.monthlyRent,
        mapCoordinates: unit.mapCoordinates,
        notes: unit.notes,
        ...viewUnitRent({
          pricingBasis: unit.pricingBasis ?? PricingBasis.FIXED,
          floorAreaSqm: unit.floorAreaSqm ?? null,
          ratePerSqmOverride: unit.ratePerSqmOverride ?? null,
          defaultRatePerSqm,
        }),
        ...state,
        activeLease:
          state.status === 'OCCUPIED' && activeLease
            ? {
                id: activeLease.id,
                residentName: `${activeLease.resident.firstName} ${activeLease.resident.lastName}`,
              }
            : null,
        currentOwner:
          state.status === 'SOLD' && ownership
            ? {
                id: ownership.id,
                residentName: `${ownership.resident.firstName} ${ownership.resident.lastName}`,
              }
            : null,
      };
    });

    return {
      ...this.toFloorResponse(floor),
      units,
      summary: summarizeUnits(units),
    };
  }

  async updateFloor(id: string, body: UpdateFloorDTO, planImage: Express.Multer.File | undefined): Promise<FloorResponse> {
    const existing = await this.tenantPrisma.client.floor.findFirst({ where: { id } });
    if (!existing) throw new NotFoundException('Floor not found');
    await this.propertyScope.assertProperty(existing.propertyId);

    const planImageKey = planImage
      ? await this.storage.uploadObject(await constrainSourceImage(planImage), 'floor-plans')
      : undefined;
    const removeExisting = !planImage && body.removePlanImage === true;

    try {
      const floor = await this.tenantPrisma.client.floor.update({
        where: { id },
        data: {
          level: body.level,
          name: body.name,
          planImageKey: removeExisting ? null : planImageKey,
        },
      });
      if ((planImageKey || removeExisting) && existing.planImageKey) {
        await this.storage.deleteObject(existing.planImageKey);
      }
      if (planImageKey) this.prebuildPlanVariants(floor.id, planImageKey);
      return this.toFloorResponse(floor);
    } catch (error) {
      if (planImageKey) await this.storage.deleteObject(planImageKey);
      throw mapPrismaWriteError(error, 'Floor level already exists for this property');
    }
  }

  async deleteFloor(id: string): Promise<FloorResponse> {
    const existing = await this.tenantPrisma.client.floor.findFirst({
      where: { id },
      include: { _count: { select: { units: true } } },
    });
    if (!existing) throw new NotFoundException('Floor not found');
    await this.propertyScope.assertProperty(existing.propertyId);
    if (existing._count.units > 0) {
      throw new ConflictException('Cannot delete a floor that still has units');
    }

    const floor = await this.tenantPrisma.client.floor.delete({ where: { id } });
    if (floor.planImageKey) await this.storage.deleteObject(floor.planImageKey);
    return this.toFloorResponse(floor);
  }

  private toFloorResponse(floor: Floor): FloorResponse {
    return {
      id: floor.id,
      level: floor.level,
      name: floor.name,
      planImageUrl: publicMediaUrl(floor.planImageKey, 'map'),
      planThumbUrl: publicMediaUrl(floor.planImageKey, 'thumb'),
      propertyId: floor.propertyId,
      createdAt: floor.createdAt,
      updatedAt: floor.updatedAt,
    };
  }

  /**
   * Encodes the plan's map and thumb variants in the background so the first view reads a cached
   * variant instead of encoding inside `GET /media`. Never awaited: a failure only logs, and the
   * media route still builds the variant on demand.
   */
  private prebuildPlanVariants(floorId: string, planImageKey: string): void {
    for (const variant of PUBLIC_IMAGE_VARIANTS) {
      const target = resolveMediaTarget(planImageKey, variant);
      if (target.kind !== 'variant') continue;
      this.variants.ensureVariant(planImageKey, target.spec).catch((error: unknown) => {
        this.logger.warn(
          `Could not prebuild the ${variant} plan variant for floor ${floorId} (${planImageKey}): ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }
  }
}
