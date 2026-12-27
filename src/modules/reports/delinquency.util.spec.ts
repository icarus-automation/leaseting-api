import { Prisma, SmsLogOrigin, SmsLogStatus } from '@prisma/client';

import {
  ReminderLog,
  RemindedBill,
  ResidentStanding,
  buildEffectiveness,
  buildProfiles,
  stageLabel,
  stageRank,
} from './delinquency.util';

const utc = (iso: string): Date => new Date(`${iso}T00:00:00Z`);

let sequence = 0;

/** A tenant with nothing late and nothing owed. */
const standing = (overrides: Partial<ResidentStanding> = {}): ResidentStanding => ({
  residentId: 't1',
  residentName: 'Ana Reyes',
  contactNo: '09171234567',
  units: ['Unit 3B · Sunrise Tower'],
  onTimeCount: 0,
  settledLateCount: 0,
  settledLateDays: 0,
  maxDaysLate: 0,
  openOverdueCount: 0,
  openOverdueAmount: new Prisma.Decimal(0),
  oldestDaysOverdue: 0,
  chaseBillId: null,
  ...overrides,
});

/** A tenant who owes one bill, this many days after it was due. */
const owing = (oldestDaysOverdue: number, overrides: Partial<ResidentStanding> = {}): ResidentStanding =>
  standing({
    openOverdueCount: 1,
    openOverdueAmount: new Prisma.Decimal('10000.00'),
    oldestDaysOverdue,
    chaseBillId: 'bill-x',
    ...overrides,
  });

/** A tenant who has paid this many bills late, 15 days each, and owes nothing. */
const paidLate = (settledLateCount: number, overrides: Partial<ResidentStanding> = {}): ResidentStanding =>
  standing({ settledLateCount, settledLateDays: settledLateCount * 15, maxDaysLate: 15, ...overrides });

const paid = (billId: string, ...days: string[]): RemindedBill => ({ billId, paidOn: days.map(utc) });

