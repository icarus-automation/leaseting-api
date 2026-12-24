import { PaymentMethod, Prisma } from '@prisma/client';

import {
  OpenPass,
  OpenPassBill,
  PassMoneyEntry,
  buildActivePassesReport,
  buildParkingPassPaymentsReport,
  buildUnpaidPassBillsReport,
  parkingRevenueLines,
  passMoneyTotals,
  passPaymentSource,
} from './parking-pass-reports.util';
import { buildParkingRevenueReport } from './parking-reports.util';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const money = (value: string) => new Prisma.Decimal(value);
const today = day('2026-03-10');

const openPass = (overrides: Partial<OpenPass>): OpenPass => ({
  id: 'pass-1',
  plateDisplay: 'ABC-123',
  vehicleTypeName: 'Car',
  holderName: 'Ada Santos',
  holderContact: null,
  propertyId: 'prop-a',
  propertyName: 'Brickstone',
  paidUntil: day('2026-04-10'),
  graceDays: 0,
  autoRenew: true,
  leaseId: 'lease-1',
  ownershipId: null,
  resident: { id: 'resident-1', name: 'Ada Santos', unitNo: '101' },
  ...overrides,
});

const entry = (overrides: Partial<PassMoneyEntry>): PassMoneyEntry => ({
  id: 'entry-1',
  kind: 'payment',
  at: new Date('2026-03-02T02:00:00.000Z'),
  recordedAt: new Date('2026-03-02T02:00:00.000Z'),
  amount: money('1500.00'),
  method: PaymentMethod.CASH,
  destinationName: null,
  source: 'terminal',
  paymentId: 'pay-1',
  billId: null,
  passId: 'pass-1',
  plateDisplay: 'ABC-123',
  holderName: 'Ada Santos',
  vehicleTypeName: 'Car',
  propertyId: 'prop-a',
  propertyName: 'Brickstone',
  periodStart: day('2026-03-02'),
  periodEnd: day('2026-04-02'),
  takerId: 'user-ana',
  takerName: 'Ana Reyes',
  reason: null,
  ...overrides,
});

describe('Active Passes', () => {
  it('splits open passes into active, expiring within N days, and lapsed, lapsed first', () => {
    const report = buildActivePassesReport(
      [
        openPass({ id: 'active', plateDisplay: 'AAA-1', paidUntil: day('2026-04-10') }),
        openPass({ id: 'expiring', plateDisplay: 'BBB-2', paidUntil: day('2026-03-15') }),
        openPass({ id: 'edge', plateDisplay: 'CCC-3', paidUntil: day('2026-03-17') }),
        openPass({ id: 'lapsed', plateDisplay: 'DDD-4', paidUntil: day('2026-03-01') }),
        openPass({ id: 'graced', plateDisplay: 'EEE-5', paidUntil: day('2026-03-08'), graceDays: 2 }),
      ],
      today,
      7,
    );

    expect(report.totals).toEqual({ passes: 5, active: 1, expiring: 3, lapsed: 1 });
    expect(report.rows.map((row) => [row.passId, row.state, row.daysLeft])).toEqual([
      ['lapsed', 'lapsed', -9],
      ['graced', 'expiring', 0],
      ['expiring', 'expiring', 5],
      ['edge', 'expiring', 7],
      ['active', 'active', 31],
    ]);
    expect(report.rows[1]).toMatchObject({ paidUntil: '2026-03-08', coveredThrough: '2026-03-10' });
  });

  it('carries the holder, plate, vehicle type, paid-through date, and linked resident', () => {
    const [row] = buildActivePassesReport([openPass({})], today, 7).rows;

    expect(row).toMatchObject({
      holderName: 'Ada Santos',
      plateDisplay: 'ABC-123',
      vehicleTypeName: 'Car',
      paidUntil: '2026-04-10',
      resident: { id: 'resident-1', name: 'Ada Santos', unitNo: '101' },
    });
  });
});

