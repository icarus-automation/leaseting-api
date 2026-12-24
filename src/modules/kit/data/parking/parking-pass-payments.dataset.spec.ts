import { PaymentMethod, Prisma } from '@prisma/client';

import { limitedTo } from '../../../../core/auth/property-scope.fixture';
import { passPaymentsWhere } from '../../../parking-overview/parking-collections.util';
import { parkingPassPaymentsDataset } from './parking-pass-payments.dataset';

const PROPERTY_ID = '0b7a3f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

describe('parkingPassPaymentsDataset', () => {
  it('scopes payments by property and payment date, and includes their coverage and refunds', async () => {
    const propertyScope = limitedTo(PROPERTY_ID);
    const findMany = jest.fn().mockResolvedValue([
      {
        paidAt: new Date('2026-12-02'),
        createdAt: new Date('2026-12-05T01:30:00Z'),
        amount: new Prisma.Decimal(3_000),
        periodStart: new Date('2027-01-01'),
        periodEnd: new Date('2027-02-28'),
        method: PaymentMethod.CASH,
        destinationName: null,
        takenBy: { name: 'Pat' },
        refunds: [{ amount: new Prisma.Decimal(400) }, { amount: new Prisma.Decimal(100) }],
        bill: null,
        pass: { holderName: 'Ari Santos', plateDisplay: 'ABC 1234', property: { name: 'Richmond Square' }, lease: null },
      },
    ]);

    const read = await parkingPassPaymentsDataset.run(
      { client: { parkingPassPayment: { findMany } } as never, organizationId: 'org-1', propertyScope },
      { period: 'custom', from: '2026-12-02', to: '2026-12-02', propertyId: PROPERTY_ID },
      5,
    );

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        AND: [
          passPaymentsWhere(propertyScope, { propertyId: PROPERTY_ID }),
          { paidAt: { gte: new Date('2026-12-01T16:00:00Z'), lt: new Date('2026-12-02T16:00:00Z') } },
        ],
      },
      orderBy: { paidAt: 'desc' },
      take: 5,
    }));
    expect(read.rows).toEqual([expect.objectContaining({
      paidOn: new Date('2026-12-02'),
      recordedAt: 'Dec 5, 2026 9:30 AM',
      holderName: 'Ari Santos',
      plate: 'ABC 1234',
      propertyName: 'Richmond Square',
      covers: 'Jan 1, 2027 to Feb 28, 2027',
      amount: 3_000,
      refunded: 500,
      takenBy: 'Pat',
    })]);
  });
});
