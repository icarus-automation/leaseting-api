import { DepositTransactionType, Prisma } from '@prisma/client';

import { PropertyScope } from '../../core/auth/property-scope';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { DepositsHeldService, leaseStatusOn } from './deposits-held.service';

const D = (value: number) => new Prisma.Decimal(value);
const { HOLD, REFUND, APPLY_TO_BILL, REVERSAL } = DepositTransactionType;

const row = (type: DepositTransactionType, amount: number, occurredOn: string, reversedType: DepositTransactionType | null = null) => ({
  type,
  amount: D(amount),
  occurredOn: new Date(occurredOn),
  reversedTransaction: reversedType ? { type: reversedType } : null,
});

const ledger = (
  leaseId: string,
  unitNo: string,
  propertyName: string,
  transactions: ReturnType<typeof row>[],
  dates: { startDate?: string; endDate?: string; terminatedAt?: string | null } = {},
) => ({
  leaseId,
  lease: {
    startDate: new Date(dates.startDate ?? '2026-01-01'),
    endDate: new Date(dates.endDate ?? '2026-12-31'),
    terminatedAt: dates.terminatedAt ? new Date(dates.terminatedAt) : null,
    resident: { id: `resident-${leaseId}`, firstName: 'Ana', lastName: leaseId },
    unit: { unitNo, property: { id: `property-${propertyName}`, name: propertyName } },
  },
  transactions,
});

describe('DepositsHeldService', () => {
  const findMany = jest.fn();
  const service = (scope: PropertyScope = PropertyScope.ALL) =>
    new DepositsHeldService({ client: { depositLedger: { findMany } } } as never, propertyScopeServiceFor(scope));

  beforeEach(() => findMany.mockReset());

  it('lists each lease still holding a deposit, with totals, sorted by property and unit', async () => {
    findMany.mockResolvedValue([
      ledger('l3', '10', 'North', [row(HOLD, 5000, '2026-02-01')]),
      ledger('l1', '2', 'North', [
        row(HOLD, 20000, '2026-01-01'),
        row(REFUND, 2000, '2026-03-01'),
        row(APPLY_TO_BILL, 3000, '2026-04-01'),
        row(REVERSAL, 3000, '2026-04-02', APPLY_TO_BILL),
      ]),
      // Fully refunded: owes nothing, so it is not listed.
      ledger('l2', '5', 'North', [row(HOLD, 8000, '2026-01-01'), row(REFUND, 8000, '2026-06-30')]),
      // Voided before anything else: nothing held.
      ledger('l4', '1', 'Annex', [row(HOLD, 1000, '2026-01-01'), row(REVERSAL, 1000, '2026-01-02', HOLD)]),
    ]);

    const report = await service().getReport({ asOf: '2026-12-03' });

    expect(report.asOf).toBe('2026-12-03');
    expect(report.rows.map((r) => [r.propertyName, r.unitNo, r.balance])).toEqual([
      ['North', '2', '18000.00'],
      ['North', '10', '5000.00'],
    ]);
    expect(report.rows[0]).toMatchObject({ held: '20000.00', refunded: '2000.00', applied: '0.00', lastActivityOn: '2026-04-02' });
    expect(report.totals).toEqual({ leaseCount: 2, held: '25000.00', refunded: '2000.00', applied: '0.00', balance: '23000.00' });
  });

  it('reads balances as of a past date and narrows to one property', async () => {
    findMany.mockResolvedValue([]);
    await service().getReport({ asOf: '2026-06-30', propertyId: 'property-1' });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { lease: { unit: { propertyId: 'property-1' } } },
        select: expect.objectContaining({
          transactions: expect.objectContaining({ where: { occurredOn: { lte: new Date('2026-06-30') } } }) as unknown,
        }) as unknown,
      }),
    );
  });

  it('refuses a property outside the caller\'s limits', async () => {
    await expect(service(PropertyScope.forMember('member', ['property-2'])).getReport({ propertyId: 'property-1' })).rejects.toThrow();
  });
});

describe('leaseStatusOn', () => {
  const lease = { startDate: new Date('2026-01-01'), endDate: new Date('2026-12-31'), terminatedAt: null };
  it('says where the lease stood on the report date', () => {
    expect(leaseStatusOn(lease, new Date('2025-12-31'))).toBe('UPCOMING');
    expect(leaseStatusOn(lease, new Date('2026-06-01'))).toBe('ACTIVE');
    expect(leaseStatusOn(lease, new Date('2027-01-01'))).toBe('ENDED');
    expect(leaseStatusOn({ ...lease, terminatedAt: new Date('2026-05-01T06:00:00Z') }, new Date('2026-05-01'))).toBe('TERMINATED');
    expect(leaseStatusOn({ ...lease, terminatedAt: new Date('2026-05-01T06:00:00Z') }, new Date('2026-04-30'))).toBe('ACTIVE');
  });
});
