import { ParkingRoundingMode, Prisma } from '@prisma/client';

import { pickDefaultTransientRatePlan } from '../../common/utils/rate-plan-order.util';
import { DEFAULT_RATE_PLANS } from './rate-plan.defaults';
import { DEFAULT_VEHICLE_TYPE_NAMES } from '../vehicle-types/vehicle-type.defaults';

/**
 * Idempotent starter parking catalogue: vehicle types, rate plans (with
 * per-type amounts), and org parking rules. Safe to call on an org that
 * already has some or all of these rows (unique names / unique plan+type
 * amounts skip; existing rules are left alone).
 */
export async function seedOrgParkingCatalog(
  tx: Prisma.TransactionClient,
  organizationId: string,
  createdAt?: Date,
): Promise<void> {
  const stamped = createdAt ? { createdAt } : {};

  await tx.vehicleType.createMany({
    data: DEFAULT_VEHICLE_TYPE_NAMES.map((name) => ({
      organizationId,
      name,
      ...stamped,
    })),
    skipDuplicates: true,
  });

  const vehicleTypes = await tx.vehicleType.findMany({
    where: { organizationId, name: { in: [...DEFAULT_VEHICLE_TYPE_NAMES] } },
  });
  const vehicleTypeIdByName = new Map(vehicleTypes.map((type) => [type.name, type.id]));

  await tx.ratePlan.createMany({
    data: DEFAULT_RATE_PLANS.map((plan) => ({
      organizationId,
      name: plan.name,
      billingBasis: plan.billingBasis,
      increment: plan.increment,
      ...stamped,
    })),
    skipDuplicates: true,
  });

  const ratePlans = await tx.ratePlan.findMany({
    where: { organizationId, name: { in: DEFAULT_RATE_PLANS.map((plan) => plan.name) } },
  });
  const ratePlanIdByName = new Map(ratePlans.map((plan) => [plan.name, plan.id]));

  const amounts: Prisma.RatePlanAmountCreateManyInput[] = [];
  for (const plan of DEFAULT_RATE_PLANS) {
    const ratePlanId = ratePlanIdByName.get(plan.name);
    if (!ratePlanId) continue;
    for (const typeName of DEFAULT_VEHICLE_TYPE_NAMES) {
      const vehicleTypeId = vehicleTypeIdByName.get(typeName);
      if (!vehicleTypeId) continue;
      amounts.push({
        organizationId,
        ratePlanId,
        vehicleTypeId,
        amount: plan.amounts[typeName],
        ...stamped,
      });
    }
  }

  if (amounts.length > 0) {
    await tx.ratePlanAmount.createMany({ data: amounts, skipDuplicates: true });
  }

  const existingRules = await tx.parkingRules.findUnique({
    where: { organizationId },
    select: { id: true },
  });
  if (existingRules) return;

  const allPlans = await tx.ratePlan.findMany({ where: { organizationId } });
  const defaultPlan = pickDefaultTransientRatePlan(allPlans);

  await tx.parkingRules.create({
    data: {
      organizationId,
      graceMinutes: 0,
      roundingMode: ParkingRoundingMode.CEIL,
      defaultTransientRatePlanId: defaultPlan?.id ?? null,
      ...stamped,
    },
  });
}
