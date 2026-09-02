import { ConsumptionSignals, MIN_EVENTS_FOR_TREND, PaymentSignals } from './payment-behaviour.util';

/**
 * How a tenant is paying. One band, chosen by thresholds, never by a model.
 *
 * `PAYMENT_DRIFT` is the band this feature exists for: a tenant who still pays
 * every month but later each time is invisible to an arrears report until the
 * month they miss entirely, and that is the month it stops being cheap to fix.
 */
export type PaymentBand = 'STABLE' | 'PAYMENT_DRIFT' | 'HIGH_DEFAULT_RISK' | 'INSUFFICIENT_DATA';

/**
 * Whether a lease looks likely to be renewed.
 *
 * Separate from {@link PaymentBand} because the two call for opposite actions.
 * A tenant heading for default should be chased; a good tenant heading for the
 * door should be kept. Collapsing them into one "risk" score means the second
 * group gets treated like the first, which is how a landlord loses the tenants
 * they most wanted to keep.
 */
export type RetentionBand = 'LIKELY_RENEW' | 'UNCERTAIN' | 'LIKELY_LEAVE';

/** Rent this far past due is a collections problem, not a late payment. */
const DEFAULT_RISK_DAYS_OVERDUE = 30;
/** Owing this many months of rent is the same finding by a different route. */
const DEFAULT_RISK_RENT_MULTIPLE = 2;
/** Extra days of lateness per month that count as a real slide. */
const DRIFT_SLOPE_DAYS = 3;
/** Drift only matters once the tenant is actually paying late. */
const DRIFT_LATENESS_DAYS = 7;
/** Consumption this far below baseline, for two periods, reads as empty. */
const ABANDONMENT_DROP_RATIO = 0.8;

/**
 * Retention is only assessed inside this window.
 *
 * Outside it there is nothing to say and nothing to do: the signals that
 * predict a renewal are mostly about the run-up to one, and a "likely to
 * leave" badge on a lease with eight months to run is a label a manager will
 * act on far too early. Kit's own lease warnings start at 60 days; this is
 * wider so a retention conversation can happen before the notice period.
 */
export const RENEWAL_WINDOW_DAYS = 120;

export interface PaymentBandInput {
  signals: PaymentSignals;
  /** Days past due on the oldest open bill; 0 when nothing is late. */
  maxDaysOverdue: number;
  outstandingBalance: number;
  monthlyRent: number;
}

/**
 * The band, plus the one-line reason it was chosen.
 *
 * The reason is generated here rather than in a prompt because it is the part
 * a manager checks the badge against. "Rent 34 days past due" is auditable;
 * "this tenant seems risky" is not, and a score nobody can check is a score
 * that gets either ignored or obeyed blindly.
 */
export interface BandedPayment {
  band: PaymentBand;
  reason: string;
  /**
   * True when metered consumption has collapsed while money is still owed.
   *
   * Carried alongside the band rather than inside it because it is a different
   * claim about a different thing: the unit looks empty. It is the earliest
   * signal in this file and the one worth acting on fastest.
   */
  abandonmentWatch: boolean;
}

