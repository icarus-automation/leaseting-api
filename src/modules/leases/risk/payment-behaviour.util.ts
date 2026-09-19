
export interface RentEvent {
  dueDate: Date;
  settledOn: Date | null;
}

export interface ConsumptionEvent {
  periodStart: Date;
  consumption: number;
}

export interface PaymentSignals {
  latenessDays: number[];
  averageLatenessDays: number | null;
  latestLatenessDays: number | null;
  driftDaysPerPeriod: number | null;
  sampleSize: number;
}

export interface ConsumptionSignals {
  latest: number | null;
  baseline: number | null;
  dropRatio: number | null;
  quietPeriods: number;
}

export const MIN_EVENTS_FOR_TREND = 3;
export const RECENT_CONSUMPTION_PERIODS = 2;
const QUIET_THRESHOLD = 0.15;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

export function readPaymentSignals(events: RentEvent[], asOf: Date): PaymentSignals {
  const latenessDays = [...events]
    .sort((left, right) => left.dueDate.getTime() - right.dueDate.getTime())
    .filter((event) => event.settledOn !== null || event.dueDate <= asOf)
    .map((event) => daysBetween(event.dueDate, event.settledOn ?? asOf));

  if (latenessDays.length === 0) {
    return {
      latenessDays: [],
      averageLatenessDays: null,
      latestLatenessDays: null,
      driftDaysPerPeriod: null,
      sampleSize: 0,
    };
  }

  const total = latenessDays.reduce((sum, days) => sum + days, 0);

  return {
    latenessDays,
    averageLatenessDays: round(total / latenessDays.length),
    latestLatenessDays: latenessDays[latenessDays.length - 1],
    driftDaysPerPeriod: slopeOf(latenessDays),
    sampleSize: latenessDays.length,
  };
}

function slopeOf(values: number[]): number | null {
  if (values.length < MIN_EVENTS_FOR_TREND) return null;

  const count = values.length;
  const meanX = (count - 1) / 2;
  const meanY = values.reduce((sum, value) => sum + value, 0) / count;

  let covariance = 0;
  let variance = 0;
  for (let index = 0; index < count; index += 1) {
    const dx = index - meanX;
    covariance += dx * (values[index] - meanY);
    variance += dx * dx;
  }

  return variance === 0 ? null : round(covariance / variance);
}

export function readConsumptionSignals(events: ConsumptionEvent[]): ConsumptionSignals {
  const ordered = [...events].sort(
    (left, right) => left.periodStart.getTime() - right.periodStart.getTime(),
  );

  if (ordered.length === 0) {
    return { latest: null, baseline: null, dropRatio: null, quietPeriods: 0 };
  }

  const latest = ordered[ordered.length - 1].consumption;
  const recent = ordered.slice(-RECENT_CONSUMPTION_PERIODS);
  const earlier = ordered.slice(0, -RECENT_CONSUMPTION_PERIODS);

  if (earlier.length === 0) {
    return { latest, baseline: null, dropRatio: null, quietPeriods: 0 };
  }

  const baseline = earlier.reduce((sum, event) => sum + event.consumption, 0) / earlier.length;
  if (baseline <= 0) {
    return { latest, baseline: round(baseline), dropRatio: null, quietPeriods: 0 };
  }

  const recentMean = recent.reduce((sum, event) => sum + event.consumption, 0) / recent.length;
  const quietPeriods = countTrailingQuiet(ordered, baseline);

  return {
    latest,
    baseline: round(baseline),
    dropRatio: round(Math.max(0, 1 - recentMean / baseline)),
    quietPeriods,
  };
}

function countTrailingQuiet(ordered: ConsumptionEvent[], baseline: number): number {
  let quiet = 0;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    if (ordered[index].consumption > baseline * QUIET_THRESHOLD) break;
    quiet += 1;
  }
  return quiet;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
