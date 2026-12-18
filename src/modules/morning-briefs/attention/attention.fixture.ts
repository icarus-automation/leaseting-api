import { buildPropertyAttention } from './attention-items';
import type { AttentionFacts, AttentionItem, AttentionLinkType, PropertyAttention } from './attention.types';

const LINK_TYPE: Record<AttentionFacts['kind'], AttentionLinkType> = {
  overdue_bill: 'bill',
  bill_due_soon: 'bill',
  payment_review: 'payment_submission',
  work_order: 'work_order',
  lease_ending: 'lease',
  parking_shift: 'parking_shift',
  bill_cancelled: 'bill',
};

export const overdueRent = (id: string, daysOverdue: number, balance = '18000.00'): AttentionFacts => ({
  kind: 'overdue_bill',
  billLabel: 'Rent',
  unitNo: '4B',
  residentName: 'Maria Santos',
  balance,
  dueDate: '2026-11-22',
  daysOverdue,
});

export const cancelledParkingMonth = (daysAgo = 0): AttentionFacts => ({
  kind: 'bill_cancelled',
  billLabel: 'Parking pass ABC 123',
  unitNo: '4B',
  residentName: 'Maria Santos',
  amount: '1500.00',
  dueDate: '2026-12-10',
  cancelledOn: '2026-12-04',
  daysAgo,
  reason: 'Auto-renew was turned off before this month was due.',
  cancelledBy: 'Parking pass billing',
});

/** An attention item for tests, titled the way the query titles it. */
export function attentionItem(id: string, facts: AttentionFacts): AttentionItem {
  const type = LINK_TYPE[facts.kind];
  return {
    key: `${type}:${id}`,
    kind: facts.kind,
    propertyId: 'prop-1',
    priority: 0,
    title: 'unitNo' in facts ? `Item ${id} · Unit ${facts.unitNo}` : `Item ${id}`,
    link: { type, id },
    facts,
  };
}

export function attentionReport(items: AttentionItem[], vacancy = { vacant: 2, total: 20 }): PropertyAttention {
  return buildPropertyAttention({
    property: { id: 'prop-1', name: 'Brickstone Residences' },
    date: '2026-12-04',
    items,
    vacancy,
  });
}
