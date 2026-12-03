import { Prisma } from '@prisma/client';

import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { RevenueBasis } from './dto/revenue-by-resident-query.dto';
import { ReportsService } from './reports.service';

/** Revenue reports leave refundable deposits out: they are held for the tenant, not earned. */
describe('ReportsService revenue excludes deposits', () => {
  const client = {
    payment: { findMany: jest.fn().mockResolvedValue([]) },
    bill: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const service = new ReportsService({ client, organizationId: 'org-1' } as never, propertyScopeServiceFor());
  const whereOf = (mock: jest.Mock) => (mock.mock.calls[0] as [{ where: Prisma.PaymentWhereInput & Prisma.BillWhereInput }])[0].where;

  beforeEach(() => jest.clearAllMocks());

  it('Collections counts no payment on a deposit bill', async () => {
    await service.getCollections({ months: 6 });
    expect(whereOf(client.payment.findMany)).toMatchObject({ bill: { isDeposit: false }, voidedAt: null });
  });

  it('Revenue by Tenant, billed, lists no deposit bill', async () => {
    await service.getRevenueByResident({ basis: RevenueBasis.BILLED });
    expect(whereOf(client.bill.findMany)).toMatchObject({ isDeposit: false });
  });

  it('Revenue by Tenant, collected, lists no deposit payment, with or without a property filter', async () => {
    await service.getRevenueByResident({ basis: RevenueBasis.COLLECTED });
    expect(whereOf(client.payment.findMany)).toMatchObject({ bill: { isDeposit: false } });

    client.payment.findMany.mockClear();
    await service.getRevenueByResident({ basis: RevenueBasis.COLLECTED, propertyId: 'property-1' });
    const where = whereOf(client.payment.findMany) as { bill: Record<string, unknown> };
    expect(where.bill.isDeposit).toBe(false);
    expect(Object.keys(where.bill)).toContain('OR');
  });
});