const log = (overrides: Partial<ReminderLog> = {}): ReminderLog => {
  sequence += 1;
  return {
    id: `log-${sequence}`,
    billId: 'bill-1',
    residentId: 't1',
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
      expect(buildProfiles([standing({ onTimeCount: 2 })], [])).toEqual([]);
    });

    it('treats a single late payment as a slip, not a pattern', () => {
      expect(buildProfiles([paidLate(1, { onTimeCount: 1 })], [])).toEqual([]);
    });

    it('lists a tenant once they have been late twice', () => {
      const [profile] = buildProfiles([paidLate(2, { onTimeCount: 1 })], []);

      expect(profile).toMatchObject({ lateCount: 2, onTimeCount: 1, billsConsidered: 3, tier: 'watch' });
    });

    it('lists anyone carrying an overdue balance even without a history', () => {
      const [profile] = buildProfiles([owing(10)], []);

      expect(profile).toMatchObject({
        openOverdueCount: 1,
        openOverdueAmount: '10000.00',
        oldestDaysOverdue: 10,
        chaseBillId: 'bill-x',
      });
    });

    it('averages lateness over settled bills only, ignoring the open one', () => {
      const [profile] = buildProfiles([owing(329, { settledLateCount: 3, settledLateDays: 32, maxDaysLate: 20 })], []);

      expect(profile).toMatchObject({ avgDaysLate: 10.7, maxDaysLate: 20, lateCount: 4 });
    });

    it('reports no average when nothing late has actually settled yet', () => {
      const [profile] = buildProfiles([owing(29)], []);

      expect(profile).toMatchObject({ avgDaysLate: null, maxDaysLate: 0 });
    });

    it('escalates to critical once the oldest debt passes two months', () => {
      expect(buildProfiles([owing(90)], [])[0].tier).toBe('critical');
    });

    it('escalates to chronic on repeat lateness alone', () => {
      expect(buildProfiles([paidLate(3)], [])[0]).toMatchObject({ tier: 'chronic', openOverdueCount: 0 });
    });

    it('does not call a settled repeat offender critical', () => {
      expect(buildProfiles([paidLate(6)], [])[0]).toMatchObject({ lateCount: 6, tier: 'chronic' });
    });

    it('orders critical above chronic above watch', () => {
      const profiles = buildProfiles(
        [
          paidLate(2, { residentId: 'w', residentName: 'Watch Only' }),
          paidLate(3, { residentId: 'c', residentName: 'Chronic Chris' }),
          owing(121, { residentId: 'x', residentName: 'Critical Cruz' }),
        ],
        [],
      );

      expect(profiles.map((profile) => profile.residentName)).toEqual(['Critical Cruz', 'Chronic Chris', 'Watch Only']);
    });

    it('attaches the reminder trail oldest first with the latest summarised', () => {
      const profiles = buildProfiles(
        [owing(56)],
        [
          log({ id: 'l2', billId: 'bill-x', stage: 'OVERDUE_1', sentAt: utc('2026-10-12') }),
          log({ id: 'l1', billId: 'bill-x', stage: 'DUE', sentAt: utc('2026-10-05') }),
          log({ id: 'other', residentId: 't2' }),
        ],
      );

      expect(profiles[0].reminders.map((entry) => entry.id)).toEqual(['l1', 'l2']);
      expect(profiles[0].remindersSent).toBe(2);
      expect(profiles[0].lastReminderAt).toBe('2026-10-12');
      expect(profiles[0].lastReminderStage).toBe('Overdue · week 1');
    });

    it('does not count an undelivered text as contact made', () => {
      const profiles = buildProfiles([owing(56)], [log({ billId: 'bill-x', status: SmsLogStatus.FAILED })]);

      expect(profiles[0].reminders).toHaveLength(1);
      expect(profiles[0].remindersSent).toBe(0);
    });

    it('lists the units in order, naming two that read the same once', () => {
      const units = ['Unit 3B · Sunrise Tower', 'Unit 1A · Sunrise Tower', 'Unit 3B · Sunrise Tower'];

      expect(buildProfiles([owing(56, { units })], [])[0].units).toEqual([
        'Unit 1A · Sunrise Tower',
        'Unit 3B · Sunrise Tower',
      ]);
    });
  });

  describe('buildEffectiveness', () => {
    it('credits a reminder when payment follows inside the window', () => {
      const stats = buildEffectiveness(
        [paid('b1', '2026-11-08')],
        [log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') })],
      );

      expect(stats).toEqual([{ stage: 'DUE', stageLabel: 'On due date', sent: 1, converted: 1, rate: 100 }]);
    });

    it('does not credit a payment that arrives after the window closes', () => {
      const stats = buildEffectiveness(
        [paid('b1', '2026-11-20')],
        [log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') })],
      );

      expect(stats[0].converted).toBe(0);
      expect(stats[0].rate).toBe(0);
    });

    it('does not credit a reminder sent after the money already arrived', () => {
      const stats = buildEffectiveness(
        [paid('b1', '2026-11-01')],
        [log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') })],
      );

      expect(stats[0].converted).toBe(0);
    });

    it('credits the most recent reminder, not the first one ever sent', () => {
      const stats = buildEffectiveness(
        [paid('b1', '2026-11-14')],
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

    it('credits the later stage of two reminders sent at the same instant, whatever order they come in', () => {
      const due = log({ billId: 'b1', stage: 'DUE' });
      const preDue = log({ billId: 'b1', stage: 'PRE_DUE' });

      for (const logs of [[due, preDue], [preDue, due]]) {
        const stats = buildEffectiveness([paid('b1', '2026-11-08')], logs);
        expect(stats.map((stat) => [stat.stage, stat.converted])).toEqual([
          ['PRE_DUE', 0],
          ['DUE', 1],
        ]);
      }
    });

    it('never credits one reminder with two payments', () => {
      const stats = buildEffectiveness(
        [paid('b1', '2026-11-06', '2026-11-07')],
        [log({ billId: 'b1', stage: 'DUE', sentAt: utc('2026-11-05') })],
      );

      expect(stats[0].sent).toBe(1);
      expect(stats[0].converted).toBe(1);
    });

    it('ignores sends that never left the building', () => {
      const stats = buildEffectiveness(
        [paid('b1', '2026-11-06')],
        [log({ billId: 'b1', stage: 'DUE', status: SmsLogStatus.FAILED, sentAt: utc('2026-11-05') })],
      );

      expect(stats).toEqual([]);
    });

    it('reports each stage separately, in ladder order', () => {
      const stats = buildEffectiveness(
        [paid('b1'), paid('b2')],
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
          paid('b1', '2026-11-06'),
          paid('b2'),
          paid('b3'),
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
