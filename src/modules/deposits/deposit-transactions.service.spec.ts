import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { BillType, DepositTransactionType, Prisma } from '@prisma/client';

import { PropertyScope } from '../../core/auth/property-scope';
import { limitedTo, propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { dateOnlyToday } from '../../common/utils/date.util';
import { DepositTransactionsService, resolveRange } from './deposit-transactions.service';

const D = (value: number) => new Prisma.Decimal(value);

function transaction(
  id: string,
  type: DepositTransactionType,
  amount: number,
  extra: { reversedType?: DepositTransactionType; reversed?: boolean; bill?: { id: string; type: BillType; chargeName: string | null } } = {},
) {
  return {
    id,
    type,
    amount: D(amount),
    occurredOn: new Date('2026-12-10'),
    note: null,
    referenceNo: null,
    createdByName: 'Staff One',
    bill: extra.bill ?? null,
    reversedTransaction: extra.reversedType ? { type: extra.reversedType } : null,
    reversal: extra.reversed ? { id: `${id}-void` } : null,
    ledger: {
      leaseId: 'lease-1',
      lease: {
        resident: { id: 'resident-1', firstName: 'Patrick', lastName: 'Toledo' },
        unit: { unitNo: '102', property: { id: 'prop-1', name: 'Lakeview' } },
      },
    },
  };
}

describe('resolveRange', () => {
  it('runs from the first of this month to today when no range is given', () => {
    const today = dateOnlyToday();
    const { from, to } = resolveRange({});
    expect(to).toEqual(today);
    expect(from.getUTCDate()).toBe(1);
    expect(from.getUTCMonth()).toBe(today.getUTCMonth());
  });

  it('refuses a backwards range and one longer than a year, in plain words', () => {
    expect(() => resolveRange({ from: '2026-12-10', to: '2026-12-01' })).toThrow(
      new BadRequestException('The start of the range must fall on or before its end.'),
    );
    expect(() => resolveRange({ from: '2025-01-01', to: '2026-01-02' })).toThrow('Pick a range of one year or less.');
    expect(resolveRange({ from: '2025-01-01', to: '2026-01-01' })).toEqual({
      from: new Date('2025-01-01'),
      to: new Date('2026-01-01'),
    });
  });
});

describe('DepositTransactionsService', () => {
  const findMany = jest.fn();
  const service = (scope: PropertyScope = PropertyScope.ALL) =>
    new DepositTransactionsService({ client: { depositTransaction: { findMany } } } as never, propertyScopeServiceFor(scope));

  beforeEach(() => {
    findMany.mockReset();
  });

  it('lists every movement in the range with its effect, and nets voids out of the totals', async () => {
    findMany.mockResolvedValue([
      transaction('void-1', DepositTransactionType.REVERSAL, 2000, { reversedType: DepositTransactionType.APPLY_TO_BILL }),
      transaction('apply-1', DepositTransactionType.APPLY_TO_BILL, 5000, {
        reversed: true,
        bill: { id: 'bill-9', type: BillType.RENT, chargeName: null },
      }),
      transaction('refund-1', DepositTransactionType.REFUND, 1000),
      transaction('hold-1', DepositTransactionType.HOLD, 15000, {
        bill: { id: 'dep-1', type: BillType.OTHER, chargeName: 'Security Deposit' },
      }),
    ]);

    const report = await service().getReport({ from: '2026-12-01', to: '2026-12-19' });

    expect(report.from).toBe('2026-12-01');
    expect(report.to).toBe('2026-12-19');
    expect(report.rows.map((row) => [row.type, row.effect, row.reversedType, row.isReversed])).toEqual([
      [DepositTransactionType.REVERSAL, '2000.00', DepositTransactionType.APPLY_TO_BILL, false],
      [DepositTransactionType.APPLY_TO_BILL, '-5000.00', null, true],
      [DepositTransactionType.REFUND, '-1000.00', null, false],
      [DepositTransactionType.HOLD, '15000.00', null, false],
    ]);
    expect(report.rows[3]).toMatchObject({
      residentName: 'Patrick Toledo',
      propertyName: 'Lakeview',
      unitNo: '102',
      bill: { id: 'dep-1', label: 'Security Deposit' },
    });
    expect(report.totals).toEqual({ count: 4, received: '15000.00', applied: '3000.00', refunded: '1000.00', netChange: '11000.00' });
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { occurredOn: { gte: new Date('2026-12-01'), lte: new Date('2026-12-19') }, ledger: { lease: {} } },
      }),
    );
  });

  it('keeps a limited member to their properties, and refuses a property outside them', async () => {
    findMany.mockResolvedValue([]);

    await service(limitedTo('prop-1')).getReport({ from: '2026-12-01', to: '2026-12-19', propertyId: 'prop-1' });
    const [[{ where }]] = findMany.mock.calls as [[{ where: { ledger: { lease: Prisma.LeaseWhereInput } } }]];
    expect(where.ledger.lease).toEqual(limitedTo('prop-1').leaseWhere({ unit: { propertyId: 'prop-1' } }));
    expect(JSON.stringify(where.ledger.lease)).toContain('prop-1');

    await expect(service(limitedTo('prop-1')).getReport({ propertyId: 'prop-2' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('scopes a limited member even without a property picked', async () => {
    findMany.mockResolvedValue([]);
    await service(limitedTo('prop-1', 'prop-3')).getReport({});
    const [[{ where }]] = findMany.mock.calls as [[{ where: { ledger: { lease: Prisma.LeaseWhereInput } } }]];
    expect(where.ledger.lease).toEqual(limitedTo('prop-1', 'prop-3').leaseWhere({}));
    expect(where.ledger.lease).not.toEqual({});
  });
});
