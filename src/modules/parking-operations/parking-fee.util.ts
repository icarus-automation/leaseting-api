import { ParkingBillingBasis, ParkingRoundingMode } from '@prisma/client';

import { ratePlanIncrementMinutes } from '../rate-plans/rate-plan-increment.util';
import {
  OVERTIME_INCREMENT_MINUTES,
  splitStayByWindow,
} from '../rate-plans/parking-window.util';

export interface ParkingFeeAmount {
  vehicleTypeId: string;
  amount: string | number;
}

export interface ParkingFeeDurationTier {
  incrementCount: number;
  amounts: ParkingFeeAmount[];
}

export interface ParkingFeePlan {
  billingBasis: ParkingBillingBasis;
  increment: number;
  amounts: ParkingFeeAmount[];
  durationTiers: ParkingFeeDurationTier[];
  windowStartMinute: number | null;
  windowEndMinute: number | null;
  overtimeAmounts: ParkingFeeAmount[];
}

export interface ParkingFeeRules {
  graceMinutes: number;
  roundingMode: ParkingRoundingMode;
}

function amountMap(rows: ParkingFeeAmount[]): Map<string, number> {
  return new Map(rows.map((row) => [row.vehicleTypeId, Number(row.amount)]));
}

export function snapUnits(
  minutes: number,
  incrementMinutes: number,
  roundingMode: ParkingRoundingMode,
): number {
  if (minutes <= 0 || incrementMinutes <= 0) return 0;
  const raw = minutes / incrementMinutes;
  if (roundingMode === ParkingRoundingMode.CEIL) return Math.ceil(raw);
  return Math.round(raw);
}

export function durationFee(
  minutes: number,
  plan: ParkingFeePlan,
  vehicleTypeId: string,
  roundingMode: ParkingRoundingMode,
): number | null {
  const succeeding = amountMap(plan.amounts).get(vehicleTypeId);
  if (succeeding === undefined) return null;

  const incrementMinutes = ratePlanIncrementMinutes(plan.billingBasis, plan.increment);
  const units = snapUnits(minutes, incrementMinutes, roundingMode);
  if (units === 0) return 0;

  let remaining = units;
  let fee = 0;
  for (const tier of plan.durationTiers) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, tier.incrementCount);
    if (take > 0) {
      fee += amountMap(tier.amounts).get(vehicleTypeId) ?? 0;
      remaining -= take;
    }
  }
  return fee + remaining * succeeding;
}

export function computeParkingFee(args: {
  entryAt: Date;
  exitAt: Date;
  vehicleTypeId: string;
  plan: ParkingFeePlan;
  rules: ParkingFeeRules;
}): number | null {
  const stayMinutes = Math.floor((args.exitAt.getTime() - args.entryAt.getTime()) / 60_000);
  if (stayMinutes <= args.rules.graceMinutes) return 0;

  const billableStart = new Date(args.entryAt.getTime() + args.rules.graceMinutes * 60_000);
  const hasWindow =
    args.plan.windowStartMinute !== null && args.plan.windowEndMinute !== null;

  if (!hasWindow) {
    const billableMinutes = Math.floor(
      (args.exitAt.getTime() - billableStart.getTime()) / 60_000,
    );
    return durationFee(billableMinutes, args.plan, args.vehicleTypeId, args.rules.roundingMode);
  }

  const split = splitStayByWindow(
    billableStart,
    args.exitAt,
    args.plan.windowStartMinute as number,
    args.plan.windowEndMinute as number,
  );
  const inFee = durationFee(
    split.inWindowMinutes,
    args.plan,
    args.vehicleTypeId,
    args.rules.roundingMode,
  );
  if (inFee === null) return null;

  const overtimeRate = amountMap(args.plan.overtimeAmounts).get(args.vehicleTypeId) ?? 0;
  const overtimeHours = snapUnits(
    split.outWindowMinutes,
    OVERTIME_INCREMENT_MINUTES,
    args.rules.roundingMode,
  );
  return inFee + overtimeHours * overtimeRate;
}
