import { Prisma } from '@prisma/client';

import type {
  AttentionCounts,
  AttentionFacts,
  AttentionItem,
  AttentionKind,
  AttentionOverflow,
  PropertyAttention,
} from './attention.types';

/** The list stays quick to scan: past this many of one kind, the rest is a count with a link. */
export const MAX_ITEMS_PER_KIND = 5;

/** Within a band, a sort key below this keeps bands apart. */
const BAND = 100_000;

/**
 * Most pressing first: cash that did not match, money already late, a fix the
 * tenant says failed, payments waiting on a reviewer, stalled work, money due
 * in the next days, a shift to verify, leases ending, then bills cancelled
 * lately, which only need a look.
 */
function band(facts: AttentionFacts): number {
  switch (facts.kind) {
    case 'parking_shift':
      return hasShiftVariance(facts) ? 1 : 7;
    case 'overdue_bill':
      return 2;
    case 'work_order':
      return facts.reason === 'reopened' ? 3 : 5;
    case 'payment_review':
      return 4;
    case 'bill_due_soon':
      return 6;
    case 'lease_ending':
      return 8;
    case 'bill_cancelled':
      return 9;
  }
}

/** Order inside a band: oldest or soonest first. */
function sortKey(facts: AttentionFacts): number {
  switch (facts.kind) {
    case 'overdue_bill':
      return BAND - 1 - Math.min(facts.daysOverdue, BAND - 1);
    case 'bill_due_soon':
      return facts.daysUntilDue;
    case 'payment_review':
      return BAND - 1 - Math.min(facts.daysWaiting, BAND - 1);
    case 'work_order':
      return BAND - 1 - Math.min(facts.days, BAND - 1);
    case 'lease_ending':
      return facts.daysLeft;
    case 'parking_shift':
      return 0;
    case 'bill_cancelled':
      return facts.daysAgo;
  }
}

export function priorityOf(facts: AttentionFacts): number {
  return band(facts) * BAND + sortKey(facts);
}

export function hasShiftVariance(facts: Extract<AttentionFacts, { kind: 'parking_shift' }>): boolean {
  return [facts.variance, facts.receivedVariance].some((value) => value !== null && Number(value) !== 0);
}

/** Sorted, capped per kind, and counted. Counts always cover every item, listed or not. */
export function buildPropertyAttention(input: {
  property: { id: string; name: string };
  date: string;
  items: AttentionItem[];
  vacancy: { vacant: number; total: number };
}): PropertyAttention {
  const ranked = input.items
    .map((item) => ({ ...item, priority: priorityOf(item.facts) }))
    .sort((a, b) => a.priority - b.priority || a.title.localeCompare(b.title));

  const shownPerKind = new Map<AttentionKind, number>();
  const items: AttentionItem[] = [];
  const hidden = new Map<AttentionKind, number>();
  for (const item of ranked) {
    const shown = shownPerKind.get(item.kind) ?? 0;
    if (shown < MAX_ITEMS_PER_KIND) {
      shownPerKind.set(item.kind, shown + 1);
      items.push(item);
    } else {
      hidden.set(item.kind, (hidden.get(item.kind) ?? 0) + 1);
    }
  }
  const overflow: AttentionOverflow[] = [...hidden].map(([kind, count]) => ({ kind, count }));

  return {
    propertyId: input.property.id,
    propertyName: input.property.name,
    date: input.date,
    counts: countItems(ranked, input.vacancy),
    items,
    keys: ranked.map((item) => item.key),
    overflow,
  };
}

function countItems(items: AttentionItem[], vacancy: { vacant: number; total: number }): AttentionCounts {
  const overdue = items.flatMap((item) => (item.facts.kind === 'overdue_bill' ? [item.facts.balance] : []));
  const dueSoon = items.flatMap((item) => (item.facts.kind === 'bill_due_soon' ? [item.facts.balance] : []));
  const ofKind = (kind: AttentionKind) => items.filter((item) => item.kind === kind).length;
  return {
    overdueBills: overdue.length,
    overdueAmount: sum(overdue),
    dueSoonBills: dueSoon.length,
    dueSoonAmount: sum(dueSoon),
    paymentReviews: ofKind('payment_review'),
    workOrders: ofKind('work_order'),
    leasesEnding: ofKind('lease_ending'),
    parkingShifts: ofKind('parking_shift'),
    cancelledBills: ofKind('bill_cancelled'),
    vacantUnits: vacancy.vacant,
    totalUnits: vacancy.total,
  };
}

function sum(amounts: string[]): string {
  return amounts.reduce((total, amount) => total.plus(amount), new Prisma.Decimal(0)).toFixed(2);
}

/** Every item on the list, counted ones included: the number a brief's headline may state. */
export function attentionTotal(counts: AttentionCounts): number {
  return (
    counts.overdueBills +
    counts.dueSoonBills +
    counts.paymentReviews +
    counts.workOrders +
    counts.leasesEnding +
    counts.parkingShifts +
    (counts.cancelledBills ?? 0)
  );
}
