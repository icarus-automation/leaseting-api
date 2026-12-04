import { ParkingSessionStatus, PaymentMethod, Prisma } from '@prisma/client';

import { nonCashByShift, shiftGateCashWhere, shiftNonCashWhere } from './shift-cash.util';

const group = (exitShiftId: string, paymentDestinationId: string, amount: string, exits: number) => ({
  exitShiftId,
  paymentDestinationId,
  _sum: { feeAmount: new Prisma.Decimal(amount) },
  _count: { _all: exits },
});

describe('shift cash and non-cash', () => {
  it('counts only cash exits toward the drawer, and only online ones as non-cash', () => {
    expect(shiftGateCashWhere(['shift-1'])).toEqual({
      exitShiftId: { in: ['shift-1'] },
      status: ParkingSessionStatus.PAID,
      paymentMethod: PaymentMethod.CASH,
    });
    expect(shiftNonCashWhere(['shift-1'])).toEqual({
      exitShiftId: { in: ['shift-1'] },
      status: ParkingSessionStatus.PAID,
      paymentMethod: PaymentMethod.ONLINE,
    });
  });

  it('totals each shift by destination, largest first, under the current names', () => {
    const names = new Map([
      ['gcash', 'GCash 0917'],
      ['bdo', 'BDO Savings'],
    ]);

    const byShift = nonCashByShift(
      [group('shift-1', 'gcash', '150.00', 2), group('shift-1', 'bdo', '400.00', 1), group('shift-2', 'gcash', '50.00', 1)],
      names,
    );

    expect(byShift.get('shift-1')).toEqual({
      nonCashTotal: '550.00',
      nonCash: [
        { destinationId: 'bdo', destinationName: 'BDO Savings', exits: 1, amount: '400.00' },
        { destinationId: 'gcash', destinationName: 'GCash 0917', exits: 2, amount: '150.00' },
      ],
    });
    expect(byShift.get('shift-2')?.nonCashTotal).toBe('50.00');
    expect(byShift.has('shift-3')).toBe(false);
  });
});
