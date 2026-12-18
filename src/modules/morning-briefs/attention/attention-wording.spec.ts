import { overflowLabel, templateHeadline, templateWhy } from './attention-wording';
import { attentionReport, attentionItem, cancelledParkingMonth, overdueRent } from './attention.fixture';

describe('templateWhy', () => {
  it.each([
    [overdueRent('b', 12), '₱18,000 is 12 days past due.'],
    [overdueRent('b', 1, '2500.50'), '₱2,500.50 is 1 day past due.'],
    [
      { kind: 'bill_due_soon', billLabel: 'Rent', unitNo: '4B', residentName: 'A', balance: '500.00', dueDate: '2026-12-04', daysUntilDue: 0 },
      '₱500 is due today.',
    ],
    [
      { kind: 'bill_due_soon', billLabel: 'Rent', unitNo: '4B', residentName: 'A', balance: '500.00', dueDate: '2026-12-07', daysUntilDue: 3 },
      '₱500 is due Dec 7, in 3 days.',
    ],
    [
      { kind: 'payment_review', billLabel: 'Rent', unitNo: '4B', residentName: 'A', amount: '9000.00', paidOn: '2026-12-02', daysWaiting: 2 },
      '₱9,000 sent 2 days ago, waiting for review.',
    ],
    [
      { kind: 'work_order', requestTitle: 'Leak', unitNo: '4B', residentName: 'A', reason: 'reopened', days: 1 },
      'The tenant reopened it after it was marked fixed.',
    ],
    [
      { kind: 'work_order', requestTitle: 'Lock', unitNo: '4B', residentName: 'A', reason: 'not_started', days: 4 },
      'Open 4 days and not started yet.',
    ],
    [
      { kind: 'lease_ending', unitNo: '4B', residentName: 'A', endDate: '2026-12-20', daysLeft: 16 },
      'The lease ends Dec 20, in 16 days.',
    ],
    [
      { kind: 'parking_shift', terminalName: 'Gate', attendantName: 'Jun', verified: false, variance: '-250.00', receivedVariance: null },
      'Declared ₱250 short of expected cash, not verified yet.',
    ],
    [
      { kind: 'parking_shift', terminalName: 'Gate', attendantName: 'Jun', verified: false, variance: '0.00', receivedVariance: null },
      'Closed and not verified yet.',
    ],
    [
      { kind: 'parking_shift', terminalName: 'Gate', attendantName: 'Jun', verified: true, variance: '0.00', receivedVariance: '120.00' },
      'Verified count came in ₱120 over what was declared.',
    ],
    [
      cancelledParkingMonth(0),
      '₱1,500 due Dec 10, cancelled today by Parking pass billing. Reason: Auto-renew was turned off before this month was due.',
    ],
  ] as const)('words %p', (facts, expected) => {
    expect(templateWhy(facts)).toBe(expected);
  });
});

describe('templateHeadline', () => {
  it('says the property is clear when nothing is listed', () => {
    expect(templateHeadline('Brickstone Residences', attentionReport([]).counts)).toBe(
      'Nothing needs your attention at Brickstone Residences today.',
    );
  });

  it('names one item in the singular', () => {
    const report = attentionReport([attentionItem('b', overdueRent('b', 3))]);
    expect(templateHeadline(report.propertyName, report.counts)).toBe('1 overdue bill needs your attention today.');
  });

  it('names up to three kinds, most pressing first, and counts the rest', () => {
    const counts = {
      ...attentionReport([]).counts,
      overdueBills: 3,
      paymentReviews: 2,
      workOrders: 1,
      leasesEnding: 4,
    };
    expect(templateHeadline('Brickstone Residences', counts)).toBe(
      '3 overdue bills, 2 payments to review and 5 other items need your attention today.',
    );
    expect(templateHeadline('Brickstone Residences', { ...counts, leasesEnding: 0 })).toBe(
      '3 overdue bills, 2 payments to review and 1 work order need your attention today.',
    );
  });
});

describe('overflowLabel', () => {
  it('counts what the list leaves out', () => {
    expect(overflowLabel('overdue_bill', 3)).toBe('3 more overdue bills');
    expect(overflowLabel('payment_review', 1)).toBe('1 more payment to review');
  });
});