export function bandPayment(
  input: PaymentBandInput,
  consumption: ConsumptionSignals,
): BandedPayment {
  const { signals, maxDaysOverdue, outstandingBalance, monthlyRent } = input;
  const abandonmentWatch = looksAbandoned(consumption, outstandingBalance);

  if (maxDaysOverdue >= DEFAULT_RISK_DAYS_OVERDUE) {
    return {
      band: 'HIGH_DEFAULT_RISK',
      reason: `Rent ${maxDaysOverdue} days past due.`,
      abandonmentWatch,
    };
  }

  if (monthlyRent > 0 && outstandingBalance >= monthlyRent * DEFAULT_RISK_RENT_MULTIPLE) {
    const months = Math.floor(outstandingBalance / monthlyRent);
    return {
      band: 'HIGH_DEFAULT_RISK',
      reason: `Owes ${months} months of rent.`,
      abandonmentWatch,
    };
  }

  if (signals.sampleSize < MIN_EVENTS_FOR_TREND) {
    return {
      band: 'INSUFFICIENT_DATA',
      reason:
        signals.sampleSize === 0
          ? 'No rent charges on record yet.'
          : `Only ${signals.sampleSize} rent charges so far, which is not enough to read a pattern.`,
      abandonmentWatch,
    };
  }

  const drift = signals.driftDaysPerPeriod ?? 0;
  const latest = signals.latestLatenessDays ?? 0;
  if (drift >= DRIFT_SLOPE_DAYS && latest >= DRIFT_LATENESS_DAYS) {
    return {
      band: 'PAYMENT_DRIFT',
      reason: `Paying about ${Math.round(drift)} days later each month; last rent was ${latest} days late.`,
      abandonmentWatch,
    };
  }

  return {
    band: 'STABLE',
    reason:
      latest <= 0
        ? 'Pays on or before the due date.'
        : `Pays within ${Math.max(1, Math.round(signals.averageLatenessDays ?? latest))} days of the due date.`,
    abandonmentWatch,
  };
}

/**
 * A unit that has gone quiet while money is still owed.
 *
 * Both halves are required. Consumption alone falls for innocent reasons — a
 * tenant travelling, a meter read late — and a balance alone is just arrears.
 * Together they say the tenant has most likely already gone, weeks before the
 * payment record would show it.
 */
function looksAbandoned(consumption: ConsumptionSignals, outstandingBalance: number): boolean {
  if (outstandingBalance <= 0) return false;
  if (consumption.dropRatio === null) return false;
  return consumption.dropRatio >= ABANDONMENT_DROP_RATIO && consumption.quietPeriods >= 2;
}

export interface RetentionInput {
  daysToLeaseEnd: number;
  paymentBand: PaymentBand;
  /** Prior leases this tenant has already seen out — a renewal is a habit. */
  priorLeaseCount: number;
  /** Whole months on the current lease so far. */
  tenureMonths: number;
  abandonmentWatch: boolean;
}

export interface BandedRetention {
  band: RetentionBand;
  reason: string;
  daysToLeaseEnd: number;
}

/**
 * Whether this lease looks like it will be renewed.
 *
 * Returns null outside the renewal window — see {@link RENEWAL_WINDOW_DAYS}.
 * The signals here are thin by design: work orders and parking are not built
 * yet, so complaint volume and amenity use cannot be read. What is left —
 * renewal history, tenure, how they pay, and whether the unit has gone quiet —
 * is enough to sort a renewal list, and not enough to pretend to more.
 */
export function bandRetention(input: RetentionInput): BandedRetention | null {
  if (input.daysToLeaseEnd < 0 || input.daysToLeaseEnd > RENEWAL_WINDOW_DAYS) return null;

  const base = { daysToLeaseEnd: input.daysToLeaseEnd };

  if (input.abandonmentWatch) {
    return { ...base, band: 'LIKELY_LEAVE', reason: 'Unit looks unoccupied and rent is owed.' };
  }

  if (input.paymentBand === 'HIGH_DEFAULT_RISK') {
    return {
      ...base,
      band: 'LIKELY_LEAVE',
      reason: 'Significant arrears going into the renewal window.',
    };
  }

  if (input.priorLeaseCount > 0 && input.paymentBand === 'STABLE') {
    return {
      ...base,
      band: 'LIKELY_RENEW',
      reason: `Renewed ${input.priorLeaseCount} time${input.priorLeaseCount === 1 ? '' : 's'} already and pays on time.`,
    };
  }

  if (input.paymentBand === 'PAYMENT_DRIFT') {
    return { ...base, band: 'UNCERTAIN', reason: 'Payments have been slipping this term.' };
  }

  // A first term still running to its end with nothing wrong is the ordinary
  // case, and the honest answer is that we do not know yet.
  return {
    ...base,
    band: 'UNCERTAIN',
    reason:
      input.tenureMonths >= 12
        ? 'First term, paid without incident. Worth asking early.'
        : 'Not enough history to call this one.',
  };
}
