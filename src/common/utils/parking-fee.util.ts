import { ParkingBillingBasis, ParkingRoundingMode } from '@prisma/client';

import { ratePlanIncrementMinutes } from './rate-plan-increment.util';
import {
  OVERTIME_INCREMENT_MINUTES,
  splitStayByWindow,
} from './parking-window.util';

export interface ParkingFeeAmount {
  vehicleTypeId: string;
  amount: string | number;
}

export interface ParkingFeeDurationTier {
  incrementCount: number;
  amounts: ParkingFeeAmount[];
}

/**
 * Rate-plan shape the future terminal needs. Catalog returns this; fee math
 * lives here so Settings and the handheld share one formula.
 */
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

/**
 * Opening bands are flat: any occupancy of a band adds that band's amount
 * once. Leftover increments after the last band use the succeeding price.
 * Missing succeeding price → type is not sold (null).
 */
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
 * Gate fee for one stay. Not computed by catalog (no stay yet) — this is the
 * contract the terminal will call:
 *
 * 1. Floor elapsed time to whole minutes. Stay ≤ grace → ₱0.
 * 2. Billable interval starts `graceMinutes` after entry.
 * 3. If the plan has a clock window (Manila wall-clock, may span midnight):
 *    split billable minutes into in-window vs outside.
 * 4. In-window (or the whole stay if no window): snap onto the plan increment
 *    with roundingMode; consume opening tiers (flat per band); leftover units
 *    × succeeding `amounts[vehicleType]`.
 * 5. Outside the window: snap onto 60 minutes with the same roundingMode;
 *    units × `overtimeAmounts[vehicleType]` (₱/hour, not the plan increment).
 * 6. fee = in-window duration + overtime. Missing succeeding amount → null
 *    (type not sold). `lostTicketFee` is unused in v1 — plate fallback uses
 *    this same duration fee.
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

  const overtimeRate = amountMap(args.plan.overtimeAmounts).get(args.vehicleTypeId) ?? 0;
  const overtimeHours = snapUnits(
    split.outWindowMinutes,
    OVERTIME_INCREMENT_MINUTES,
    args.rules.roundingMode,
  );
  return inFee + overtimeHours * overtimeRate;
}
