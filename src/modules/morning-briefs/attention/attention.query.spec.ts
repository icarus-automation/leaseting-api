import {
  BillStatus,
  BillType,
  MaintenanceRequestStatus,
  ParkingShiftStatus,
  PaymentSubmissionStatus,
  Prisma,
  PropertyMode,
} from '@prisma/client';

import type { TenantClient } from '../../../core/database/tenant-context';
import { loadAttention } from './attention.query';

const PROPERTY = { id: 'prop-1', name: 'Brickstone Residences', mode: PropertyMode.RENTAL };
const TODAY = new Date('2026-12-04T00:00:00.000Z');
// 9:00 AM in Manila.
const NOW = new Date('2026-12-04T01:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;

const decimal = (value: string) => new Prisma.Decimal(value);
const RESIDENT = { id: 'resident-1', firstName: 'Maria', lastName: 'Santos' };
const residentId = RESIDENT.id;
/** A bill's source: the lease of a unit, both named after the unit number. */
const leaseUnit = (unitNo: string) => ({ leaseId: `lease-of-${unitNo}`, ownershipId: null });
/** Stands in for the records a lookup by id would find. */
const unitNamed = (unitNo: string, propertyId = PROPERTY.id) => ({ unitNo, propertyId });

interface Rows {
  bills?: unknown[];
  payments?: unknown[];
  submissions?: unknown[];
  requests?: unknown[];
  leases?: unknown[];
  terminals?: unknown[];
  shifts?: { terminalId: string; [field: string]: unknown }[];
  units?: unknown[];
  leasedUnitIds?: string[];
  /** Where the looked-up units are, PROPERTY when left out. */
  unitPropertyId?: string;
}

/** What a `findMany` was asked, loosely typed: the specs read its `where`. */
interface FindManyArgs {
  where: { AND?: unknown[]; OR?: unknown[]; status?: unknown; id?: { in: string[] }; [field: string]: unknown };
  select?: Record<string, unknown>;
}

/** Answers a list query with `rows`, and a lookup by id with what `byId` builds for each id. */
function findMany(rows: unknown[] = [], byId?: (id: string) => unknown) {
  return jest.fn<Promise<unknown[]>, [FindManyArgs]>(({ where }) =>
    Promise.resolve(where.id && byId ? where.id.in.map(byId) : rows),
  );
}

function fakeClient(rows: Rows) {
  const propertyId = rows.unitPropertyId ?? PROPERTY.id;
  const calls = {
    bill: findMany(rows.bills, (id) => ({ id, type: BillType.RENT, chargeName: null, ...leaseUnit('4B') })),
    payment: findMany(rows.payments),
    paymentSubmission: findMany(rows.submissions),
    maintenanceRequest: findMany(rows.requests),
    lease: jest.fn<Promise<unknown[]>, [FindManyArgs]>(({ where, select }) => {
      if (where.id) {
        return Promise.resolve(where.id.in.map((id) => ({ id, unit: unitNamed(id.replace('lease-of-', ''), propertyId) })));
      }
      const isVacancyRead = Object.keys(select ?? {}).join() === 'unitId';
      return Promise.resolve(isVacancyRead ? (rows.leasedUnitIds ?? []).map((unitId) => ({ unitId })) : (rows.leases ?? []));
    }),
    unitOwnership: findMany(),
    resident: findMany([], () => RESIDENT),
    parkingTerminal: findMany(rows.terminals),
    parkingShift: findMany(rows.shifts),
    unit: findMany(rows.units, (id) => ({ id, ...unitNamed(id.replace('unit-', ''), propertyId) })),
  };
  const groupBy = jest.fn(() =>
    Promise.resolve((rows.shifts ?? []).map(({ terminalId }) => ({ terminalId, _max: { openedAt: NOW } }))),
  );
  const client = Object.fromEntries(
    Object.entries(calls).map(([model, findMany]) => [model, { findMany, groupBy }]),
  ) as unknown as TenantClient;
  return { client, calls };
}

async function attentionFor(rows: Rows) {
  const { client, calls } = fakeClient(rows);
  const [report] = await loadAttention(client, [PROPERTY], { today: TODAY, now: NOW });
  return { report, calls };
}

describe('loadAttention', () => {
  it('reads nothing for no properties', async () => {
    const { client, calls } = fakeClient({});
    await expect(loadAttention(client, [], { today: TODAY, now: NOW })).resolves.toEqual([]);
    expect(calls.bill).not.toHaveBeenCalled();
  });

  it('looks up nothing for lists that come back empty', async () => {
    const { calls } = await attentionFor({});

    for (const model of ['payment', 'resident', 'parkingShift'] as const) expect(calls[model]).not.toHaveBeenCalled();
    const askedIds = Object.values(calls).flatMap((call) => call.mock.calls.flatMap(([{ where }]) => (where.id ? [where.id] : [])));
    expect(askedIds).toEqual([]);
  });

  it('splits unpaid bills into overdue and due soon by due date, net of confirmed payments', async () => {
    const { report, calls } = await attentionFor({
      bills: [
        {
          id: 'bill-late',
          type: BillType.RENT,
          chargeName: null,
          amount: decimal('18000.00'),
          dueDate: new Date('2026-11-22T00:00:00.000Z'),
          residentId,
          ...leaseUnit('4B'),
        },
        {
          id: 'bill-soon',
          type: BillType.OTHER,
          chargeName: 'Association dues',
          amount: decimal('2500.00'),
          dueDate: new Date('2026-12-06T00:00:00.000Z'),
          residentId,
          ...leaseUnit('4B'),
        },
        {
          id: 'bill-settled',
          type: BillType.RENT,
          chargeName: null,
          amount: decimal('1000.00'),
          dueDate: new Date('2026-11-30T00:00:00.000Z'),
          residentId,
          ...leaseUnit('5A'),
        },
      ],
      payments: [
        { billId: 'bill-late', amount: decimal('2000.00') },
        { billId: 'bill-late', amount: decimal('1000.00') },
        { billId: 'bill-settled', amount: decimal('1000.00') },
      ],
    });

    expect(calls.bill.mock.calls[0][0].where.AND?.[0]).toEqual({
      status: BillStatus.UNPAID,
      dueDate: { lte: new Date('2026-12-07T00:00:00.000Z') },
    });
    expect(report.items.map((item) => [item.key, item.kind])).toEqual([
      ['bill:bill-late', 'overdue_bill'],
      ['bill:bill-soon', 'bill_due_soon'],
    ]);
    expect(report.items[0]).toMatchObject({
      title: 'Rent · Unit 4B · Maria Santos',
      link: { type: 'bill', id: 'bill-late' },
      facts: { balance: '15000.00', daysOverdue: 12, dueDate: '2026-11-22' },
    });
    expect(report.items[1].facts).toMatchObject({ billLabel: 'Association dues', daysUntilDue: 2 });
    expect(report.counts).toMatchObject({
      overdueBills: 1,
      overdueAmount: '15000.00',
      dueSoonBills: 1,
      dueSoonAmount: '2500.00',
    });
  });

  it('lists payments waiting for review, aged in whole days', async () => {
    const { report, calls } = await attentionFor({
      submissions: [
        {
          id: 'sub-1',
          amount: decimal('9000.00'),
          paidOn: new Date('2026-12-02T00:00:00.000Z'),
          createdAt: new Date(NOW.getTime() - 2 * DAY_MS - 60_000),
          residentId,
          billId: 'bill-1',
        },
      ],
    });

    expect(calls.paymentSubmission.mock.calls[0][0].where.status).toBe(PaymentSubmissionStatus.PENDING_REVIEW);
    const facts: unknown = expect.objectContaining({ amount: '9000.00', daysWaiting: 2 });
    expect(report.items).toEqual([
      expect.objectContaining({
        key: 'payment_submission:sub-1',
        kind: 'payment_review',
        title: 'Payment from Maria Santos · Unit 4B',
        facts,
      }),
    ]);
    expect(report.counts.paymentReviews).toBe(1);
  });

  it('flags work orders reopened by the tenant, open three days unstarted, or in progress a week', async () => {
    const unitId = 'unit-4B';
    const { report, calls } = await attentionFor({
      requests: [
        {
          id: 'wo-reopened',
          title: 'Leaking faucet',
          status: MaintenanceRequestStatus.OPEN,
          createdAt: new Date(NOW.getTime() - 10 * DAY_MS),
          startedAt: new Date(NOW.getTime() - 8 * DAY_MS),
          reopenedAt: new Date(NOW.getTime() - DAY_MS),
          reopenedByResident: true,
          residentId,
          unitId,
        },
        {
          id: 'wo-unstarted',
          title: 'Broken lock',
          status: MaintenanceRequestStatus.OPEN,
          createdAt: new Date(NOW.getTime() - 4 * DAY_MS),
          startedAt: null,
          reopenedAt: null,
          reopenedByResident: false,
          residentId,
          unitId,
        },
        {
          id: 'wo-slow',
          title: 'Repaint wall',
          status: MaintenanceRequestStatus.IN_PROGRESS,
          createdAt: new Date(NOW.getTime() - 12 * DAY_MS),
          startedAt: new Date(NOW.getTime() - 9 * DAY_MS),
          reopenedAt: null,
          reopenedByResident: false,
          residentId,
          unitId,
        },
      ],
    });

    const where = calls.maintenanceRequest.mock.calls[0][0].where;
    expect(where.OR?.[1]).toEqual({
      status: MaintenanceRequestStatus.OPEN,
      startedAt: null,
      createdAt: { lte: new Date(NOW.getTime() - 3 * DAY_MS) },
    });
    expect(where.OR?.[2]).toEqual({
      status: MaintenanceRequestStatus.IN_PROGRESS,
      startedAt: { lte: new Date(NOW.getTime() - 7 * DAY_MS) },
    });
    // Reopened first: it is the urgent one.
    expect(report.items.map((item) => [item.key, item.facts])).toEqual([
      ['work_order:wo-reopened', expect.objectContaining({ reason: 'reopened', days: 1 })],
      ['work_order:wo-slow', expect.objectContaining({ reason: 'in_progress_long', days: 9 })],
      ['work_order:wo-unstarted', expect.objectContaining({ reason: 'not_started', days: 4 })],
    ]);
  });

  it('lists active leases ending within 30 days', async () => {
    const { report, calls } = await attentionFor({
      leases: [
        {
          id: 'lease-1',
          endDate: new Date('2026-12-20T00:00:00.000Z'),
          residentId,
          unitId: 'unit-4B',
        },
      ],
    });

    expect(calls.lease.mock.calls[0][0].where).toMatchObject({
      terminatedAt: null,
      endDate: { gte: TODAY, lte: new Date('2027-01-03T00:00:00.000Z') },
    });
    expect(report.items[0]).toMatchObject({
      key: 'lease:lease-1',
      title: 'Lease · Unit 4B · Maria Santos',
      facts: { daysLeft: 16, endDate: '2026-12-20' },
    });
  });

  describe('parking shifts', () => {
    const shift = (overrides: Record<string, unknown>) => ({
      id: 'shift-1',
      terminalId: 'terminal-1',
      status: ParkingShiftStatus.CONFIRMED,
      expectedCash: decimal('5000.00'),
      declaredCash: decimal('5000.00'),
      receivedCash: decimal('5000.00'),
      attendant: { name: 'Jun Reyes' },
      ...overrides,
    });
    const gateWith = (lastShift: ReturnType<typeof shift>, isActive = true): Rows => ({
      terminals: [{ id: 'terminal-1', name: 'Main gate', isActive, propertyId: PROPERTY.id }],
      shifts: [lastShift],
    });

    it('lists the last ended shift when it is not verified yet', async () => {
      const { report } = await attentionFor(
        gateWith(shift({ status: ParkingShiftStatus.DECLARED, receivedCash: null })),
      );
      expect(report.items[0]).toMatchObject({
        key: 'parking_shift:shift-1',
        title: 'Main gate shift · Jun Reyes',
        facts: { verified: false, variance: '0.00', receivedVariance: null },
      });
    });

    it('lists a verified shift only when its cash did not match', async () => {
      const matched = await attentionFor(gateWith(shift({})));
      expect(matched.report.items).toEqual([]);

      const short = await attentionFor(gateWith(shift({ receivedCash: decimal('4750.00') })));
      expect(short.report.items[0].facts).toMatchObject({ verified: true, receivedVariance: '-250.00' });
    });

    it('leaves out an old variance at a terminal no longer in use, but not a shift still to verify', async () => {
      const retiredVariance = await attentionFor(gateWith(shift({ receivedCash: decimal('4750.00') }), false));
      expect(retiredVariance.report.items).toEqual([]);

      const retiredUnverified = await attentionFor(
        gateWith(shift({ status: ParkingShiftStatus.DECLARED, receivedCash: null }), false),
      );
      expect(retiredUnverified.report.items).toHaveLength(1);
    });
  });

  it('lists bills cancelled in the last three local days, by a person or by parking pass billing', async () => {
    const cancelled = (id: string, cancelledAt: string, cancelledByName: string | null, reason: string) => ({
      id,
      type: BillType.PARKING_PASS,
      chargeName: 'Parking pass ABC 123',
      amount: decimal('1500.00'),
      dueDate: new Date('2026-12-10T00:00:00.000Z'),
      cancelledAt: new Date(cancelledAt),
      cancellationReason: reason,
      cancelledByName,
      residentId,
      ...leaseUnit('4B'),
    });
    const { report, calls } = await attentionFor({
      bills: [
        cancelled('by-hand', '2026-12-04T00:30:00.000Z', 'Ada Admin', 'Billed the wrong unit'),
        // 12:30 AM on Dec 2 in Manila, still Dec 1 in UTC.
        cancelled('by-system', '2026-12-01T16:30:00.000Z', null, 'This month was paid at the counter.'),
        // 11:30 PM on Dec 1 in Manila.
        cancelled('too-old', '2026-12-01T15:30:00.000Z', null, 'This month was paid at the counter.'),
      ],
    });

    const asked = calls.bill.mock.calls.map(([args]) => JSON.stringify(args.where));
    expect(asked.some((where) => where.includes(`"status":"${BillStatus.CANCELLED}"`))).toBe(true);
    const items = report.items.filter((item) => item.kind === 'bill_cancelled');
    expect(items.map((item) => item.facts)).toEqual([
      expect.objectContaining({ cancelledBy: 'Ada Admin', reason: 'Billed the wrong unit', daysAgo: 0 }),
      expect.objectContaining({
        cancelledBy: 'Parking pass billing',
        reason: 'This month was paid at the counter.',
        cancelledOn: '2026-12-02',
        daysAgo: 2,
      }),
    ]);
    expect(report.counts.cancelledBills).toBe(2);
  });

  it('counts vacant units without listing them', async () => {
    const { report } = await attentionFor({
      units: [
        { id: 'unit-1', propertyId: PROPERTY.id },
        { id: 'unit-2', propertyId: PROPERTY.id },
        { id: 'unit-3', propertyId: PROPERTY.id },
      ],
      leasedUnitIds: ['unit-1'],
    });
    expect(report.items).toEqual([]);
    expect(report.counts).toMatchObject({ vacantUnits: 2, totalUnits: 3 });
  });

  it('keeps each property to its own items', async () => {
    const other = { id: 'prop-2', name: 'Sunrise Tower', mode: PropertyMode.RENTAL };
    const { client } = fakeClient({
      leases: [
        { id: 'lease-1', endDate: new Date('2026-12-20T00:00:00.000Z'), residentId, unitId: 'unit-1' },
      ],
      unitPropertyId: other.id,
    });
    const [first, second] = await loadAttention(client, [PROPERTY, other], { today: TODAY, now: NOW });
    expect(first.items).toEqual([]);
    expect(second.items.map((item) => item.key)).toEqual(['lease:lease-1']);
  });
});
