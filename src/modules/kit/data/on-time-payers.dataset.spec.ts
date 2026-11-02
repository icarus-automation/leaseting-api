import { Prisma } from '@prisma/client';

import { PropertyScope } from '../../../core/auth/property-scope';

import { onTimePayersDataset } from './on-time-payers.dataset';

interface LeaseRef {
  resident: { id: string; firstName: string; lastName: string };
  unit: { unitNo: string; property: { name: string } };
}

const resident = (
  id: string,
  firstName: string,
  lastName: string,
  unitNo: string,
): LeaseRef => ({
  resident: { id, firstName, lastName },
  unit: { unitNo, property: { name: 'Brickstone Boarding House' } },
});

const bill = (
  lease: LeaseRef,
  dueDate: string,
  payments: { amount: number; paidOn: string }[],
) => ({
  amount: new Prisma.Decimal(5_000),
  dueDate: new Date(dueDate),
  payments: payments.map((payment) => ({
    amount: new Prisma.Decimal(payment.amount),
    paidOn: new Date(payment.paidOn),
  })),
  resident: lease.resident,
  lease: { unit: lease.unit },
});

describe('onTimePayersDataset', () => {
  it('requires every bill in all three months to be fully settled by its due date', async () => {
    const juan = resident('juan', 'Juan', 'Dela Cruz', '101');
    const maria = resident('maria', 'Maria', 'Santos', '102');
    const lauren = resident('lauren', 'Lauren', 'Tan', '103');
    const bills = [
      bill(juan, '2026-07-05', [{ amount: 5_000, paidOn: '2026-07-04' }]),
      bill(juan, '2026-08-05', [
        { amount: 2_000, paidOn: '2026-08-03' },
        { amount: 3_000, paidOn: '2026-08-05' },
      ]),
      bill(juan, '2026-09-05', [{ amount: 5_000, paidOn: '2026-09-05' }]),
      bill(maria, '2026-07-05', [{ amount: 5_000, paidOn: '2026-07-06' }]),
      bill(maria, '2026-08-05', [{ amount: 5_000, paidOn: '2026-08-05' }]),
      bill(maria, '2026-09-05', [{ amount: 5_000, paidOn: '2026-09-05' }]),
      bill(lauren, '2026-08-10', [{ amount: 5_000, paidOn: '2026-08-10' }]),
      bill(lauren, '2026-09-10', [{ amount: 5_000, paidOn: '2026-09-10' }]),
    ];
    const client = { bill: { findMany: jest.fn().mockResolvedValue(bills) } };

    const read = await onTimePayersDataset.run(
      { client: client as never, organizationId: 'org-1', propertyScope: PropertyScope.ALL },
      { asOf: '2026-09-26' },
      25,
    );

    expect(read.rows).toEqual([
      expect.objectContaining({
        residentName: 'Juan Dela Cruz',
        unitNo: '101',
        billsReviewed: 3,
        amountPaid: 15_000,
        latestDueDate: new Date('2026-09-05'),
        latestPaidOn: new Date('2026-09-05'),
      }),
    ]);
  });

  it('never returns another organization’s payment history', async () => {
    const juan = resident('juan', 'Juan', 'Dela Cruz', '101');
    const otherOrganizationBills = [
      bill(juan, '2026-07-05', [{ amount: 5_000, paidOn: '2026-07-04' }]),
      bill(juan, '2026-08-05', [{ amount: 5_000, paidOn: '2026-08-04' }]),
      bill(juan, '2026-09-05', [{ amount: 5_000, paidOn: '2026-09-04' }]),
    ];
    const client = {
      bill: {
        findMany: jest.fn(({ where }: { where: { organizationId?: string } }) =>
          Promise.resolve(where.organizationId === 'org-2' ? [] : otherOrganizationBills),
        ),
      },
    };

    const read = await onTimePayersDataset.run(
      { client: client as never, organizationId: 'org-2', propertyScope: PropertyScope.ALL },
      { asOf: '2026-09-26' },
      25,
    );

    expect(read.rows).toEqual([]);
  });
});
