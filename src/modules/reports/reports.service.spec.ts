import { Prisma } from '@prisma/client';

import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';
import { RevenueBasis } from './dto/revenue-by-resident-query.dto';
import { ReportsService } from './reports.service';

/** Revenue reports leave refundable deposits out: they are held for the tenant, not earned. */
describe('ReportsService revenue excludes deposits', () => {
  const client = {
    payment: { findMany: jest.fn().mockResolvedValue([]) },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn((query: Prisma.Sql) => query.sql.replace(/\s+/g, ' ')),
    $transaction: jest.fn().mockResolvedValue([1, []]),
  };
  const service = new ReportsService({ client, organizationId: 'org-1' } as never, propertyScopeServiceFor());
  const whereOf = (mock: jest.Mock) => (mock.mock.calls[0] as [{ where: Prisma.PaymentWhereInput }])[0].where;
  const sentSql = () => client.$queryRaw.mock.results[0].value as string;

  beforeEach(() => jest.clearAllMocks());

  it('Collections counts no payment on a deposit bill', async () => {
    await service.getCollections({ months: 6 });
    expect(whereOf(client.payment.findMany)).toMatchObject({ bill: { isDeposit: false }, voidedAt: null });
  });

  it('Revenue by Tenant, billed, lists no deposit bill', async () => {
    await service.getRevenueByResident({ basis: RevenueBasis.BILLED });
    expect(sentSql()).toContain("AND NOT b.is_deposit AND b.status <> 'CANCELLED'");
  });

  it('Revenue by Tenant, collected, lists no deposit payment, with or without a property filter', async () => {
    await service.getRevenueByResident({ basis: RevenueBasis.COLLECTED });
    expect(sentSql()).toContain('AND p.voided_at IS NULL AND NOT b.is_deposit');
    expect(sentSql()).not.toContain('u.property_id IN');

    client.$queryRaw.mockClear();
    await service.getRevenueByResident({ basis: RevenueBasis.COLLECTED, propertyId: 'property-1' });
    expect(sentSql()).toContain('AND p.voided_at IS NULL AND NOT b.is_deposit');
    expect(sentSql()).toContain('u.property_id IN (?)');
  });
});
