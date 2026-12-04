import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, BillStatus, BillType, PricingBasis, Prisma, PropertyMode, Unit } from '@prisma/client';

import { changedFields, money } from '../audit-events/audit-display';
import { AuditActor, AuditEventsService } from '../audit-events/audit-events.service';
import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../leases/lease-filters.util';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateUnitDTO } from './dto/create-unit.dto';
import { toRentCharges, type LeaseRentCharge } from '../leases/lease-rent-charges.util';
import { FilterUnitsDTO } from './dto/filter-units.dto';
import { UpdateUnitDTO } from './dto/update-unit.dto';
import { resolveUnitDisplay, UnitWireStatus } from './unit-status.util';
import { acceptUnitPricing, toLeaseRentWire, viewUnitRent, type UnitPricingInput } from './rent-pricing';

export interface UnitResponse {
  id: string;
  unitNo: string;
  monthlyRent: Prisma.Decimal | null;
  mapCoordinates: Prisma.JsonValue;
  notes: string | null;
  floorId: string;
  propertyId: string;
  createdAt: Date;
  updatedAt: Date;
  pricingBasis: PricingBasis;
  floorAreaSqm: number | null;
  ratePerSqmOverride: number | null;
  effectiveRatePerSqm: number | null;
  computedMonthlyRent: number | null;
}

export interface UnitOutstandingBill {
  id: string;
  type: BillType;
  /** Names the charge when it is not the bill type alone, such as Key Deposit or Late fee. */
  chargeName: string | null;
  amount: Prisma.Decimal;
  dueDate: Date;
}

export type { LeaseRentCharge };

export interface UnitActiveLease {
  id: string;
  startDate: Date;
  endDate: Date;
  monthlyRent: Prisma.Decimal;
  rentCharges: LeaseRentCharge[] | null;
  rentPricingBasis: PricingBasis;
  rentFloorAreaSqm: number | null;
  rentRatePerSqm: number | null;
  dueDay: number;
  resident: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    contactNo: string;
  };
  outstandingBills: UnitOutstandingBill[];
}

export interface UnitCurrentOwnership {
  id: string;
  startDate: Date;
  endDate: Date | null;
  price: Prisma.Decimal | null;
  note: string | null;
  billsElectricity: boolean;
  billsWater: boolean;
  resident: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    contactNo: string;
  };
  outstandingBills: UnitOutstandingBill[];
}

export interface UnitDetail extends UnitResponse {
  mode: PropertyMode;
  status: UnitWireStatus;
  hasOverdueBills: boolean;
  activeLease: UnitActiveLease | null;
  currentOwnership: UnitCurrentOwnership | null;
}

export interface UnitPickerItem {
  id: string;
  unitNo: string;
  monthlyRent: Prisma.Decimal | null;
  status: UnitWireStatus;
  floor: { id: string; level: number };
  property: { id: string; name: string };
  pricingBasis: PricingBasis;
  floorAreaSqm: number | null;
  ratePerSqmOverride: number | null;
  effectiveRatePerSqm: number | null;
  computedMonthlyRent: number | null;
}

function decimalPatch(patch: number | null | undefined, existing: Prisma.Decimal | null): Prisma.Decimal | null {
  if (patch === undefined) return existing;
  if (patch === null) return null;
  return new Prisma.Decimal(patch);
}

function pricingOf(
  unit: {
    pricingBasis?: PricingBasis;
    floorAreaSqm?: Prisma.Decimal | null;
    ratePerSqmOverride?: Prisma.Decimal | null;
  },
  defaultRatePerSqm: Prisma.Decimal | null,
): UnitPricingInput {
  return {
    pricingBasis: unit.pricingBasis ?? PricingBasis.FIXED,
    floorAreaSqm: unit.floorAreaSqm ?? null,
    ratePerSqmOverride: unit.ratePerSqmOverride ?? null,
    defaultRatePerSqm,
  };
}

