import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ParkingBillingBasis, Prisma } from '@prisma/client';

import { mapPrismaWriteError } from '../../common/utils/prisma-error.util';
import { sortLookupRows } from '../../common/utils/lookup-order.util';
import { ratePlanIncrementMinutes } from '../../common/utils/rate-plan-increment.util';
import { sortRatePlans } from '../../common/utils/rate-plan-order.util';
import { PrismaService } from '../../core/database/prisma.service';
import { runInTenantTransaction } from '../../core/database/tenant-context';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateRatePlanDTO, RatePlanAmountDTO } from './dto/create-rate-plan.dto';
import { UpdateRatePlanDTO } from './dto/update-rate-plan.dto';

export interface RatePlanAmountResponse {
  vehicleTypeId: string;
  vehicleTypeName: string;
  vehicleTypeIsArchived: boolean;
  /** Prisma Decimal serialises as a string. */
  amount: string;
}

export interface RatePlanResponse {
  id: string;
  name: string;
  billingBasis: ParkingBillingBasis;
  increment: number;
  /** Derived: basis unit minutes × increment. Terminal fee math uses this. */
  incrementMinutes: number;
  isArchived: boolean;
  amounts: RatePlanAmountResponse[];
  createdAt: Date;
  updatedAt: Date;
}

const amountInclude = {
  amounts: {
    include: {
      vehicleType: { select: { id: true, name: true, isArchived: true } },
    },
  },
} as const;

type RatePlanWithAmounts = Prisma.RatePlanGetPayload<{ include: typeof amountInclude }>;

@Injectable()
export class RatePlansService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantPrisma: TenantPrismaService,
  ) {}

  async createRatePlan(body: CreateRatePlanDTO): Promise<RatePlanResponse> {
    const amounts = await this.resolveAmounts(body.amounts);

    try {
      const ratePlan = await this.tenantPrisma.client.ratePlan.create({
        data: {
          organizationId: this.tenantPrisma.organizationId,
          name: body.name.trim(),
          billingBasis: body.billingBasis,
          increment: body.increment,
          amounts: {
            create: amounts.map((amount) => ({
              organizationId: this.tenantPrisma.organizationId,
              vehicleTypeId: amount.vehicleTypeId,
              amount: amount.amount,
            })),
          },
        },
        include: amountInclude,
      });
      return this.toRatePlanResponse(ratePlan);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Rate plan name already in use');
    }
  }

  // Full list, unpaginated: an org curates a handful of plans, and Settings
  // wants them all. The future operations picker filters archived ones.
  async getAllRatePlans(): Promise<RatePlanResponse[]> {
    const ratePlans = await this.tenantPrisma.client.ratePlan.findMany({
      include: amountInclude,
    });
    return sortRatePlans(ratePlans).map((ratePlan) => this.toRatePlanResponse(ratePlan));
  }

  async updateRatePlan(id: string, body: UpdateRatePlanDTO): Promise<RatePlanResponse> {
    await this.assertRatePlanExists(id);

    const amounts = body.amounts === undefined ? null : await this.resolveAmounts(body.amounts);
    const header = {
      ...(body.name !== undefined && { name: body.name.trim() }),
      ...(body.billingBasis !== undefined && { billingBasis: body.billingBasis }),
      ...(body.increment !== undefined && { increment: body.increment }),
    };

    try {
      if (amounts === null) {
        const ratePlan = await this.tenantPrisma.client.ratePlan.update({
          where: { id },
          data: header,
          include: amountInclude,
        });
        return this.toRatePlanResponse(ratePlan);
      }

      const ratePlan = await runInTenantTransaction(
        this.prisma,
        this.tenantPrisma.organizationId,
        async (tx) => {
          await tx.ratePlan.update({ where: { id }, data: header });
          await tx.ratePlanAmount.deleteMany({
            where: { ratePlanId: id, organizationId: this.tenantPrisma.organizationId },
          });
          await tx.ratePlanAmount.createMany({
            data: amounts.map((amount) => ({
              organizationId: this.tenantPrisma.organizationId,
              ratePlanId: id,
              vehicleTypeId: amount.vehicleTypeId,
              amount: amount.amount,
            })),
          });
          return tx.ratePlan.findFirstOrThrow({ where: { id }, include: amountInclude });
        },
      );
      return this.toRatePlanResponse(ratePlan);
    } catch (error) {
      throw mapPrismaWriteError(error, 'Rate plan name already in use');
    }
  }

  async archiveRatePlan(id: string): Promise<RatePlanResponse> {
    return this.setArchived(id, true);
  }

  async restoreRatePlan(id: string): Promise<RatePlanResponse> {
    return this.setArchived(id, false);
  }

  private async setArchived(id: string, isArchived: boolean): Promise<RatePlanResponse> {
    await this.assertRatePlanExists(id);

    const ratePlan = await this.tenantPrisma.client.ratePlan.update({
      where: { id },
      data: { isArchived },
      include: amountInclude,
    });
    return this.toRatePlanResponse(ratePlan);
  }

  private async resolveAmounts(
    amounts: RatePlanAmountDTO[],
  ): Promise<{ vehicleTypeId: string; amount: Prisma.Decimal }[]> {
    if (amounts.length === 0) {
      throw new BadRequestException('Set a price for at least one vehicle type');
    }

    const ids = amounts.map((amount) => amount.vehicleTypeId);
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('Each vehicle type can only appear once on a rate plan');
    }

    const vehicleTypes = await this.tenantPrisma.client.vehicleType.findMany({
      where: { id: { in: ids } },
      select: { id: true },
    });
    if (vehicleTypes.length !== ids.length) {
      throw new BadRequestException('One or more vehicle types were not found');
    }

    return amounts.map((amount) => ({
      vehicleTypeId: amount.vehicleTypeId,
      amount: new Prisma.Decimal(amount.amount),
    }));
  }

  private async assertRatePlanExists(id: string): Promise<void> {
    const existing = await this.tenantPrisma.client.ratePlan.findFirst({
      where: { id },
      select: { id: true },
    });
    if (!existing) throw new NotFoundException('Rate plan not found');
  }

  toRatePlanResponse(ratePlan: RatePlanWithAmounts): RatePlanResponse {
    const amounts = sortLookupRows(
      ratePlan.amounts.map((row) => ({
        name: row.vehicleType.name,
        isArchived: row.vehicleType.isArchived,
        vehicleTypeId: row.vehicleType.id,
        vehicleTypeName: row.vehicleType.name,
        vehicleTypeIsArchived: row.vehicleType.isArchived,
        amount: row.amount.toFixed(2),
      })),
    ).map((row) => ({
      vehicleTypeId: row.vehicleTypeId,
      vehicleTypeName: row.vehicleTypeName,
      vehicleTypeIsArchived: row.vehicleTypeIsArchived,
      amount: row.amount,
    }));

    return {
      id: ratePlan.id,
      name: ratePlan.name,
      billingBasis: ratePlan.billingBasis,
      increment: ratePlan.increment,
      incrementMinutes: ratePlanIncrementMinutes(ratePlan.billingBasis, ratePlan.increment),
      isArchived: ratePlan.isArchived,
      amounts,
      createdAt: ratePlan.createdAt,
      updatedAt: ratePlan.updatedAt,
    };
  }
}