describe('Parking Pass Payments', () => {
  const entries = [
    entry({ id: 'cash-sale' }),
    entry({
      id: 'online-bill',
      method: PaymentMethod.ONLINE,
      destinationName: 'GCash Main',
      source: 'bill',
      billId: 'bill-1',
      at: new Date('2026-03-05T04:00:00.000Z'),
      takerId: 'user-admin',
      takerName: 'Admin One',
      propertyId: 'prop-b',
      propertyName: 'Mariposa',
    }),
    entry({
      id: 'refund-1',
      kind: 'refund',
      amount: money('500.00'),
      at: new Date('2026-03-06T01:00:00.000Z'),
      takerId: 'user-admin',
      takerName: 'Admin One',
      reason: 'Wrong vehicle type',
    }),
  ];

  it('totals payments and refunds and nets them', () => {
    expect(passMoneyTotals(entries)).toEqual({
      payments: 2,
      collected: '3000.00',
      refunds: 1,
      refunded: '500.00',
      net: '2500.00',
    });
  });

  it('breaks the window down by period, property, method, and taker', () => {
    const report = buildParkingPassPaymentsReport(entries, { from: '2026-03-01', to: '2026-03-31' });

    expect(report.breakdowns.day.map((row) => [row.key, row.collected, row.refunded])).toEqual([
      ['2026-03-02', '1500.00', '0.00'],
      ['2026-03-05', '1500.00', '0.00'],
      ['2026-03-06', '0.00', '500.00'],
    ]);
    expect(report.breakdowns.month).toEqual([
      expect.objectContaining({ key: '2026-03', payments: 2, refunds: 1, net: '2500.00' }),
    ]);
    expect(report.breakdowns.method.map((row) => [row.label, row.net])).toEqual([
      ['Online', '1500.00'],
      ['Cash', '1000.00'],
    ]);
    expect(report.breakdowns.property.map((row) => [row.label, row.net])).toEqual([
      ['Mariposa', '1500.00'],
      ['Brickstone', '1000.00'],
    ]);
    expect(report.breakdowns.taker.map((row) => [row.label, row.collected, row.refunded])).toEqual([
      ['Ana Reyes', '1500.00', '0.00'],
      ['Admin One', '1500.00', '500.00'],
    ]);
  });

  it('lists refunds as negative lines, newest first', () => {
    const report = buildParkingPassPaymentsReport(entries, { from: '2026-03-01', to: '2026-03-31' });

    expect(report.rows.map((row) => [row.id, row.kind, row.amount])).toEqual([
      ['refund-1', 'refund', '-500.00'],
      ['online-bill', 'payment', '1500.00'],
      ['cash-sale', 'payment', '1500.00'],
    ]);
  });

  it('tells a terminal sale, an office sale, and a bill payment apart', () => {
    expect(passPaymentSource({ billId: null, shiftId: 'shift-1' })).toBe('terminal');
    expect(passPaymentSource({ billId: null, shiftId: null })).toBe('office');
    expect(passPaymentSource({ billId: 'bill-1', shiftId: null })).toBe('bill');
  });
});

describe('Parking Revenue lines', () => {
  it('shows pass payments and refunds beside gate fees, netted', () => {
    const { lines, net } = parkingRevenueLines(
      { exits: 12, collected: money('960.00') },
      { payments: 2, collected: '3000.00', refunds: 1, refunded: '500.00', net: '2500.00' },
    );

    expect(lines).toEqual([
      { key: 'gate-fees', label: 'Paid exits', count: 12, amount: '960.00' },
      { key: 'pass-payments', label: 'Pass payments', count: 2, amount: '3000.00' },
      { key: 'pass-refunds', label: 'Pass refunds', count: 1, amount: '-500.00' },
    ]);
    expect(net).toBe('3460.00');
  });

  it('keeps the gate-fee totals and breakdowns as they were', () => {
    const report = buildParkingRevenueReport([], { from: '2026-03-01', to: '2026-03-31' });

    expect(report.totals.collected).toBe('0.00');
    expect(report.lines.map((line) => line.amount)).toEqual(['0.00', '0.00', '0.00']);
    expect(report.net).toBe('0.00');
  });
});

describe('Unpaid Pass Bills', () => {
  const bill = (overrides: Partial<OpenPassBill>): OpenPassBill => ({
    id: 'bill-1',
    amount: money('1500.00'),
    paidAmount: money('0.00'),
    balance: money('1500.00'),
    dueDate: day('2026-03-10'),
    billingPeriod: day('2026-03-11'),
    leaseId: 'lease-1',
    ownershipId: null,
    resident: { id: 'resident-1', name: 'Ada Santos', unitNo: '101' },
    propertyId: 'prop-a',
    propertyName: 'Brickstone',
    passId: 'pass-1',
    plateDisplay: 'ABC-123',
    vehicleTypeName: 'Car',
    holderName: 'Ada Santos',
    paidUntil: day('2026-03-10'),
    passValid: true,
    passEnded: false,
    reviewReason: null,
    ...overrides,
  });

  it('lists open pass bills with holder, due date, and whether the pass still lets the car in', () => {
    const report = buildUnpaidPassBillsReport(
      [
        bill({ id: 'due-today' }),
        bill({
          id: 'overdue',
          plateDisplay: 'XYZ-9',
          dueDate: day('2026-03-01'),
          paidAmount: money('500.00'),
          balance: money('1000.00'),
          passValid: false,
          passEnded: true,
          reviewReason: 'pass-ended',
        }),
      ],
      today,
    );

    expect(report.rows.map((row) => [row.billId, row.daysOverdue, row.balance, row.passValid, row.needsReview])).toEqual([
      ['overdue', 9, '1000.00', false, true],
      ['due-today', 0, '1500.00', true, false],
    ]);
    expect(report.rows[0]).toMatchObject({ holderName: 'Ada Santos', dueDate: '2026-03-01', reviewReason: 'pass-ended' });
    expect(report.totals).toEqual({
      bills: 2,
      balance: '2500.00',
      overdue: 1,
      overdueBalance: '1000.00',
      passStillValid: 1,
      needsReview: 1,
    });
  });
});
