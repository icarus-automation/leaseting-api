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

/**
 * Billable minutes as whole increments. Any billable time is at least one increment, so
 * NEAREST never rounds a stay down to nothing: a plan billed every 7 days would otherwise
 * price every stay under 3.5 days at zero, whatever its unit and interval count.
 */
export function snapUnits(
  minutes: number,
  incrementMinutes: number,
  roundingMode: ParkingRoundingMode,
): number {
  if (minutes <= 0 || incrementMinutes <= 0) return 0;
  const raw = minutes / incrementMinutes;
  const units = roundingMode === ParkingRoundingMode.CEIL ? Math.ceil(raw) : Math.round(raw);
  return Math.max(1, units);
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

/**
 * What the stay costs under one plan, or null when the plan cannot price it for this
 * vehicle type: no price for the type, or time outside the plan's window and no overtime
 * price for the type. Null means the plan does not apply, never that the stay is free.
 */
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

  const overtimeHours = snapUnits(
    split.outWindowMinutes,
    OVERTIME_INCREMENT_MINUTES,
    args.rules.roundingMode,
  );
  if (overtimeHours === 0) return inFee;
  const overtimeRate = amountMap(args.plan.overtimeAmounts).get(args.vehicleTypeId);
  if (overtimeRate === undefined) return null;
  return inFee + overtimeHours * overtimeRate;
}
