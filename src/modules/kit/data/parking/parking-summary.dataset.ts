import { ParkingShiftStatus, PaymentMethod, Prisma } from '@prisma/client';
import { z } from 'zod';

import { OPEN_STAY } from '../../../parking-operations/open-stay.const';
import {
  paidExitsWhere,
  passPaymentsWhere,
  voidedStaysWhere,
} from '../../../parking-overview/parking-collections.util';
import { toNumber } from '../dataset-format.util';
import { defineDataset } from '../dataset.types';
import {
  PARKING_WINDOW_DOC,
  describeParkingWindow,
  parkingPropertyFilter,
  parkingWindowParams,
  resolveParkingWindow,
} from './parking-window';

const ZERO = new Prisma.Decimal(0);

const params = z.object(parkingWindowParams);

/**
 * One row of parking money and activity for a date range, counted the way
 * Parking Overview counts it: `collected` is the paid exit fees, cash and
 * non-cash, so for today it is the overview's "Collected today". Pass payments
 * are dated when paid and refunds when recorded, as the revenue chart dates them.
 */
export const parkingSummaryDataset = defineDataset({
  id: 'parking_summary',
  permission: 'parking:view',
  title: 'Parking Totals',
  summary:
    'Parking money and activity over a date range, as Parking Overview counts it: Collected ' +
    '(paid exit fees, cash and non-cash; for today this is the "Collected today" figure), paid ' +
    'exits, voided stays, monthly pass payments and refunds, vehicles in the park now, and shifts ' +
    'open or waiting for cash verification. Use for "parking income", "how much did parking ' +
    'collect", "parking revenue", "how many cars are parked", "how many exits today".',
  paramsDoc: PARKING_WINDOW_DOC,
  params,
  columns: [
    { id: 'period', header: 'Period', kind: 'text' },
    {
      id: 'collected',
      header: 'Collected',
      kind: 'money',
      hint: 'paid exit fees, cash and non-cash; Parking Overview shows it as Collected today',
    },
    { id: 'paidExits', header: 'Paid Exits', kind: 'number' },
    { id: 'collectedCash', header: 'Cash', kind: 'money', hint: 'the part of Collected paid in cash' },
    { id: 'collectedNonCash', header: 'Non-cash', kind: 'money', hint: 'the part of Collected paid online' },
    { id: 'voidedStays', header: 'Voided Stays', kind: 'number' },
    { id: 'passPayments', header: 'Pass Payments', kind: 'money', hint: 'monthly pass payments, by the day paid' },
    { id: 'passPaymentCount', header: 'Pass Payment Count', kind: 'number' },
    { id: 'passRefunds', header: 'Pass Refunds', kind: 'money' },
    {
      id: 'collectedWithPasses',
      header: 'Collected With Passes',
      kind: 'money',
      hint: 'Collected plus pass payments less refunds, as the revenue chart counts it',
    },
    { id: 'inParkNow', header: 'In Park Now', kind: 'number' },
    { id: 'openShifts', header: 'Open Shifts', kind: 'number' },
    { id: 'shiftsAwaitingVerify', header: 'Cash Awaiting Verify', kind: 'number', hint: 'declared shifts' },
  ],
  defaultColumns: [
    'period',
    'collected',
    'paidExits',
    'collectedCash',
    'collectedNonCash',
    'voidedStays',
    'passPayments',
    'passPaymentCount',
    'passRefunds',
    'collectedWithPasses',
    'inParkNow',
    'openShifts',
    'shiftsAwaitingVerify',
  ],

  describe: (filters) => ['parking totals', ...describeParkingWindow(resolveParkingWindow(filters), filters.propertyId)],

  async fetch({ client, propertyScope }, filters) {
    const window = resolveParkingWindow(filters);
    const stays = parkingPropertyFilter(filters.propertyId);
    const passes = passPaymentsWhere(propertyScope, { propertyId: filters.propertyId });

    const [paid, paidByMethod, voided, passPaid, passRefunded, inPark, openShifts, awaitingVerify] =
      await Promise.all([
        client.parkingSession.aggregate({
          where: paidExitsWhere(propertyScope, window.range, stays),
          _count: { _all: true },
          _sum: { feeAmount: true },
        }),
        client.parkingSession.groupBy({
          by: ['paymentMethod'],
          where: paidExitsWhere(propertyScope, window.range, stays),
          _sum: { feeAmount: true },
        }),
        client.parkingSession.count({ where: voidedStaysWhere(propertyScope, window.range, stays) }),
        client.parkingPassPayment.aggregate({
          where: { AND: [passes, { paidAt: window.range }] },
          _count: { _all: true },
          _sum: { amount: true },
        }),
        client.parkingPassRefund.aggregate({
          where: { createdAt: window.range, payment: passes },
          _sum: { amount: true },
        }),
        client.parkingSession.count({
          where: propertyScope.parkingSessionWhere({ ...OPEN_STAY, ...stays }),
        }),
        client.parkingShift.count({
          where: propertyScope.parkingShiftWhere({ status: ParkingShiftStatus.OPEN, ...stays }),
        }),
        client.parkingShift.count({
          where: propertyScope.parkingShiftWhere({ status: ParkingShiftStatus.DECLARED, ...stays }),
        }),
      ]);

    const collected = paid._sum.feeAmount ?? ZERO;
    const cash = paidByMethod
      .filter((group) => group.paymentMethod === PaymentMethod.CASH)
      .reduce((total, group) => total.plus(group._sum.feeAmount ?? ZERO), ZERO);
    const passPayments = passPaid._sum.amount ?? ZERO;
    const passRefunds = passRefunded._sum.amount ?? ZERO;

    return [
      {
        period: window.label,
        collected: toNumber(collected),
        paidExits: paid._count._all,
        collectedCash: toNumber(cash),
        collectedNonCash: toNumber(collected.minus(cash)),
        voidedStays: voided,
        passPayments: toNumber(passPayments),
        passPaymentCount: passPaid._count._all,
        passRefunds: toNumber(passRefunds),
        collectedWithPasses: toNumber(collected.plus(passPayments).minus(passRefunds)),
        inParkNow: inPark,
        openShifts,
        shiftsAwaitingVerify: awaitingVerify,
      },
    ];
  },
});