@Injectable()
export class UnitsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly propertyScope: PropertyScopeService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventsService,
  ) {}

  async createUnit(floorId: string, body: CreateUnitDTO, actor: AuditActor | null = null): Promise<UnitResponse> {
    const floor = await this.tenantPrisma.client.floor.findFirst({
      where: { id: floorId },
      select: { id: true, propertyId: true, property: { select: { defaultRatePerSqm: true } } },
    });
    if (!floor) throw new NotFoundException('Floor not found');
    await this.propertyScope.assertProperty(floor.propertyId);

    const columns = acceptUnitPricing({
      pricingBasis: body.pricingBasis ?? PricingBasis.FIXED,
      floorAreaSqm: body.floorAreaSqm === undefined ? null : new Prisma.Decimal(body.floorAreaSqm),
      ratePerSqmOverride: body.ratePerSqmOverride === undefined ? null : new Prisma.Decimal(body.ratePerSqmOverride),
      defaultRatePerSqm: floor.property.defaultRatePerSqm,
    });

    try {
      const unit = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const created = await tx.unit.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            propertyId: floor.propertyId,
            floorId,
            unitNo: body.unitNo,
            monthlyRent: body.monthlyRent,
            pricingBasis: columns.pricingBasis,
            floorAreaSqm: columns.floorAreaSqm,
            ratePerSqmOverride: columns.ratePerSqmOverride,
            mapCoordinates: body.mapCoordinates ? { points: body.mapCoordinates.points } : undefined,
            notes: body.notes,
          },
        });
        await this.audit.record(tx, {
          organizationId: this.tenantPrisma.organizationId,
          action: AuditAction.UNIT_CREATED,
          actor,
          target: { type: AuditTargetType.UNIT, id: created.id, label: created.unitNo },
          propertyId: created.propertyId,
          after: { unitNo: created.unitNo, rent: money(created.monthlyRent), notes: created.notes },
        });
        return created;
      });
      return this.toUnitResponse(unit, floor.property.defaultRatePerSqm);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Unit number already in use for this property');
    }
  }

  async getAllUnits(query: FilterUnitsDTO): Promise<UnitPickerItem[]> {
    const today = dateOnlyToday();
    const scope = await this.propertyScope.resolve();
    const units = await this.tenantPrisma.client.unit.findMany({
      where: scope.unitWhere({
        isArchived: query.scope === 'archived',
        ...(query.propertyId ? { propertyId: query.propertyId } : {}),
      }),
      orderBy: [{ property: { name: 'asc' } }, { unitNo: 'asc' }],
      include: {
        floor: { select: { id: true, level: true } },
        property: { select: { id: true, name: true, defaultRatePerSqm: true, mode: true } },
        leases: { where: activeLeaseFilter(today), take: 1, select: { id: true } },
        ownerships: { where: { endDate: null }, take: 1, select: { id: true } },
      },
    });

    const items = units.map<UnitPickerItem>((unit) => ({
      id: unit.id,
      unitNo: unit.unitNo,
      monthlyRent: unit.monthlyRent,
      status: resolveUnitDisplay(
        unit.property.mode,
        unit.leases.map(() => ({ bills: [] })),
        unit.ownerships[0] ?? null,
      ).status,
      floor: unit.floor,
      property: { id: unit.property.id, name: unit.property.name },
      ...viewUnitRent(pricingOf(unit, unit.property.defaultRatePerSqm)),
    }));
    return query.occupancy ? items.filter((item) => item.status === query.occupancy) : items;
  }

  async getUnit(id: string): Promise<UnitDetail> {
    const today = dateOnlyToday();
    const unit = await this.tenantPrisma.client.unit.findFirst({
      where: { id, isArchived: false },
      include: {
        property: { select: { mode: true, defaultRatePerSqm: true } },
        leases: {
          where: activeLeaseFilter(today),
          take: 1,
          include: {
            resident: { select: { id: true, firstName: true, lastName: true, email: true, contactNo: true } },
            bills: {
              where: { status: BillStatus.UNPAID },
              orderBy: { dueDate: 'asc' },
              select: { id: true, type: true, chargeName: true, amount: true, dueDate: true },
            },
          },
        },
        ownerships: {
          where: { endDate: null },
          take: 1,
          include: {
            resident: { select: { id: true, firstName: true, lastName: true, email: true, contactNo: true } },
            bills: {
              where: { status: BillStatus.UNPAID },
              orderBy: { dueDate: 'asc' },
              select: { id: true, type: true, chargeName: true, amount: true, dueDate: true },
            },
          },
        },
      },
    });
    if (!unit) throw new NotFoundException('Unit not found');
    await this.propertyScope.assertProperty(unit.propertyId);

    const lease = unit.leases[0];
    const ownership = unit.ownerships[0] ?? null;
    const outstandingBills = lease?.bills ?? [];
    const overdueBills = outstandingBills.filter((bill) => bill.dueDate < today);
    const ownershipOutstandingBills = ownership?.bills ?? [];
    const ownershipOverdueBills = ownershipOutstandingBills.filter((bill) => bill.dueDate < today);
    const state = resolveUnitDisplay(
      unit.property.mode,
      lease ? [{ bills: overdueBills }] : [],
      ownership ? { bills: ownershipOverdueBills } : null,
    );

    return {
      ...this.toUnitResponse(unit, unit.property?.defaultRatePerSqm ?? null),
      mode: unit.property.mode,
      ...state,
      activeLease:
        state.status === 'OCCUPIED' && lease
          ? {
              id: lease.id,
              startDate: lease.startDate,
              endDate: lease.endDate,
              monthlyRent: lease.monthlyRent,
              rentCharges: toRentCharges(lease.rentCharges),
              dueDay: lease.dueDay,
              resident: lease.resident,
              outstandingBills,
              ...toLeaseRentWire({
                rentPricingBasis: lease.rentPricingBasis ?? PricingBasis.FIXED,
                rentFloorAreaSqm: lease.rentFloorAreaSqm ?? null,
                rentRatePerSqm: lease.rentRatePerSqm ?? null,
              }),
            }
          : null,
      currentOwnership:
        state.status === 'SOLD' && ownership
          ? {
              id: ownership.id,
              startDate: ownership.startDate,
              endDate: ownership.endDate,
              price: ownership.price,
              note: ownership.note,
              billsElectricity: ownership.billsElectricity,
              billsWater: ownership.billsWater,
              resident: ownership.resident,
              outstandingBills: ownershipOutstandingBills,
            }
          : null,
    };
  }

  async updateUnit(id: string, body: UpdateUnitDTO, actor: AuditActor | null = null): Promise<UnitResponse> {
    const existing = await this.tenantPrisma.client.unit.findFirst({
      where: { id, isArchived: false },
      include: { property: { select: { defaultRatePerSqm: true } } },
    });
    if (!existing) throw new NotFoundException('Unit not found');
    await this.propertyScope.assertProperty(existing.propertyId);

    const columns = acceptUnitPricing({
      pricingBasis: body.pricingBasis ?? existing.pricingBasis,
      floorAreaSqm: decimalPatch(body.floorAreaSqm, existing.floorAreaSqm),
      ratePerSqmOverride: decimalPatch(body.ratePerSqmOverride, existing.ratePerSqmOverride),
      defaultRatePerSqm: existing.property.defaultRatePerSqm,
    });

    try {
      const unit = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
        const updated = await tx.unit.update({
          where: { id },
          data: {
            unitNo: body.unitNo,
            monthlyRent: body.monthlyRent,
            pricingBasis: columns.pricingBasis,
            floorAreaSqm: columns.floorAreaSqm,
            ratePerSqmOverride: columns.ratePerSqmOverride,
            mapCoordinates:
              body.mapCoordinates === null
                ? Prisma.DbNull
                : body.mapCoordinates
                  ? { points: body.mapCoordinates.points }
                  : undefined,
            notes: body.notes,
          },
        });
        const diff = changedFields({
          unitNo: [existing.unitNo, updated.unitNo],
          rent: [money(existing.monthlyRent), money(updated.monthlyRent)],
          notes: [existing.notes, updated.notes],
        });
        if (diff) {
          await this.audit.record(tx, {
            organizationId: this.tenantPrisma.organizationId,
            action: AuditAction.UNIT_EDITED,
            actor,
            target: { type: AuditTargetType.UNIT, id: updated.id, label: updated.unitNo },
            propertyId: updated.propertyId,
            before: diff.before,
            after: diff.after,
          });
        }
        return updated;
      });
      return this.toUnitResponse(unit, existing.property.defaultRatePerSqm);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Unit number already in use for this property');
    }
  }

  async archiveUnit(id: string, actor: AuditActor | null = null): Promise<UnitResponse> {
    const today = dateOnlyToday();
    const existing = await this.tenantPrisma.client.unit.findFirst({
      where: { id, isArchived: false },
      include: { property: { select: { mode: true, defaultRatePerSqm: true } } },
    });
    if (!existing) throw new NotFoundException('Unit not found');
    await this.propertyScope.assertProperty(existing.propertyId);

    if (existing.property.mode === PropertyMode.CONDO) {
      const openOwnership = await this.tenantPrisma.client.unitOwnership.findFirst({
        where: { unitId: id, endDate: null },
        select: { id: true },
      });
      if (openOwnership) throw new ConflictException('Cannot archive a unit that has an owner');
    } else {
      const activeLease = await this.tenantPrisma.client.lease.findFirst({
        where: { unitId: id, ...activeLeaseFilter(today) },
        select: { id: true },
      });
      if (activeLease) throw new ConflictException('Cannot archive a unit with an active lease');
    }

    const unit = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.unit.update({
        where: { id },
        data: { isArchived: true },
      });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.UNIT_ARCHIVED,
        actor,
        target: { type: AuditTargetType.UNIT, id: updated.id, label: updated.unitNo },
        propertyId: updated.propertyId,
        before: { status: 'Active' },
        after: { status: 'Archived' },
      });
      return updated;
    });
    return this.toUnitResponse(unit, existing.property?.defaultRatePerSqm ?? null);
  }

  /** Puts an archived unit back on its floor. Its property must be current: restore that first. */
  async restoreUnit(id: string, actor: AuditActor | null = null): Promise<UnitResponse> {
    const existing = await this.tenantPrisma.client.unit.findFirst({
      where: { id, isArchived: true },
      include: { property: { select: { name: true, isArchived: true, defaultRatePerSqm: true } } },
    });
    if (!existing) throw new NotFoundException('Archived unit not found');
    await this.propertyScope.assertProperty(existing.propertyId);
    if (existing.property.isArchived) {
      throw new ConflictException(`${existing.property.name} is archived. Restore the property first.`);
    }

    const unit = await runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const updated = await tx.unit.update({ where: { id }, data: { isArchived: false } });
      await this.audit.record(tx, {
        organizationId: this.tenantPrisma.organizationId,
        action: AuditAction.UNIT_RESTORED,
        actor,
        target: { type: AuditTargetType.UNIT, id: updated.id, label: updated.unitNo },
        propertyId: updated.propertyId,
        before: { status: 'Archived' },
        after: { status: 'Active' },
      });
      return updated;
    });
    return this.toUnitResponse(unit, existing.property.defaultRatePerSqm);
  }

  private toUnitResponse(unit: Unit, defaultRatePerSqm: Prisma.Decimal | null): UnitResponse {
    return {
      id: unit.id,
      unitNo: unit.unitNo,
      monthlyRent: unit.monthlyRent,
      mapCoordinates: unit.mapCoordinates,
      notes: unit.notes,
      floorId: unit.floorId,
      propertyId: unit.propertyId,
      createdAt: unit.createdAt,
      updatedAt: unit.updatedAt,
      ...viewUnitRent(pricingOf(unit, defaultRatePerSqm)),
    };
  }

}
