import { PaymentMethod, Prisma } from '@prisma/client';

import { manilaDayRange } from '../../common/utils/date.util';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { ParkingPassReportsService } from './parking-pass-reports.service';

describe('ParkingPassReportsService pass payments', () => {
  const client = {
    parkingPassPayment: { findMany: jest.fn() },
    parkingPassRefund: { findMany: jest.fn() },
  };
  const service = new ParkingPassReportsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
  );

  it('counts a payment entered late on the day it was paid, and says when it was entered', async () => {
    const paidAt = new Date('2026-11-20');
    const createdAt = new Date('2026-12-05T06:00:00.000Z');
    client.parkingPassPayment.findMany.mockResolvedValue([
      {
        id: 'pay-1',
        amount: new Prisma.Decimal('1500.00'),
        method: PaymentMethod.CASH,
        destinationName: null,
        billId: null,
        shiftId: null,
        periodStart: new Date('2026-11-20'),
        periodEnd: new Date('2026-12-20'),
        paidAt,
        createdAt,
        takenBy: { id: 'user-1', name: 'Ada Admin' },
        pass: {
          id: 'pass-1',
          plateDisplay: 'ABC-123',
          holderName: 'Ada Santos',
          propertyId: 'prop-a',
          property: { name: 'Brickstone' },
          vehicleType: { name: 'Car' },
        },
      },
    ]);
    client.parkingPassRefund.findMany.mockResolvedValue([]);

    const report = await service.getPassPayments({ from: '2026-11-01', to: '2026-11-30' });

    const { start, end } = manilaDayRange('2026-11-01', '2026-11-30');
    expect(client.parkingPassPayment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { AND: [{ pass: {} }, { paidAt: { gte: start, lt: end } }] } }),
    );
    expect(report.breakdowns.day.map((row) => [row.key, row.net])).toEqual([['2026-11-20', '1500.00']]);
    expect(report.rows).toEqual([
      expect.objectContaining({ at: paidAt, day: '2026-11-20', recordedAt: createdAt, source: 'office' }),
    ]);
  });
});
