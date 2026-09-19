import { ConsumptionSignals, MIN_EVENTS_FOR_TREND, PaymentSignals } from './payment-behaviour.util';

export type PaymentBand = 'STABLE' | 'PAYMENT_DRIFT' | 'HIGH_DEFAULT_RISK' | 'INSUFFICIENT_DATA';

export type RetentionBand = 'LIKELY_RENEW' | 'UNCERTAIN' | 'LIKELY_LEAVE';

const DEFAULT_RISK_DAYS_OVERDUE = 30;
const DEFAULT_RISK_RENT_MULTIPLE = 2;
const DRIFT_SLOPE_DAYS = 3;
const DRIFT_LATENESS_DAYS = 7;
const ABANDONMENT_DROP_RATIO = 0.8;

export const RENEWAL_WINDOW_DAYS = 120;

export interface PaymentBandInput {
  signals: PaymentSignals;
  maxDaysOverdue: number;
  outstandingBalance: number;
  monthlyRent: number;
}

export interface BandedPayment {
  band: PaymentBand;
  reason: string;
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

function looksAbandoned(consumption: ConsumptionSignals, outstandingBalance: number): boolean {
  if (outstandingBalance <= 0) return false;
  if (consumption.dropRatio === null) return false;
  return consumption.dropRatio >= ABANDONMENT_DROP_RATIO && consumption.quietPeriods >= 2;
}

export interface RetentionInput {
  daysToLeaseEnd: number;
  paymentBand: PaymentBand;
  priorLeaseCount: number;
  tenureMonths: number;
  abandonmentWatch: boolean;
}

export interface BandedRetention {
  band: RetentionBand;
  reason: string;
  daysToLeaseEnd: number;
}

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

  return {
    ...base,
    band: 'UNCERTAIN',
    reason:
      input.tenureMonths >= 12
        ? 'First term, paid without incident. Worth asking early.'
        : 'Not enough history to call this one.',
  };
}
