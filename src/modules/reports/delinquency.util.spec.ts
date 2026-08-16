import { Prisma, SmsLogOrigin, SmsLogStatus } from '@prisma/client';

import {
  DelinquencyBill,
  ReminderLog,
  buildEffectiveness,
  buildProfiles,
  stageLabel,
  stageRank,
} from './delinquency.util';

const utc = (iso: string): Date => new Date(`${iso}T00:00:00Z`);
const ASOF = utc('2026-11-30');

let sequence = 0;

const bill = (overrides: Partial<DelinquencyBill> = {}): DelinquencyBill => {
  sequence += 1;
  return {
    billId: `bill-${sequence}`,
    tenantId: 't1',
    tenantName: 'Ana Reyes',
    contactNo: '09171234567',
    unitLabel: 'Unit 3B · Sunrise Tower',
    billLabel: 'Rent — November 2026',
    dueDate: utc('2026-11-05'),
    amount: new Prisma.Decimal('10000.00'),
    payments: [],
    ...overrides,
  };
};

const settled = (dueDate: string, paidOn: string, overrides: Partial<DelinquencyBill> = {}) =>
  bill({
    dueDate: utc(dueDate),
    payments: [{ amount: new Prisma.Decimal('10000.00'), paidOn: utc(paidOn) }],
    ...overrides,
  });

const log = (overrides: Partial<ReminderLog> = {}): ReminderLog => {
  sequence += 1;
  return {
    id: `log-${sequence}`,
    billId: 'bill-1',
    tenantId: 't1',
    stage: 'DUE',
    status: SmsLogStatus.SENT,
    origin: SmsLogOrigin.SCHEDULED,
    sentAt: utc('2026-11-05'),
    billLabel: 'Rent — November 2026',
    ...overrides,
  };
};

beforeEach(() => {
  sequence = 0;
});

