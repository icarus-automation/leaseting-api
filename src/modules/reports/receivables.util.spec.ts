import { BillType, Prisma } from '@prisma/client';

import { OutstandingBill, bucketFor, buildAgingDetail, buildAgingSummary } from './receivables.util';

const utc = (iso: string): Date => new Date(`${iso}T00:00:00Z`);
const ASOF = utc('2026-11-30');

let sequence = 0;

const bill = (overrides: Partial<OutstandingBill> = {}): OutstandingBill => {
  sequence += 1;
  return {
    billId: `bill-${sequence}`,
    residentId: 't1',
    residentName: 'Ana Reyes',
    contactNo: '09171234567',
    leaseId: 'lease-1',
    ownershipId: null,
    unitId: 'unit-1',
    unitNo: '3B',
    propertyName: 'Sunrise Tower',
    type: BillType.RENT,
    dueDate: utc('2026-11-05'),
    amount: new Prisma.Decimal('10000.00'),
    paid: new Prisma.Decimal('0.00'),
    billingPeriod: utc('2026-11-01'),
    notes: null,
    ...overrides,
  };
};

beforeEach(() => {
  sequence = 0;
});

describe('receivables.util', () => {
  describe('bucketFor', () => {
    it('files anything not yet due under current', () => {
      expect(bucketFor(-14)).toBe('current');
    });

    it('treats the due date itself as still current', () => {
      expect(bucketFor(0)).toBe('current');
    });

    it('ages the day after the due date into the first overdue bucket', () => {
      expect(bucketFor(1)).toBe('1-30');
    });

    it('places each boundary in the bucket that names it', () => {
      expect(bucketFor(30)).toBe('1-30');
      expect(bucketFor(31)).toBe('31-60');
      expect(bucketFor(60)).toBe('31-60');
      expect(bucketFor(61)).toBe('61-90');
      expect(bucketFor(90)).toBe('61-90');
      expect(bucketFor(91)).toBe('90+');
    });

    it('keeps very old debt in the last bucket', () => {
      expect(bucketFor(4000)).toBe('90+');
    });
  });

  describe('buildAgingDetail', () => {
    it('ages a bill by its due date and reports the balance, not the face value', () => {
      const report = buildAgingDetail(
        [bill({ dueDate: utc('2026-10-01'), amount: new Prisma.Decimal('10000'), paid: new Prisma.Decimal('4000') })],
        ASOF,
      );

      const [row] = report.groups[0].rows;
      expect(row.daysOverdue).toBe(60);
      expect(row.bucket).toBe('31-60');
      expect(row.balance).toBe('6000.00');
      expect(report.total).toBe('6000.00');
    });

    it('separates the not-yet-due portion from the overdue portion', () => {
      const report = buildAgingDetail(
        [
          bill({ dueDate: utc('2026-12-05'), amount: new Prisma.Decimal('12000') }),
          bill({ dueDate: utc('2026-11-05'), amount: new Prisma.Decimal('8500') }),
        ],
        ASOF,
      );

      expect(report.buckets.current).toBe('12000.00');
      expect(report.buckets['1-30']).toBe('8500.00');
      expect(report.total).toBe('20500.00');
      expect(report.overdue).toBe('8500.00');
    });

    it('spreads one tenant across the buckets their bills fall into', () => {
      const report = buildAgingDetail(
        [
          bill({ dueDate: utc('2026-11-20'), amount: new Prisma.Decimal('1000') }),
          bill({ dueDate: utc('2026-10-15'), amount: new Prisma.Decimal('2000') }),
          bill({ dueDate: utc('2026-09-10'), amount: new Prisma.Decimal('3000') }),
          bill({ dueDate: utc('2026-05-01'), amount: new Prisma.Decimal('4000') }),
        ],
        ASOF,
      );

      expect(report.groups).toHaveLength(1);
      expect(report.groups[0].buckets).toEqual({
        current: '0.00',
        '1-30': '1000.00',
        '31-60': '2000.00',
        '61-90': '3000.00',
        '90+': '4000.00',
      });
      expect(report.groups[0].total).toBe('10000.00');
      expect(report.groups[0].oldestDaysOverdue).toBe(213);
    });

    it('orders tenants by overdue exposure so the worst debt leads the worklist', () => {
      const report = buildAgingDetail(
        [
          bill({ residentId: 't1', residentName: 'Ana Reyes', amount: new Prisma.Decimal('1000') }),
          bill({ residentId: 't2', residentName: 'Ben Cruz', amount: new Prisma.Decimal('9000') }),
          bill({ residentId: 't3', residentName: 'Cy Dela Cruz', amount: new Prisma.Decimal('5000') }),
        ],
        ASOF,
      );

      expect(report.groups.map((group) => group.residentName)).toEqual(['Ben Cruz', 'Cy Dela Cruz', 'Ana Reyes']);
    });

    it('does not let a large not-yet-due balance outrank real arrears', () => {
      const report = buildAgingDetail(
        [
          bill({ residentId: 't1', residentName: 'Big But Current', dueDate: utc('2026-12-20'), amount: new Prisma.Decimal('90000') }),
          bill({ residentId: 't2', residentName: 'Small But Late', dueDate: utc('2026-08-01'), amount: new Prisma.Decimal('1200') }),
        ],
        ASOF,
      );

      expect(report.groups[0].residentName).toBe('Small But Late');
      expect(report.groups[1].overdue).toBe('0.00');
      expect(report.groups[1].oldestDaysOverdue).toBe(0);
    });

    it("lists a tenant's oldest debt first and breaks ties on bill id", () => {
      const report = buildAgingDetail(
        [
          bill({ billId: 'b-z', dueDate: utc('2026-11-05') }),
          bill({ billId: 'b-a', dueDate: utc('2026-11-05') }),
          bill({ billId: 'b-old', dueDate: utc('2026-08-05') }),
        ],
        ASOF,
      );

      expect(report.groups[0].rows.map((row) => row.billId)).toEqual(['b-old', 'b-a', 'b-z']);
    });

    it('counts tenants and bills for the report header', () => {
      const report = buildAgingDetail(
        [bill({ residentId: 't1', residentName: 'Ana' }), bill({ residentId: 't1', residentName: 'Ana' }), bill({ residentId: 't2', residentName: 'Ben' })],
        ASOF,
      );

      expect(report.residentCount).toBe(2);
      expect(report.billCount).toBe(3);
    });

    it('states the date the figures are as of', () => {
      expect(buildAgingDetail([], ASOF).asOf).toBe('2026-11-30');
    });

    it('reports zeroes rather than blanks when nothing is owed', () => {
      const report = buildAgingDetail([], ASOF);

      expect(report.groups).toEqual([]);
      expect(report.total).toBe('0.00');
      expect(report.overdue).toBe('0.00');
      expect(report.buckets['90+']).toBe('0.00');
      expect(report.residentCount).toBe(0);
    });
  });

  describe('buildAgingSummary', () => {
    it('agrees with the detail it summarises', () => {
      const bills = [
        bill({ residentId: 't1', residentName: 'Ana Reyes', dueDate: utc('2026-10-01'), amount: new Prisma.Decimal('7500.25') }),
        bill({ residentId: 't2', residentName: 'Ben Cruz', dueDate: utc('2026-12-10'), amount: new Prisma.Decimal('3000') }),
        bill({ residentId: 't2', residentName: 'Ben Cruz', dueDate: utc('2026-06-01'), amount: new Prisma.Decimal('900.75') }),
      ];

      const summary = buildAgingSummary(bills, ASOF);
      const detail = buildAgingDetail(bills, ASOF);

      expect(summary.total).toBe(detail.total);
      expect(summary.overdue).toBe(detail.overdue);
      expect(summary.buckets).toEqual(detail.buckets);
      expect(summary.groups.map((group) => group.residentName)).toEqual(
        detail.groups.map((group) => group.residentName),
      );
    });

    it('drops the individual bills but keeps the per-resident columns', () => {
      const summary = buildAgingSummary([bill()], ASOF);

      expect(summary.groups[0]).not.toHaveProperty('rows');
      expect(summary.groups[0].billCount).toBe(1);
      expect(summary.groups[0].buckets['1-30']).toBe('10000.00');
    });
  });
});
