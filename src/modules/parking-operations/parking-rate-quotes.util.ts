import { ParkingFeePlan, ParkingFeeRules, computeParkingFee } from './parking-fee.util';

/** A live rate plan, priced by the same engine as every exit. */
export interface QuotablePlan extends ParkingFeePlan {
  id: string;
  name: string;
}

/** What one stay costs under one plan. */
export interface PlanQuote {
  ratePlanId: string;
  ratePlanName: string;
  fee: number;
}

export interface RateChoice {
  /** The lowest fee among the plans that price the stay. */
  best: PlanQuote;
  /** The plan the exit charges: the attendant's pick, or the best rate. */
  chosen: PlanQuote;
  /** The attendant picked a plan that costs more than the best rate. A plan tied with it does not. */
  overridden: boolean;
  /** Every plan that prices the stay, lowest fee first. */
  quotes: PlanQuote[];
}

/** Whole centavos, so a float sum such as 0.1 + 0.2 cannot misorder two equal fees. */
const toCentavos = (fee: number): number => Math.round(fee * 100);

/**
 * The stay priced under every plan that can price it for this vehicle type, lowest fee
 * first. Nothing here knows a plan's name or interval: each fee comes from the fee engine,
 * and a plan the engine cannot price (no price for the type) is left out. `plans` arrive in
 * the rate board's order, and the stable sort keeps it for equal fees.
 */
export function quoteEveryPlan(args: {
  entryAt: Date;
  exitAt: Date;
  vehicleTypeId: string;
  plans: QuotablePlan[];
  rules: ParkingFeeRules;
}): PlanQuote[] {
  return args.plans
    .flatMap((plan) => {
      const fee = computeParkingFee({
        entryAt: args.entryAt,
        exitAt: args.exitAt,
        vehicleTypeId: args.vehicleTypeId,
        plan,
        rules: args.rules,
      });
      return fee === null ? [] : [{ ratePlanId: plan.id, ratePlanName: plan.name, fee }];
    })
    .sort((a, b) => toCentavos(a.fee) - toCentavos(b.fee));
}

/**
 * The best rate is the lowest fee, never the longest or largest plan. The exit charges the
 * plan the attendant picked when one is named and it prices the stay, and the best rate
 * otherwise. Null when no plan prices the stay, or the picked plan is not among the quotes:
 * the caller explains which.
 */
export function chooseRate(quotes: PlanQuote[], pickedPlanId?: string): RateChoice | null {
  const best = quotes[0];
  if (!best) return null;
  if (!pickedPlanId) return { best, chosen: best, overridden: false, quotes };

  const chosen = quotes.find((quote) => quote.ratePlanId === pickedPlanId);
  if (!chosen) return null;
  return { best, chosen, overridden: toCentavos(chosen.fee) > toCentavos(best.fee), quotes };
}
