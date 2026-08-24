/**
 * Pure arithmetic over a tenant's payment record.
 *
 * Deliberately free of Prisma, Nest and any model call. What a manager does
 * with a risk badge — chase harder, decline a renewal, hold a deposit — is a
 * decision about a real person, so the number behind it has to be reproducible,
 * inspectable and the same today as it was yesterday on the same inputs. A
 * language model is the wrong instrument for that, and is used here only to
 * write the sentence that explains a band this file has already decided.
 */

/** One rent charge and what happened to it. */
export interface RentEvent {
  dueDate: Date;
  /** When the last payment covering it landed; null while it is still open. */
  settledOn: Date | null;
}

/** One utility reading period, for the abandonment signal. */
export interface ConsumptionEvent {
  periodStart: Date;
  /** Units consumed — kWh or cubic metres, whichever the bill measures. */
  consumption: number;
}

export interface PaymentSignals {
  /**
   * Days late per rent charge, oldest first. Positive is late; negative means
   * it was settled before it fell due.
   *
   * An open bill that is already past due counts as late by however long it
   * has been open, so a tenant who has simply stopped paying registers as
   * worsening rather than dropping out of the series.
   *
   * An open bill that is *not yet* due is left out entirely. Rent is raised
   * about a week ahead of its due date, so there is almost always one of these
   * sitting on the ledger — and scoring it as "paid early" by however many
   * days remain would drop a large negative number on the end of the series
   * every month, flattening exactly the upward trend this is looking for.
   */
  latenessDays: number[];
  /** Mean of the above, or null when there is nothing to average. */
  averageLatenessDays: number | null;
  /** The most recent charge's lateness, which is what "now" looks like. */
  latestLatenessDays: number | null;
  /**
   * Extra days of lateness added per charge, from a least-squares fit.
   *
   * This is the "5th → 12th → 22nd" signal expressed as a number: a positive
   * slope means each month is later than the last. Null below
   * {@link MIN_EVENTS_FOR_TREND} charges, because two points make a line
   * through anything.
   */
  driftDaysPerPeriod: number | null;
  /** How many charges the figures above were computed from. */
  sampleSize: number;
}

export interface ConsumptionSignals {
  /** Most recent period's consumption, null when nothing was metered. */
  latest: number | null;
  /** Mean of the periods before the recent window. */
  baseline: number | null;
  /**
   * How far the recent window sits below that baseline, 0–1.
   *
   * Null when there is no baseline to fall from. This is the earliest usable
   * sign that a unit has been left: metered consumption collapses weeks before
   * anyone stops answering the phone.
   */
  dropRatio: number | null;
  /** Consecutive recent periods at or near zero. */
  quietPeriods: number;
}

/** Two points make a line through anything; three is the shortest real trend. */
export const MIN_EVENTS_FOR_TREND = 3;
/** Periods treated as "recent" when judging a consumption collapse. */
export const RECENT_CONSUMPTION_PERIODS = 2;
/** Below this share of baseline, a period counts as quiet. */
const QUIET_THRESHOLD = 0.15;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

/**
 * How late each rent charge was, and which way the trend is running.
 *
 * `asOf` rather than `new Date()` so the same inputs give the same answer in a
 * test, in the nightly sweep and in a request served a second later.
 */
export function readPaymentSignals(events: RentEvent[], asOf: Date): PaymentSignals {
  const latenessDays = [...events]
    .sort((left, right) => left.dueDate.getTime() - right.dueDate.getTime())
    // See latenessDays: a bill nobody has had the chance to pay late yet says
    // nothing about how this tenant pays.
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

/**
 * Least-squares slope over evenly spaced points.
 *
 * The x axis is the charge's position in the series, not its date: rent falls
 * due monthly, and treating a skipped month as a wider gap would flatten
 * exactly the pattern this is looking for.
 */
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

/**
 * Whether metered consumption has fallen away.
 *
 * The comparison is a recent window against everything before it rather than
 * last period against the one before, because a single low month is normal —
 * a holiday, a reading taken early — and acting on it would flag half a
 * portfolio every December.
 */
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
    // Clamped at zero: consumption above baseline is not a negative drop, it is
    // no drop, and letting it go negative would make the figure read as growth.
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

/** Two decimals is well past the precision any of these inputs carry. */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}
