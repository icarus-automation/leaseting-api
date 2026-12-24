import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BillStatus, Prisma, UnitOwnership } from '@prisma/client';

import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { PropertyScopeService } from '../../core/auth/property-scope.service';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { totalBalance } from '../bills/bill-balance';
import { CONFIRMED_PAYMENT_AMOUNT_SELECT } from '../bills/confirmed-payment.const';
import { PROPERTY_UTILITY_DEFAULTS_SELECT, resolveLeaseUtilityBilling } from '../leases/lease-utility-billing.util';
import { assertOwnershipAllowed } from '../properties/property-mode.util';
import { ResellUnitDTO } from './dto/resell-unit.dto';
import { SellUnitDTO } from './dto/sell-unit.dto';
import { UpdateOwnershipDTO } from './dto/update-ownership.dto';
import { matchingResale, planResale, sameUtcDate, TransferBeforeStartError, type ResalePlan } from './resale-plan.util';

const ALREADY_OWNED = 'Unit already has an owner';

const residentNameSelect = { id: true, firstName: true, lastName: true } as const;

const ownershipInclude = { resident: { select: residentNameSelect } } as const;

type OwnershipRow = UnitOwnership & {
  resident: { id: string; firstName: string; lastName: string };
};

export interface OwnershipResponse {
  id: string;
  unitId: string;
  residentId: string;
  startDate: Date;
  endDate: Date | null;
  price: Prisma.Decimal | null;
  note: string | null;
  billsElectricity: boolean;
  billsWater: boolean;
  resident: { id: string; firstName: string; lastName: string };
  createdAt: Date;
  updatedAt: Date;
}

export interface ResaleWarning {
  residentId: string;
  unpaidBillCount: number;
  outstandingBalance: string;
}

export interface ResaleResult {
  ownership: OwnershipResponse;
  closedOwnershipId: string;
  warning: ResaleWarning | null;
}

