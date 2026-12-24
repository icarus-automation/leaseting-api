import { PaymentMethod, Prisma } from '@prisma/client';

import { manilaDayStart } from '../../../../common/utils/date.util';
import { PropertyScope } from '../../../../core/auth/property-scope';
import { limitedTo } from '../../../../core/auth/property-scope.fixture';
import { paidExitsWhere } from '../../../parking-overview/parking-collections.util';
import { parkingSummaryDataset } from './parking-summary.dataset';

const NOW = new Date('2026-12-04T03:00:00.000Z');
const PROPERTY_1 = '0b7a3f9e-1c2d-4e5f-8a9b-0c1d2e3f4a5b';
const PROPERTY_2 = '6f5e4d3c-2b1a-4f9e-8d7c-6b5a4f3e2d1c';
const decimal = (value: number) => new Prisma.Decimal(value);

function clientWith() {
  return {
    parkingSession: {
      aggregate: jest.fn().mockResolvedValue({ _count: { _all: 3 }, _sum: { feeAmount: decimal(240) } }),
      groupBy: jest.fn().mockResolvedValue([
        { paymentMethod: PaymentMethod.CASH, _sum: { feeAmount: decimal(140) } },
        { paymentMethod: PaymentMethod.ONLINE, _sum: { feeAmount: decimal(100) } },
      ]),
      count: jest.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(4),
    },
    parkingPassPayment: {
      aggregate: jest.fn().mockResolvedValue({ _count: { _all: 1 }, _sum: { amount: decimal(1_500) } }),
    },
    parkingPassRefund: { aggregate: jest.fn().mockResolvedValue({ _sum: { amount: decimal(500) } }) },
    parkingShift: { count: jest.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(1) },
  };
}

describe('parkingSummaryDataset', () => {
  beforeEach(() => jest.useFakeTimers({ now: NOW }));
  afterEach(() => jest.useRealTimers());

  it("counts today's Collected with Parking Overview's own query, and passes apart", async () => {
    const client = clientWith();

    const read = await parkingSummaryDataset.run(
      { client: client as never, organizationId: 'org-1', propertyScope: PropertyScope.ALL },
      { period: 'today' },
      25,
    );

    expect(client.parkingSession.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: paidExitsWhere(PropertyScope.ALL, { gte: manilaDayStart(NOW) }, {}) }),
    );
    expect(read.rows).toEqual([
      {
        period: 'today, Dec 4, 2026',
        collected: 240,
        paidExits: 3,
        collectedCash: 140,
        collectedNonCash: 100,
        voidedStays: 1,
        passPayments: 1_500,
        passPaymentCount: 1,
        passRefunds: 500,
        collectedWithPasses: 1_240,
        inParkNow: 4,
        openShifts: 2,
        shiftsAwaitingVerify: 1,
      },
    ]);
    expect(read.applied).toEqual(['parking totals', 'today, Dec 4, 2026']);
  });

  it("reads only within the asker's properties, and one property when asked", async () => {
    const client = clientWith();
    const scope = limitedTo(PROPERTY_1, PROPERTY_2);

    await parkingSummaryDataset.run(
      { client: client as never, organizationId: 'org-1', propertyScope: scope },
      { period: 'yesterday', propertyId: PROPERTY_1 },
      25,
    );

    const [[{ where }]] = client.parkingSession.aggregate.mock.calls as [{ where: unknown }][];
    expect(JSON.stringify(where)).toContain(`"propertyId":{"in":["${PROPERTY_1}","${PROPERTY_2}"]}`);
    expect(JSON.stringify(where)).toContain(`"terminal":{"propertyId":"${PROPERTY_1}"}`);
    const [[{ where: passWhere }]] = client.parkingPassPayment.aggregate.mock.calls as [{ where: unknown }][];
    expect(JSON.stringify(passWhere)).toContain(PROPERTY_2);
    // By the day paid, as the revenue chart counts pass money.
    expect(JSON.stringify(passWhere)).toContain('{"paidAt":{"gte":');
  });
});
