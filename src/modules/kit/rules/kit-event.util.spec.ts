import { Prisma } from '@prisma/client';

import { groupOverdueRentByTenant, rentOverdueKey, type OverdueRentBill } from './kit-event.util';

describe('groupOverdueRentByTenant', () => {
  const bill = (overrides: Partial<OverdueRentBill> = {}): OverdueRentBill => ({
    tenantId: 'tenant-1',
    tenantName: 'Maria Santos',
    unitNo: '102',
    propertyId: 'property-1',
    daysOverdue: 31,
    outstanding: new Prisma.Decimal(3000),
    ...overrides,
  });

  it('merges two overdue bills for the same tenant into one row', () => {
    const groups = groupOverdueRentByTenant([
      bill({ daysOverdue: 31, outstanding: new Prisma.Decimal(3000) }),
      bill({ daysOverdue: 62, outstanding: new Prisma.Decimal(4500) }),
    ]);

    expect(groups).toHaveLength(1);
    expect(groups[0].dedupeKey).toBe(rentOverdueKey('tenant-1'));
  });

  it('prefers the strongest fact: the oldest bill sets the days-overdue figure', () => {
    const [group] = groupOverdueRentByTenant([
      bill({ daysOverdue: 31 }),
      bill({ daysOverdue: 62 }),
    ]);

    expect(group.daysOverdue).toBe(62);
  });

  it('sums outstanding across the tenant\'s overdue bills rather than picking one', () => {
    const [group] = groupOverdueRentByTenant([
      bill({ outstanding: new Prisma.Decimal(3000) }),
      bill({ outstanding: new Prisma.Decimal(4500) }),
    ]);

    expect(group.outstanding.toNumber()).toBe(7500);
  });

  it('keeps different tenants as separate rows', () => {
    const groups = groupOverdueRentByTenant([
      bill({ tenantId: 'tenant-1' }),
      bill({ tenantId: 'tenant-2', tenantName: 'Juan Dela Cruz', unitNo: '205' }),
    ]);

    expect(groups).toHaveLength(2);
    expect(groups.map((group) => group.tenantId).sort()).toEqual(['tenant-1', 'tenant-2']);
  });

  it('lists every property the tenant owes rent at, once each, for property limits', () => {
    const [group] = groupOverdueRentByTenant([
      bill({ propertyId: 'property-b' }),
      bill({ propertyId: 'property-a' }),
      bill({ propertyId: 'property-b' }),
    ]);

    expect(group.propertyIds).toEqual(['property-a', 'property-b']);
  });

  it('returns nothing for an empty bill list', () => {
    expect(groupOverdueRentByTenant([])).toEqual([]);
  });
});
