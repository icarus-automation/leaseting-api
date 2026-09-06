import { BadRequestException, Injectable } from '@nestjs/common';
import { ParkingRoundingMode, Prisma } from '@prisma/client';

import { pickDefaultTransientRatePlan } from '../../common/utils/rate-plan-order.util';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { UpdateParkingRulesDTO } from './dto/update-parking-rules.dto';

export interface ParkingRulesResponse {
  id: string;
  graceMinutes: number;
  roundingMode: ParkingRoundingMode;
  defaultTransientRatePlanId: string | null;
  /** Prisma Decimal serialises as a string. Unused in v1 runtime. */
  lostTicketFee: string | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class ParkingRulesService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async getParkingRules(): Promise<ParkingRulesResponse> {
    const existing = await this.tenantPrisma.client.parkingRules.findUnique({
      where: { organizationId: this.tenantPrisma.organizationId },
    });
    if (existing) return this.toParkingRulesResponse(existing);

    const plans = await this.tenantPrisma.client.ratePlan.findMany();
    const defaultPlan = pickDefaultTransientRatePlan(plans);

    const created = await this.tenantPrisma.client.parkingRules.create({
      data: {
        organizationId: this.tenantPrisma.organizationId,
        graceMinutes: 0,
        roundingMode: ParkingRoundingMode.CEIL,
        defaultTransientRatePlanId: defaultPlan?.id ?? null,
      },
    });
    return this.toParkingRulesResponse(created);
  }

  async updateParkingRules(body: UpdateParkingRulesDTO): Promise<ParkingRulesResponse> {
    await this.assertLiveRatePlan(body.defaultTransientRatePlanId);

    const lostTicketFee =
      body.lostTicketFee === undefined
        ? undefined
        : body.lostTicketFee === null
          ? null
          : new Prisma.Decimal(body.lostTicketFee);

    const existing = await this.tenantPrisma.client.parkingRules.findUnique({
      where: { organizationId: this.tenantPrisma.organizationId },
      select: { id: true },
    });

    const data = {
      graceMinutes: body.graceMinutes,
      roundingMode: body.roundingMode,
      defaultTransientRatePlanId: body.defaultTransientRatePlanId,
      ...(lostTicketFee !== undefined && { lostTicketFee }),
    };

    const rules = existing
      ? await this.tenantPrisma.client.parkingRules.update({
          where: { organizationId: this.tenantPrisma.organizationId },
          data,
        })
      : await this.tenantPrisma.client.parkingRules.create({
          data: {
            organizationId: this.tenantPrisma.organizationId,
            ...data,
          },
        });

    return this.toParkingRulesResponse(rules);
  }

  private async assertLiveRatePlan(id: string): Promise<void> {
    const plan = await this.tenantPrisma.client.ratePlan.findFirst({
      where: { id },
      select: { id: true, isArchived: true },
    });
    if (!plan) throw new BadRequestException('Rate plan not found');
    if (plan.isArchived) {
      throw new BadRequestException('Pick a live rate plan for the gate default');
    }
  }

  private toParkingRulesResponse(rules: {
    id: string;
    graceMinutes: number;
    roundingMode: ParkingRoundingMode;
    defaultTransientRatePlanId: string | null;
    lostTicketFee: Prisma.Decimal | null;
    createdAt: Date;
    updatedAt: Date;
  }): ParkingRulesResponse {
    return {
      id: rules.id,
      graceMinutes: rules.graceMinutes,
      roundingMode: rules.roundingMode,
      defaultTransientRatePlanId: rules.defaultTransientRatePlanId,
      lostTicketFee: rules.lostTicketFee === null ? null : rules.lostTicketFee.toFixed(2),
      createdAt: rules.createdAt,
      updatedAt: rules.updatedAt,
    };
  }
}
