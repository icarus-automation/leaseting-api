import { formatPeso } from '../../kit/query/grid-query.types';
import { DUE_SOON_DAYS } from './attention.query';
import type { AttentionCounts, AttentionFacts, AttentionKind } from './attention.types';

/**
 * Plain wording built only from the query's facts. It is what the brief shows
 * when Kit's call fails or its text states something the facts do not, and
 * what Ask Kit says for urgent questions, so both always read the same.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function peso(amount: string): string {
  return formatPeso(Math.abs(Number(amount)));
}

/** "Dec 20" for a yyyy-mm-dd date. */
export function shortDate(iso: string): string {
  const [, month, day] = iso.split('-').map(Number);
  return `${MONTHS[month - 1]} ${day}`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function daysAgo(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/** "₱250 short of expected cash", "₱120 over expected cash". */
function differenceFrom(amount: string, reference: string): string {
  return `${peso(amount)} ${Number(amount) < 0 ? 'short of' : 'over'} ${reference}`;
}

/** One sentence on why the item needs attention today. */
export function templateWhy(facts: AttentionFacts): string {
  switch (facts.kind) {
    case 'overdue_bill':
      return `${peso(facts.balance)} is ${plural(facts.daysOverdue, 'day')} past due.`;
    case 'bill_due_soon':
      return `${peso(facts.balance)} is due ${dueWhen(facts.daysUntilDue, facts.dueDate)}.`;
    case 'payment_review':
      return `${peso(facts.amount)} sent ${daysAgo(facts.daysWaiting)}, waiting for review.`;
    case 'work_order':
      return workOrderWhy(facts);
    case 'lease_ending':
      return leaseWhy(facts.daysLeft, facts.endDate);
    case 'parking_shift':
      return shiftWhy(facts);
    case 'bill_cancelled':
      return cancelledWhy(facts);
  }
}

/** The longest stretch of a cancellation reason the plain sentence repeats. */
const REASON_CHARS = 120;

function cancelledWhy(facts: Extract<AttentionFacts, { kind: 'bill_cancelled' }>): string {
  const reason = facts.reason.length > REASON_CHARS ? `${facts.reason.slice(0, REASON_CHARS - 1).trimEnd()}…` : facts.reason;
  return `${peso(facts.amount)} due ${shortDate(facts.dueDate)}, cancelled ${daysAgo(facts.daysAgo)} by ${facts.cancelledBy}. Reason: ${reason}`;
}

function dueWhen(daysUntilDue: number, dueDate: string): string {
  if (daysUntilDue === 0) return 'today';
  if (daysUntilDue === 1) return 'tomorrow';
  return `${shortDate(dueDate)}, in ${daysUntilDue} days`;
}

function workOrderWhy(facts: Extract<AttentionFacts, { kind: 'work_order' }>): string {
  switch (facts.reason) {
    case 'reopened':
      return 'The tenant reopened it after it was marked fixed.';
    case 'not_started':
      return `Open ${plural(facts.days, 'day')} and not started yet.`;
    case 'in_progress_long':
      return `In progress for ${plural(facts.days, 'day')}.`;
  }
}

function leaseWhy(daysLeft: number, endDate: string): string {
  if (daysLeft === 0) return 'The lease ends today.';
  if (daysLeft === 1) return 'The lease ends tomorrow.';
  return `The lease ends ${shortDate(endDate)}, in ${daysLeft} days.`;
}

function shiftWhy(facts: Extract<AttentionFacts, { kind: 'parking_shift' }>): string {
  const received = facts.receivedVariance !== null && Number(facts.receivedVariance) !== 0 ? facts.receivedVariance : null;
  const declared = facts.variance !== null && Number(facts.variance) !== 0 ? facts.variance : null;
  if (!facts.verified) {
    return declared
      ? `Declared ${differenceFrom(declared, 'expected cash')}, not verified yet.`
      : 'Closed and not verified yet.';
  }
  if (received) return `Verified count came in ${differenceFrom(received, 'what was declared')}.`;
  return declared ? `Verified, but declared ${differenceFrom(declared, 'expected cash')}.` : 'Verified.';
}

/** The parts a headline may name, most pressing first. */
function headlineParts(counts: AttentionCounts): { count: number; text: string }[] {
  return [
    { count: counts.overdueBills, text: plural(counts.overdueBills, 'overdue bill') },
    { count: counts.paymentReviews, text: `${plural(counts.paymentReviews, 'payment')} to review` },
    { count: counts.workOrders, text: plural(counts.workOrders, 'work order') },
    { count: counts.parkingShifts, text: `${plural(counts.parkingShifts, 'parking shift')} to check` },
    { count: counts.dueSoonBills, text: `${plural(counts.dueSoonBills, 'bill')} due soon` },
    { count: counts.leasesEnding, text: `${plural(counts.leasesEnding, 'lease')} ending soon` },
    { count: counts.cancelledBills ?? 0, text: plural(counts.cancelledBills ?? 0, 'recent bill cancellation') },
  ].filter((part) => part.count > 0);
}

/** One sentence, every number taken from the counts. */
export function templateHeadline(propertyName: string, counts: AttentionCounts): string {
  const parts = headlineParts(counts);
  if (parts.length === 0) return `Nothing needs your attention at ${propertyName} today.`;

  const named = parts.length > 3 ? parts.slice(0, 2) : parts;
  const rest = parts.slice(named.length).reduce((total, part) => total + part.count, 0);
  const phrases = [...named.map((part) => part.text), ...(rest > 0 ? [plural(rest, 'other item')] : [])];
  const single = phrases.length === 1 && parts[0].count === 1;
  return `${joinPhrases(phrases)} ${single ? 'needs' : 'need'} your attention today.`;
}

function joinPhrases(phrases: string[]): string {
  const sentence = phrases.length === 1 ? phrases[0] : `${phrases.slice(0, -1).join(', ')} and ${phrases.at(-1)}`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

const OVERFLOW_NOUN: Record<AttentionKind, [string, string]> = {
  overdue_bill: ['overdue bill', 'overdue bills'],
  bill_due_soon: [`bill due in the next ${DUE_SOON_DAYS} days`, `bills due in the next ${DUE_SOON_DAYS} days`],
  payment_review: ['payment to review', 'payments to review'],
  work_order: ['work order', 'work orders'],
  lease_ending: ['lease ending soon', 'leases ending soon'],
  parking_shift: ['parking shift', 'parking shifts'],
  bill_cancelled: ['recent bill cancellation', 'recent bill cancellations'],
};

/** "3 more overdue bills" */
export function overflowLabel(kind: AttentionKind, count: number): string {
  const [one, many] = OVERFLOW_NOUN[kind];
  return `${count} more ${count === 1 ? one : many}`;
}