describe('delinquency.util', () => {
  describe('stageLabel / stageRank', () => {
    it('reads the ladder in plain words', () => {
      expect(stageLabel('PRE_DUE')).toBe('Before due');
      expect(stageLabel('DUE')).toBe('On due date');
      expect(stageLabel('OVERDUE_3')).toBe('Overdue · week 3');
    });

    it('passes an unknown stage through rather than inventing a label', () => {
      expect(stageLabel('SOMETHING_ELSE')).toBe('SOMETHING_ELSE');
    });

    it('ranks stages in the order they actually fire', () => {
      const stages = ['OVERDUE_2', 'PRE_DUE', 'OVERDUE_10', 'DUE', 'OVERDUE_1'];
      expect([...stages].sort((a, b) => stageRank(a) - stageRank(b))).toEqual([
        'PRE_DUE',
        'DUE',
        'OVERDUE_1',
        'OVERDUE_2',
        'OVERDUE_10',
      ]);
    });
  });

  describe('buildProfiles', () => {
    it('leaves a tenant who always pays on time off the list', () => {
      const profiles = buildProfiles(
        [settled('2026-09-05', '2026-09-04'), settled('2026-10-05', '2026-10-05')],
        [],
        ASOF,
      );

      expect(profiles).toEqual([]);
    });

    it('treats a single late payment as a slip, not a pattern', () => {
      const profiles = buildProfiles([settled('2026-09-05', '2026-09-20'), settled('2026-10-05', '2026-10-01')], [], ASOF);

      expect(profiles).toEqual([]);
    });

    it('lists a tenant once they have been late twice', () => {
      const profiles = buildProfiles(
        [settled('2026-09-05', '2026-09-20'), settled('2026-10-05', '2026-10-12')],
        [],
        ASOF,
      );

      expect(profiles).toHaveLength(1);
      expect(profiles[0].lateCount).toBe(2);
      expect(profiles[0].tier).toBe('watch');
    });

    it('lists anyone carrying an overdue balance even without a history', () => {
      const profiles = buildProfiles([bill({ dueDate: utc('2026-11-20') })], [], ASOF);

      expect(profiles).toHaveLength(1);
      expect(profiles[0].openOverdueCount).toBe(1);
      expect(profiles[0].openOverdueAmount).toBe('10000.00');
      expect(profiles[0].oldestDaysOverdue).toBe(10);
    });

    it('averages lateness over settled bills only, ignoring the open one', () => {
      const profiles = buildProfiles(
        [
          settled('2026-08-05', '2026-08-15'), // 10 days late
          settled('2026-09-05', '2026-09-25'), // 20 days late
          bill({ dueDate: utc('2026-01-05') }), // open, ancient — must not skew
        ],
        [],
        ASOF,
      );

      expect(profiles[0].avgDaysLate).toBe(15);
      expect(profiles[0].maxDaysLate).toBe(20);
      expect(profiles[0].lateCount).toBe(3);
    });

    it('reports no average when nothing late has actually settled yet', () => {
      const profiles = buildProfiles([bill({ dueDate: utc('2026-11-01') })], [], ASOF);

      expect(profiles[0].avgDaysLate).toBeNull();
      expect(profiles[0].maxDaysLate).toBe(0);
    });

    it('counts a part-paid bill as still overdue for the remainder', () => {
      const profiles = buildProfiles(
        [
          bill({
            dueDate: utc('2026-10-05'),
            amount: new Prisma.Decimal('10000.00'),
            payments: [{ amount: new Prisma.Decimal('4000.00'), paidOn: utc('2026-10-10') }],
          }),
        ],
        [],
        ASOF,
      );

      expect(profiles[0].openOverdueAmount).toBe('6000.00');
      expect(profiles[0].openOverdueCount).toBe(1);
    });

    it('escalates to critical once the oldest debt passes two months', () => {
      const profiles = buildProfiles([bill({ dueDate: utc('2026-09-01') })], [], ASOF);

      expect(profiles[0].oldestDaysOverdue).toBe(90);
      expect(profiles[0].tier).toBe('critical');
    });

    it('escalates to chronic on repeat lateness alone', () => {
      const profiles = buildProfiles(
        [
          settled('2026-07-05', '2026-07-20'),
          settled('2026-08-05', '2026-08-20'),
          settled('2026-09-05', '2026-09-20'),
        ],
        [],
        ASOF,
      );

      expect(profiles[0].tier).toBe('chronic');
      expect(profiles[0].openOverdueCount).toBe(0);
    });

    it('does not call a settled repeat offender critical', () => {
      const profiles = buildProfiles(
        [
          settled('2026-03-05', '2026-03-25'),
          settled('2026-04-05', '2026-04-25'),
          settled('2026-05-05', '2026-05-25'),
          settled('2026-06-05', '2026-06-25'),
          settled('2026-07-05', '2026-07-25'),
          settled('2026-08-05', '2026-08-25'),
        ],
        [],
        ASOF,
      );

      expect(profiles[0].lateCount).toBe(6);
      expect(profiles[0].tier).toBe('chronic');
    });

    it('targets the oldest open bill for the chase action', () => {
      const profiles = buildProfiles(
        [
          bill({ billId: 'recent', dueDate: utc('2026-11-10') }),
          bill({ billId: 'oldest', dueDate: utc('2026-08-10') }),
        ],
        [],
        ASOF,
      );

      expect(profiles[0].chaseBillId).toBe('oldest');
    });

    it('orders critical above chronic above watch', () => {
      const profiles = buildProfiles(
        [
          settled('2026-07-05', '2026-07-20', { tenantId: 'w', tenantName: 'Watch Only' }),
          settled('2026-08-05', '2026-08-20', { tenantId: 'w', tenantName: 'Watch Only' }),
          settled('2026-07-05', '2026-07-20', { tenantId: 'c', tenantName: 'Chronic Chris' }),
          settled('2026-08-05', '2026-08-20', { tenantId: 'c', tenantName: 'Chronic Chris' }),
          settled('2026-09-05', '2026-09-20', { tenantId: 'c', tenantName: 'Chronic Chris' }),
          bill({ tenantId: 'x', tenantName: 'Critical Cruz', dueDate: utc('2026-08-01') }),
        ],
        [],
        ASOF,
      );

      expect(profiles.map((profile) => profile.tenantName)).toEqual([
        'Critical Cruz',
        'Chronic Chris',
        'Watch Only',
      ]);
    });

    it('attaches the reminder trail oldest first with the latest summarised', () => {
      const profiles = buildProfiles(
        [bill({ billId: 'bill-x', dueDate: utc('2026-10-05') })],
        [
          log({ id: 'l2', billId: 'bill-x', stage: 'OVERDUE_1', sentAt: utc('2026-10-12') }),
          log({ id: 'l1', billId: 'bill-x', stage: 'DUE', sentAt: utc('2026-10-05') }),
        ],
        ASOF,
      );

      expect(profiles[0].reminders.map((entry) => entry.id)).toEqual(['l1', 'l2']);
      expect(profiles[0].remindersSent).toBe(2);
      expect(profiles[0].lastReminderAt).toBe('2026-10-12');
      expect(profiles[0].lastReminderStage).toBe('Overdue · week 1');
    });

    it('does not count an undelivered text as contact made', () => {
      const profiles = buildProfiles(
        [bill({ billId: 'bill-x', dueDate: utc('2026-10-05') })],
        [log({ billId: 'bill-x', status: SmsLogStatus.FAILED })],
        ASOF,
      );

      expect(profiles[0].reminders).toHaveLength(1);
      expect(profiles[0].remindersSent).toBe(0);
    });

    it('collects every unit a tenant is behind on', () => {
      const profiles = buildProfiles(
        [
          bill({ dueDate: utc('2026-10-05'), unitLabel: 'Unit 3B · Sunrise Tower' }),
          bill({ dueDate: utc('2026-10-05'), unitLabel: 'Unit 1A · Sunrise Tower' }),
        ],
        [],
        ASOF,
      );

      expect(profiles[0].units).toEqual(['Unit 1A · Sunrise Tower', 'Unit 3B · Sunrise Tower']);
    });
  });

  describe('buildEffectiveness', () => {
    it('credits a reminder when payment follows inside the window', () => {
      const stats = buildEffectiveness(
        [
          bill({
            billId: 'b1',
            payments: [{ amount: new Prisma.Decimal('10000.00'), paidOn: utc('2026-11-08') }],
          }),
        ],
        [log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') })],
        );

      expect(stats).toEqual([{ stage: 'DUE', stageLabel: 'On due date', sent: 1, converted: 1, rate: 100 }]);
    });

    it('does not credit a payment that arrives after the window closes', () => {
      const stats = buildEffectiveness(
        [
          bill({
            billId: 'b1',
            payments: [{ amount: new Prisma.Decimal('10000.00'), paidOn: utc('2026-11-20') }],
          }),
        ],
        [log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') })],
      );

      expect(stats[0].converted).toBe(0);
      expect(stats[0].rate).toBe(0);
    });

    it('does not credit a reminder sent after the money already arrived', () => {
      const stats = buildEffectiveness(
        [
          bill({
            billId: 'b1',
            payments: [{ amount: new Prisma.Decimal('10000.00'), paidOn: utc('2026-11-01') }],
          }),
        ],
        [log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') })],
      );

      expect(stats[0].converted).toBe(0);
    });

    it('credits the most recent reminder, not the first one ever sent', () => {
      const stats = buildEffectiveness(
        [
          bill({
            billId: 'b1',
            payments: [{ amount: new Prisma.Decimal('10000.00'), paidOn: utc('2026-11-14') }],
          }),
        ],
        [
          log({ id: 'early', billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') }),
          log({ id: 'late', billId: 'b1', stage: 'OVERDUE_1', sentAt: utc('2026-11-12') }),
        ],
      );

      const due = stats.find((stat) => stat.stage === 'DUE');
      const overdue = stats.find((stat) => stat.stage === 'OVERDUE_1');
      expect(due?.converted).toBe(0);
      expect(overdue?.converted).toBe(1);
    });

    it('never credits one reminder with two payments', () => {
      const stats = buildEffectiveness(
        [
          bill({
            billId: 'b1',
            payments: [
              { amount: new Prisma.Decimal('5000.00'), paidOn: utc('2026-11-06') },
              { amount: new Prisma.Decimal('5000.00'), paidOn: utc('2026-11-07') },
            ],
          }),
        ],
        [log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') })],
      );

      expect(stats[0].sent).toBe(1);
      expect(stats[0].converted).toBe(1);
    });

    it('ignores sends that never left the building', () => {
      const stats = buildEffectiveness(
        [
          bill({
            billId: 'b1',
            payments: [{ amount: new Prisma.Decimal('10000.00'), paidOn: utc('2026-11-06') }],
          }),
        ],
        [log({ billId: 'b1', stage: 'DUE', status: SmsLogStatus.FAILED, sentAt: utc('2026-11-05') })],
      );

      expect(stats).toEqual([]);
    });

    it('reports each stage separately, in ladder order', () => {
      const stats = buildEffectiveness(
        [bill({ billId: 'b1' }), bill({ billId: 'b2' })],
        [
          log({ billId: 'b1', stage: 'OVERDUE_2', sentAt: utc('2026-11-19') }),
          log({ billId: 'b2', stage: 'PRE_DUE', sentAt: utc('2026-11-02') }),
          log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') }),
        ],
      );

      expect(stats.map((stat) => stat.stage)).toEqual(['PRE_DUE', 'DUE', 'OVERDUE_2']);
      expect(stats.every((stat) => stat.converted === 0)).toBe(true);
    });

    it('rounds the rate to one decimal', () => {
      const stats = buildEffectiveness(
        [
          bill({ billId: 'b1', payments: [{ amount: new Prisma.Decimal('10000.00'), paidOn: utc('2026-11-06') }] }),
          bill({ billId: 'b2' }),
          bill({ billId: 'b3' }),
        ],
        [
          log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') }),
          log({ billId: 'b2', stage: 'DUE', sentAt: utc('2026-11-05') }),
          log({ billId: 'b3', stage: 'DUE', sentAt: utc('2026-11-05') }),
        ],
      );

      expect(stats[0].rate).toBe(33.3);
    });
  });
});