@Injectable()
export class OwnershipsService {
  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly prisma: PrismaService,
    private readonly propertyScope: PropertyScopeService,
  ) {}

  async sellUnit(unitId: string, body: SellUnitDTO): Promise<OwnershipResponse> {
    const startDate = new Date(body.startDate);
    const unit = await this.loadCondoUnit(unitId);
    const open = await this.tenantPrisma.client.unitOwnership.findFirst({
      where: { unitId, endDate: null },
      include: ownershipInclude,
    });
    if (open && open.residentId === body.residentId && sameUtcDate(open.startDate, startDate)) {
      return this.toOwnershipResponse(open);
    }
    if (open) throw new ConflictException(ALREADY_OWNED);

    await this.requireResident(body.residentId, this.tenantPrisma.client);
    try {
      const created = await this.tenantPrisma.client.unitOwnership.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          unitId,
          residentId: body.residentId,
          startDate,
          endDate: null,
          price: body.price === undefined ? null : new Prisma.Decimal(body.price),
          note: body.note ?? null,
          ...resolveLeaseUtilityBilling(unit.property, body),
        },
        include: ownershipInclude,
      });
      return this.toOwnershipResponse(created);
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const current = await this.tenantPrisma.client.unitOwnership.findFirst({
        where: { unitId, endDate: null },
        include: ownershipInclude,
      });
      if (current && current.residentId === body.residentId && sameUtcDate(current.startDate, startDate)) {
        return this.toOwnershipResponse(current);
      }
      throw mapPrismaWriteError(error, ALREADY_OWNED);
    }
  }

  async resellUnit(unitId: string, body: ResellUnitDTO): Promise<ResaleResult> {
    const transferDate = new Date(body.transferDate);
    return runInTenantTransaction(this.prisma, this.tenantPrisma.organizationId, async (tx) => {
      const unit = await tx.unit.findFirst({
        where: { id: unitId, isArchived: false, property: { isArchived: false } },
        select: {
          id: true,
          propertyId: true,
          property: { select: { mode: true, ...PROPERTY_UTILITY_DEFAULTS_SELECT } },
        },
      });
      if (!unit) throw new NotFoundException('Unit not found');
      assertOwnershipAllowed(unit.property.mode);
      await this.propertyScope.assertProperty(unit.propertyId);

      const open = await tx.unitOwnership.findFirst({
        where: { unitId, endDate: null },
        include: ownershipInclude,
      });
      if (!open) throw new ConflictException('Unit has no owner to resell');

      const closed = await tx.unitOwnership.findFirst({
        where: { unitId, endDate: transferDate },
        orderBy: { startDate: 'desc' },
      });
      const replay = closed?.endDate
        ? matchingResale(open, { id: closed.id, endDate: closed.endDate }, { residentId: body.residentId, transferDate })
        : null;
      if (replay && closed) {
        return {
          ownership: this.toOwnershipResponse(open),
          closedOwnershipId: replay.closedId,
          warning: await this.unpaidWarning(tx, closed.residentId),
        };
      }

      let plan: ResalePlan;
      try {
        plan = planResale(open, transferDate, body.residentId);
      } catch (error) {
        if (error instanceof TransferBeforeStartError) throw new BadRequestException(error.message);
        throw error;
      }

      await this.requireResident(body.residentId, tx);
      const warning = await this.unpaidWarning(tx, open.residentId);

      await tx.unitOwnership.update({
        where: { id: open.id },
        data: { endDate: plan.close.endDate },
      });
      const created = await tx.unitOwnership.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          unitId,
          residentId: plan.open.residentId,
          startDate: plan.open.startDate,
          endDate: null,
          price: body.price === undefined ? null : new Prisma.Decimal(body.price),
          note: body.note ?? null,
          ...resolveLeaseUtilityBilling(unit.property, body),
        },
        include: ownershipInclude,
      });
      return {
        ownership: this.toOwnershipResponse(created),
        closedOwnershipId: open.id,
        warning,
      };
    });
  }

  async listUnitOwnerships(unitId: string): Promise<OwnershipResponse[]> {
    const unit = await this.tenantPrisma.client.unit.findFirst({
      where: { id: unitId, isArchived: false },
      select: { id: true, propertyId: true },
    });
    if (!unit) throw new NotFoundException('Unit not found');
    await this.propertyScope.assertProperty(unit.propertyId);

    const rows = await this.tenantPrisma.client.unitOwnership.findMany({
      where: { unitId },
      include: ownershipInclude,
      orderBy: { startDate: 'desc' },
    });
    return rows
      .slice()
      .sort((left, right) => {
        const openRank = Number(right.endDate === null) - Number(left.endDate === null);
        if (openRank !== 0) return openRank;
        return right.startDate.getTime() - left.startDate.getTime();
      })
      .map((row) => this.toOwnershipResponse(row));
  }

  async updateUnitOwnership(id: string, body: UpdateOwnershipDTO): Promise<OwnershipResponse> {
    const existing = await this.tenantPrisma.client.unitOwnership.findFirst({
      where: { id },
      include: { unit: { select: { propertyId: true } }, ...ownershipInclude },
    });
    if (!existing) throw new NotFoundException('Ownership not found');
    await this.propertyScope.assertProperty(existing.unit.propertyId);

    const updated = await this.tenantPrisma.client.unitOwnership.update({
      where: { id },
      data: {
        price: body.price === undefined ? undefined : new Prisma.Decimal(body.price),
        note: body.note,
        billsElectricity: body.billsElectricity,
        billsWater: body.billsWater,
      },
      include: ownershipInclude,
    });
    return this.toOwnershipResponse(updated);
  }

  private async loadCondoUnit(unitId: string): Promise<{
    propertyId: string;
    property: { billsElectricityByDefault: boolean; billsWaterByDefault: boolean };
  }> {
    const unit = await this.tenantPrisma.client.unit.findFirst({
      where: { id: unitId, isArchived: false, property: { isArchived: false } },
      select: {
        propertyId: true,
        property: { select: { mode: true, ...PROPERTY_UTILITY_DEFAULTS_SELECT } },
      },
    });
    if (!unit) throw new NotFoundException('Unit not found');
    assertOwnershipAllowed(unit.property.mode);
    await this.propertyScope.assertProperty(unit.propertyId);
    return unit;
  }

  private async requireResident(
    residentId: string,
    db: { resident: { findFirst(args: Prisma.ResidentFindFirstArgs): Promise<{ id: string } | null> } },
  ): Promise<void> {
    const resident = await db.resident.findFirst({
      where: { id: residentId, isArchived: false },
      select: { id: true },
    });
    if (!resident) throw new NotFoundException('Resident not found');
    await this.propertyScope.assertResident(residentId);
  }

  /** What the previous owner still owes: each unpaid bill less its confirmed payments. */
  private async unpaidWarning(db: Prisma.TransactionClient, residentId: string): Promise<ResaleWarning | null> {
    const scope = await this.propertyScope.resolve();
    const bills = await db.bill.findMany({
      where: scope.billWhere({ residentId, status: BillStatus.UNPAID }),
      select: { amount: true, payments: CONFIRMED_PAYMENT_AMOUNT_SELECT },
    });
    if (bills.length === 0) return null;
    return {
      residentId,
      unpaidBillCount: bills.length,
      outstandingBalance: totalBalance(bills).toFixed(2),
    };
  }

  private toOwnershipResponse(row: OwnershipRow): OwnershipResponse {
    return {
      id: row.id,
      unitId: row.unitId,
      residentId: row.residentId,
      startDate: row.startDate,
      endDate: row.endDate,
      price: row.price,
      note: row.note,
      billsElectricity: row.billsElectricity,
      billsWater: row.billsWater,
      resident: row.resident,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
