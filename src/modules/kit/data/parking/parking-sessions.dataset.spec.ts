import { ParkingSessionStatus, PaymentMethod, Prisma } from '@prisma/client';

import { limitedTo } from '../../../../core/auth/property-scope.fixture';
import { paidExitsWhere } from '../../../parking-overview/parking-collections.util';
import { parkingSessionsDataset } from './parking-sessions.dataset';

const PROPERTY_ID = '0b7a3f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';

describe('parkingSessionsDataset', () => {
  it('reads paid exits in scope and filters for the plan actually switched at Vehicle Out', async () => {
    const propertyScope = limitedTo(PROPERTY_ID);
    const findMany = jest.fn().mockResolvedValue([
      {
        plateNumber: 'ABC 1234',
        ticketCode: 'TKT-001',
        status: ParkingSessionStatus.PAID,
        entryAt: new Date('2026-12-01T23:50:00Z'),
        exitAt: new Date('2026-12-02T03:15:00Z'),
        ratePlanName: 'Flat rate',
        ratePlanOverridden: true,
        feeAmount: new Prisma.Decimal(120),
        paymentMethod: PaymentMethod.ONLINE,
        paymentDestinationName: 'GCash',
        terminal: { name: 'Gate A', property: { name: 'Richmond Square' } },
        vehicleType: { name: 'Car' },
        exitAttendant: { name: 'Pat' },
        voidedReason: null,
      },
    ]);

    const read = await parkingSessionsDataset.run(
      { client: { parkingSession: { findMany } } as never, organizationId: 'org-1', propertyScope },
      { period: 'custom', from: '2026-12-02', to: '2026-12-02', propertyId: PROPERTY_ID, plate: 'abc', planSwitched: true },
      5,
    );

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        AND: [
          paidExitsWhere(propertyScope, {
            gte: new Date('2026-12-01T16:00:00Z'),
            lt: new Date('2026-12-02T16:00:00Z'),
          }, { terminal: { propertyId: PROPERTY_ID } }),
          { plateNumber: { contains: 'abc', mode: 'insensitive' } },
          { ratePlanOverridden: true },
        ],
      },
      take: 5,
    }));
    const [query] = findMany.mock.calls[0] as [Prisma.ParkingSessionFindManyArgs];
    expect(query.select?.ratePlanOverridden).toBe(true);
    expect(read.applied).toContain('plan switched at Vehicle Out');
    expect(read.rows).toEqual([expect.objectContaining({
      plateNumber: 'ABC 1234',
      status: 'Paid',
      exitAt: 'Dec 2, 2026 11:15 AM',
      planSwitched: 'Yes',
      ratePlan: 'Flat rate',
      fee: 120,
      attendant: 'Pat',
    })]);
    expect(read.rows[0]?.method).toContain('GCash');
  });
});
