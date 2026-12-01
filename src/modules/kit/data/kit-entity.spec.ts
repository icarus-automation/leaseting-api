import { BillType, Prisma } from '@prisma/client';

import { billEntity, leaseEntity, propertyEntity, tenantEntity, unitEntity } from './kit-entity';

const TODAY = new Date('2026-12-01T00:00:00.000Z');

describe('billEntity', () => {
  const bill = {
    id: 'bill-1',
    type: BillType.OTHER,
    chargeName: 'Late fee',
    dueDate: new Date('2026-11-25T00:00:00.000Z'),
    amount: new Prisma.Decimal('12500'),
    asOf: TODAY,
  };

  it('labels the bill as the bills page does, with its due day and amount', () => {
    expect(billEntity({ ...bill, paid: false })).toEqual({
      type: 'bill',
      id: 'bill-1',
      label: 'Late fee · due 25 Nov 2026',
      sublabel: '₱12,500',
      status: 'OVERDUE',
    });
  });

  it('is unpaid before its due day, paid once settled, and falls back to the type label', () => {
    expect(billEntity({ ...bill, dueDate: TODAY, paid: false }).status).toBe('UNPAID');
    expect(billEntity({ ...bill, paid: true }).status).toBe('PAID');
    expect(billEntity({ ...bill, type: BillType.PARKING_PASS, chargeName: null, paid: false }).label).toBe(
      'Parking pass · due 25 Nov 2026',
    );
  });
});

describe('leaseEntity', () => {
  const lease = {
    id: 'lease-1',
    unitNo: '3B',
    residentName: 'Juan Dela Cruz',
    startDate: new Date('2026-01-01T00:00:00.000Z'),
    endDate: new Date('2026-12-31T00:00:00.000Z'),
    terminatedAt: null,
    today: TODAY,
  };

  it.each([
    [{}, 'ACTIVE'],
    [{ startDate: new Date('2027-01-01T00:00:00.000Z'), endDate: new Date('2027-12-31T00:00:00.000Z') }, 'UPCOMING'],
    [{ endDate: new Date('2026-11-30T00:00:00.000Z') }, 'EXPIRED'],
    [{ terminatedAt: new Date('2026-06-01T00:00:00.000Z') }, 'TERMINATED'],
  ])('reads %o as %s', (change, status) => {
    expect(leaseEntity({ ...lease, ...change })).toEqual({
      type: 'lease',
      id: 'lease-1',
      label: 'Lease · Unit 3B',
      sublabel: 'Juan Dela Cruz',
      status,
    });
  });
});

describe('unit, tenant and property entities', () => {
  it('gives a unit its property, since it opens inside it', () => {
    expect(unitEntity({ id: 'u-1', unitNo: '3B', propertyId: 'p-1', propertyName: 'Aleevia Carter', occupied: false })).toEqual({
      type: 'unit',
      id: 'u-1',
      label: 'Unit 3B',
      sublabel: 'Aleevia Carter',
      status: 'VACANT',
      propertyId: 'p-1',
    });
  });

  it('labels a tenant by name and unit, and a property by name and city', () => {
    expect(tenantEntity({ id: 't-1', name: 'Juan Dela Cruz', unitNo: '3B' })).toEqual({
      type: 'tenant',
      id: 't-1',
      label: 'Juan Dela Cruz',
      sublabel: 'Unit 3B',
    });
    expect(propertyEntity({ id: 'p-1', name: 'Aleevia Carter', city: 'Makati' })).toEqual({
      type: 'property',
      id: 'p-1',
      label: 'Aleevia Carter',
      sublabel: 'Makati',
    });
  });
});
