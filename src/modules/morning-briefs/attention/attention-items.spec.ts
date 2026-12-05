import { MAX_ITEMS_PER_KIND, attentionTotal } from './attention-items';
import { attentionItem, attentionReport, overdueRent } from './attention.fixture';

describe('buildPropertyAttention', () => {
  it('puts a cash mismatch first, then late money, a reopened fix, reviews, stalled work, money due soon, a shift to verify and leases', () => {
    const report = attentionReport([
      attentionItem('lease', { kind: 'lease_ending', unitNo: '1', residentName: 'A', endDate: '2026-12-20', daysLeft: 16 }),
      attentionItem('soon', {
        kind: 'bill_due_soon',
        billLabel: 'Rent',
        unitNo: '1',
        residentName: 'A',
        balance: '100.00',
        dueDate: '2026-12-05',
        daysUntilDue: 1,
      }),
      attentionItem('unverified', {
        kind: 'parking_shift',
        terminalName: 'Gate',
        attendantName: 'Jun',
        verified: false,
        variance: '0.00',
        receivedVariance: null,
      }),
      attentionItem('stalled', { kind: 'work_order', requestTitle: 'Lock', unitNo: '1', residentName: 'A', reason: 'not_started', days: 4 }),
      attentionItem('review', {
        kind: 'payment_review',
        billLabel: 'Rent',
        unitNo: '1',
        residentName: 'A',
        amount: '100.00',
        paidOn: '2026-12-03',
        daysWaiting: 1,
      }),
      attentionItem('reopened', { kind: 'work_order', requestTitle: 'Leak', unitNo: '1', residentName: 'A', reason: 'reopened', days: 1 }),
      attentionItem('late', overdueRent('late', 5)),
      attentionItem('short', {
        kind: 'parking_shift',
        terminalName: 'Gate 2',
        attendantName: 'Ana',
        verified: true,
        variance: '0.00',
        receivedVariance: '-250.00',
      }),
    ]);

    expect(report.items.map((item) => item.link.id)).toEqual([
      'short',
      'late',
      'reopened',
      'review',
      'stalled',
      'soon',
      'unverified',
      'lease',
    ]);
  });

  it('lists the oldest overdue bills first and counts the rest of a kind past the cap', () => {
    const bills = Array.from({ length: MAX_ITEMS_PER_KIND + 3 }, (_, index) =>
      attentionItem(`b${index}`, overdueRent(`b${index}`, index + 1, '1000.00')),
    );
    const report = attentionReport(bills);

    expect(report.items).toHaveLength(MAX_ITEMS_PER_KIND);
    expect(report.items[0].link.id).toBe(`b${MAX_ITEMS_PER_KIND + 2}`);
    expect(report.overflow).toEqual([{ kind: 'overdue_bill', count: 3 }]);
    expect(report.keys).toHaveLength(MAX_ITEMS_PER_KIND + 3);
    expect(report.counts).toMatchObject({ overdueBills: 8, overdueAmount: '8000.00' });
  });

  it('counts vacant units and totals every listed kind', () => {
    const report = attentionReport([attentionItem('late', overdueRent('late', 5))], { vacant: 3, total: 24 });
    expect(report.counts).toMatchObject({ vacantUnits: 3, totalUnits: 24 });
    expect(attentionTotal(report.counts)).toBe(1);
  });
});
