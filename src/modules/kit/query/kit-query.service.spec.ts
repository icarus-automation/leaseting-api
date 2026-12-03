import type { AiService } from '../../../core/ai/ai.service';
import { PropertyScope } from '../../../core/auth/property-scope';
import type { PropertyScopeService } from '../../../core/auth/property-scope.service';
import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { GridReferenceCacheService } from './grid-reference-cache.service';
import { KitQueryService } from './kit-query.service';

describe('KitQueryService audit log', () => {
  const object = jest.fn().mockResolvedValue({});
  const ai = { isConfigured: jest.fn().mockReturnValue(true), object } as unknown as AiService;
  const propertyScope = {
    resolve: jest.fn().mockResolvedValue(PropertyScope.ALL),
  } as unknown as PropertyScopeService;
  const tenantPrisma = {
    organizationId: 'org-1',
    client: {
      property: { findMany: jest.fn().mockResolvedValue([]) },
      chargeItem: { findMany: jest.fn().mockResolvedValue([]) },
    },
  } as unknown as TenantPrismaService;
  const service = new KitQueryService(tenantPrisma, ai, new GridReferenceCacheService(), propertyScope);

  beforeEach(() => {
    object.mockClear();
  });

  it.each([
    ['why the hourly rate of car in parking pass is 20 per hour?', { area: 'settings', q: 'hourly rate' }],
    ['rate plan changes', { area: 'settings', q: 'rate plan' }],
    ['voids', { area: 'payments', action: 'PAYMENT_VOIDED' }],
    ['role permission edits', { area: 'team', q: 'permission' }],
    ['actions by Maria', { actor: 'maria' }],
  ])('narrows "%s" instead of giving up', async (text, filters) => {
    const result = await service.parseGridQuery('audit-events', text);

    expect(result.filters).toEqual(filters);
    expect(result.chips.length).toBeGreaterThan(0);
    expect(result.unresolved).toEqual([]);
    expect(result.source).toBe('keywords');
    expect(JSON.stringify(result)).not.toContain('narrows this table');
    expect(object).not.toHaveBeenCalled();
  });
});
