import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { BillStatus, BillType, Prisma, Unit } from '@prisma/client';

import { dateOnlyToday } from '../../common/utils/date.util';
import { activeLeaseFilter } from '../../common/utils/lease-filters.util';
import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateUnitDTO } from './dto/create-unit.dto';
import { toRentCharges, type LeaseRentCharge } from './lease-rent-charges.util';
import { FilterUnitsDTO } from './dto/filter-units.dto';
import { UpdateUnitDTO } from './dto/update-unit.dto';
import { UnitOccupancyStatus } from './unit-status.util';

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
}

export interface UnitOutstandingBill {
  id: string;
  type: BillType;
  amount: Prisma.Decimal;
  dueDate: Date;
}

export type { LeaseRentCharge };

export interface UnitActiveLease {
  id: string;
  startDate: Date;
  endDate: Date;
  monthlyRent: Prisma.Decimal;
  /** null for leases written before charges were itemised, or entered by hand. */
  rentCharges: LeaseRentCharge[] | null;
  dueDay: number;
  tenant: {
    id: string;
    firstName: string;
    lastName: string;
    email: string | null;
    contactNo: string;
  };
  outstandingBills: UnitOutstandingBill[];
}

// Payload for the unit summary side panel: vacant units get activeLease null
// (frontend renders the "Add Tenant" layout); occupied units get the tenant,
// lease dates, and unpaid bills the mockup shows.
export interface UnitDetail extends UnitResponse {
  status: UnitOccupancyStatus;
  hasOverdueBills: boolean;
  activeLease: UnitActiveLease | null;
}

/** Lightweight row for cross-property unit pickers (e.g. onboarding wizard). */
export interface UnitPickerItem {
  id: string;
  unitNo: string;
  monthlyRent: Prisma.Decimal | null;
  status: UnitOccupancyStatus;
  floor: { id: string; level: number };
  property: { id: string; name: string };
}

@Injectable()
export class UnitsService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async createUnit(floorId: string, body: CreateUnitDTO): Promise<UnitResponse> {
    const floor = await this.tenantPrisma.client.floor.findFirst({
      where: { id: floorId },
      select: { id: true, propertyId: true },
    });
    if (!floor) throw new NotFoundException('Floor not found');

    try {
      const unit = await this.tenantPrisma.client.unit.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          propertyId: floor.propertyId,
          floorId,
          unitNo: body.unitNo,
          monthlyRent: body.monthlyRent,
          mapCoordinates: body.mapCoordinates ? { points: body.mapCoordinates.points } : undefined,
          notes: body.notes,
        },
      });
      return this.toUnitResponse(unit);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Unit number already in use for this property');
    }
  }

  // Occupancy is derived (active lease today), so the filter runs after the
  // map rather than in SQL — picker volumes make that a non-issue.
  async getAllUnits(query: FilterUnitsDTO): Promise<UnitPickerItem[]> {
    const today = dateOnlyToday();
    const units = await this.tenantPrisma.client.unit.findMany({
      where: { isArchived: false },
      orderBy: [{ property: { name: 'asc' } }, { unitNo: 'asc' }],
      include: {
        floor: { select: { id: true, level: true } },
        property: { select: { id: true, name: true } },
        leases: { where: activeLeaseFilter(today), take: 1, select: { id: true } },
      },
    });

    const items = units.map<UnitPickerItem>((unit) => ({
      id: unit.id,
      unitNo: unit.unitNo,
      monthlyRent: unit.monthlyRent,
      status: unit.leases.length > 0 ? 'OCCUPIED' : 'VACANT',
      floor: unit.floor,
      property: unit.property,
    }));
    return query.occupancy ? items.filter((item) => item.status === query.occupancy) : items;
  }

  async getUnit(id: string): Promise<UnitDetail> {
    const today = dateOnlyToday();
    const unit = await this.tenantPrisma.client.unit.findFirst({
      where: { id, isArchived: false },
      include: {
        leases: {
          where: activeLeaseFilter(today),
          take: 1,
          include: {
            tenant: { select: { id: true, firstName: true, lastName: true, email: true, contactNo: true } },
            bills: {
              where: { status: BillStatus.UNPAID },
              orderBy: { dueDate: 'asc' },
              select: { id: true, type: true, amount: true, dueDate: true },
            },
          },
        },
      },
    });
    if (!unit) throw new NotFoundException('Unit not found');

    const lease = unit.leases[0];
    const outstandingBills = lease?.bills ?? [];

    return {
      ...this.toUnitResponse(unit),
      status: lease ? 'OCCUPIED' : 'VACANT',
      hasOverdueBills: outstandingBills.some((bill) => bill.dueDate < today),
      activeLease: lease
        ? {
            id: lease.id,
            startDate: lease.startDate,
            endDate: lease.endDate,
            monthlyRent: lease.monthlyRent,
            rentCharges: toRentCharges(lease.rentCharges),
            dueDay: lease.dueDay,
            tenant: lease.tenant,
            outstandingBills,
          }
        : null,
    };
  }

  async updateUnit(id: string, body: UpdateUnitDTO): Promise<UnitResponse> {
    const existing = await this.tenantPrisma.client.unit.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Unit not found');

    try {
      const unit = await this.tenantPrisma.client.unit.update({
        where: { id },
        data: {
          unitNo: body.unitNo,
          monthlyRent: body.monthlyRent,
          // null → clear the mapping; undefined → leave untouched.
          mapCoordinates:
            body.mapCoordinates === null
              ? Prisma.DbNull
              : body.mapCoordinates
                ? { points: body.mapCoordinates.points }
                : undefined,
          notes: body.notes,
        },
      });
      return this.toUnitResponse(unit);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Unit number already in use for this property');
    }
  }

  async archiveUnit(id: string): Promise<UnitResponse> {
    const today = dateOnlyToday();
    const existing = await this.tenantPrisma.client.unit.findFirst({ where: { id, isArchived: false } });
    if (!existing) throw new NotFoundException('Unit not found');

    const activeLease = await this.tenantPrisma.client.lease.findFirst({
      where: { unitId: id, ...activeLeaseFilter(today) },
      select: { id: true },
    });
    if (activeLease) throw new ConflictException('Cannot archive a unit with an active lease');

    const unit = await this.tenantPrisma.client.unit.update({
      where: { id },
      data: { isArchived: true },
    });
    return this.toUnitResponse(unit);
  }

  private toUnitResponse(unit: Unit): UnitResponse {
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
    };
  }

}
