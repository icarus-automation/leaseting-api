import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CalendarService, plannedMoveIn } from './calendar.service';
import { CalendarQueryDTO } from './dto/calendar-query.dto';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('CalendarService', () => {
  const client = {
    lease: { findMany: jest.fn() },
    bill: { findMany: jest.fn() },
    residentOnboarding: { findMany: jest.fn() },
    property: { findMany: jest.fn() },
  };
  const service = new CalendarService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    propertyScopeServiceFor(),
  );
  const resident = { id: 'resident-1', firstName: 'Mina', lastName: 'Santos' };
  const unit = { id: 'unit-1', unitNo: '4B', property: { id: 'property-1', name: 'Mabini Residences' } };
  const range = { start: '2026-09-01', end: '2026-10-01' };
  const lease = {
    id: 'lease-1', startDate: new Date('2026-09-01'), endDate: new Date('2026-09-30'),
    terminatedAt: null, resident, unit,
  };
  const bill = {
    id: 'bill-1', type: 'RENT', chargeName: null, dueDate: new Date('2026-09-05'), status: 'UNPAID',
    amount: new Prisma.Decimal('8000.25'), payments: [{ amount: new Prisma.Decimal('2000.10') }],
    leaseId: 'lease-1', resident, lease: { unit },
  };
  const onboarding = {
    id: 'walk-1', resident, unit,
    stepsState: { overview: { completedAt: '2026-08-25', data: { startDate: '2026-09-10' } } },
  };

  beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers().setSystemTime(new Date('2026-09-04T16:30:00Z'));
    client.lease.findMany.mockResolvedValue([]);
    client.bill.findMany.mockResolvedValue([]);
    client.residentOnboarding.findMany.mockResolvedValue([]);
    client.property.findMany.mockResolvedValue([]);
  });
  afterEach(() => jest.useRealTimers());

  it('projects dated source records with stable identities and exact source references', async () => {
    client.lease.findMany.mockResolvedValue([lease]);
    client.bill.findMany.mockResolvedValue([bill]);
    client.residentOnboarding.findMany.mockResolvedValue([onboarding]);
    const result = await service.getEvents(range);
    expect(result.today).toBe('2026-09-05');
    expect(result.timeZone).toBe('Asia/Manila');
    expect(result.events.map((event) => [event.id, event.date, event.status])).toEqual([
      ['lease-start:lease-1', '2026-09-01', 'COMPLETED'],
      ['bill-due:bill-1', '2026-09-05', 'TODAY'],
      ['move-in:walk-1', '2026-09-10', 'IN_PROGRESS'],
      ['lease-end:lease-1', '2026-09-30', 'UPCOMING'],
    ]);
    expect(result.events[1]).toMatchObject({
      sourceId: 'bill-1', leaseId: 'lease-1', amount: '8000.25', balance: '6000.15',
      resident: { id: 'resident-1', name: 'Mina Santos' }, property: unit.property,
    });
  });

  it('bounds every source by organization, property and the requested exclusive range', async () => {
    await service.getEvents({ ...range, propertyId: 'property-1' });
    expect(client.lease.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ organizationId: 'org-1', unit: { propertyId: 'property-1' } }) as unknown,
    }));
    const [[leaseQuery]] = client.lease.findMany.mock.calls as [[{ where: { OR: unknown[] } }]];
    expect(leaseQuery.where.OR).toContainEqual({ endDate: { gte: new Date(range.start), lt: new Date(range.end) } });
    expect(leaseQuery.where.OR).toContainEqual({ terminatedAt: {
      gte: new Date('2026-08-31T16:00:00Z'), lt: new Date('2026-09-30T16:00:00Z'),
    } });
    expect(client.bill.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        organizationId: 'org-1', status: { not: 'CANCELLED' },
        dueDate: { gte: new Date(range.start), lt: new Date(range.end) },
        OR: [
          { lease: { unit: { propertyId: 'property-1' } } },
          { ownership: { unit: { propertyId: 'property-1' } } },
        ],
      },
      select: expect.objectContaining({ payments: { where: { voidedAt: null }, select: { amount: true } } }) as unknown,
    }));
    const [[walkQuery]] = client.residentOnboarding.findMany.mock.calls as [[{ where: { OR: unknown[] } }]];
    expect(walkQuery.where).toMatchObject({
      organizationId: 'org-1', status: 'IN_PROGRESS', leaseId: null,
      unit: { propertyId: 'property-1', isArchived: false, property: { isArchived: false } },
    });
    expect(walkQuery.where.OR).toEqual(['overview', 'lease-terms'].map((step) => ({
      stepsState: { path: [step, 'data', 'startDate'], gte: range.start, lt: range.end },
    })));
  });

  it('reads every bill due in the range, not only lease bills, when no property is picked', async () => {
    await service.getEvents(range);
    expect(client.bill.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        organizationId: 'org-1', status: { not: 'CANCELLED' },
        dueDate: { gte: new Date(range.start), lt: new Date(range.end) },
      },
    }));
  });

  it('does not produce a milestone outside the range just because its lease was fetched', async () => {
    client.lease.findMany.mockResolvedValue([{ ...lease, endDate: new Date('2026-10-01') }]);
    client.residentOnboarding.findMany.mockResolvedValue([{ ...onboarding,
      stepsState: { overview: { data: { startDate: '2026-10-01' } } },
    }]);
    expect((await service.getEvents(range)).events.map((event) => event.type)).toEqual(['LEASE_START']);
  });

  it('places early termination on its Manila day and suppresses the cancelled scheduled end', async () => {
    client.lease.findMany.mockResolvedValue([{ ...lease, terminatedAt: new Date('2026-09-04T18:00:00Z') }]);
    const events = (await service.getEvents(range)).events;
    expect(events.find((event) => event.type === 'LEASE_END')).toMatchObject({
      date: '2026-09-05', title: 'Lease terminated', status: 'TERMINATED',
    });
    expect(events.some((event) => event.date === '2026-09-30')).toBe(false);
  });

  it('does not announce a future start for a lease terminated before it began', async () => {
    client.lease.findMany.mockResolvedValue([{ ...lease, startDate: new Date('2026-09-10'),
      terminatedAt: new Date('2026-09-04T18:00:00Z'),
    }]);
    expect((await service.getEvents(range)).events.map((event) => event.type)).toEqual(['LEASE_END']);
  });

  it('keeps legacy PAID bills settled and clamps overpayments without rounding drift', async () => {
    client.bill.findMany.mockResolvedValue([
      { ...bill, id: 'legacy', status: 'PAID', payments: [] },
      { ...bill, id: 'overpaid', payments: [{ amount: new Prisma.Decimal(9000) }] },
    ]);
    const events = (await service.getEvents(range)).events;
    expect(events.every((event) => event.status === 'PAID' && event.balance === '0.00')).toBe(true);
  });

  it('titles a bill by its charge name, or by its type when it has none', async () => {
    const named: [string, string | null, string][] = [
      ['OTHER', 'Security Deposit', 'Security Deposit due'],
      ['OTHER', 'Late fee', 'Late fee due'],
      ['PARKING_PASS', 'Parking pass ABC 1234', 'Parking pass ABC 1234 due'],
      ['OTHER', null, 'Other Charges due'],
      ['RENT', null, 'Rent due'],
      ['ELECTRICITY', null, 'Electricity due'],
      ['WATER', null, 'Water due'],
      ['INTERNET', null, 'Internet due'],
      ['ASSOCIATION_DUES', null, 'Association Dues due'],
      ['PARKING_PASS', null, 'Parking pass due'],
    ];
    client.bill.findMany.mockResolvedValue(named.map(([type, chargeName], index) => ({ ...bill, id: `${index}`, type, chargeName })));
    expect((await service.getEvents(range)).events.map((event) => event.title)).toEqual(named.map(([, , title]) => title));
    expect(client.bill.findMany).toHaveBeenCalledWith(expect.objectContaining({
      select: expect.objectContaining({ type: true, chargeName: true }) as unknown,
    }));
  });

  it('gives each bill one status while keeping its due date unchanged on the Manila clock', async () => {
    client.bill.findMany.mockResolvedValue([
      { ...bill, id: 'late', dueDate: new Date('2026-09-04') },
      { ...bill, id: 'today' },
      { ...bill, id: 'future', dueDate: new Date('2026-09-06') },
      { ...bill, id: 'future-unpaid', dueDate: new Date('2026-09-07'), payments: [] },
      { ...bill, id: 'settled', dueDate: new Date('2026-09-08'), status: 'PAID', payments: [] },
    ]);
    expect((await service.getEvents(range)).events.map((event) => [event.date, event.status, event.statusLabel])).toEqual([
      ['2026-09-04', 'OVERDUE', 'Overdue'], ['2026-09-05', 'TODAY', 'Due today'],
      ['2026-09-06', 'DUE', 'Due'], ['2026-09-07', 'DUE', 'Due'], ['2026-09-08', 'PAID', 'Paid'],
    ]);
  });

  it.each([
    ['2026-09-04T15:59:59.999Z', '2026-09-04', 'DUE', 'Due'],
    ['2026-09-04T16:00:00.000Z', '2026-09-05', 'TODAY', 'Due today'],
    ['2026-09-05T15:59:59.999Z', '2026-09-05', 'TODAY', 'Due today'],
    ['2026-09-05T16:00:00.000Z', '2026-09-06', 'OVERDUE', 'Overdue'],
  ])('changes only the bill status at Manila midnight: %s', async (instant, today, status, statusLabel) => {
    jest.setSystemTime(new Date(instant));
    client.bill.findMany.mockResolvedValue([bill]);
    const result = await service.getEvents(range);
    expect(result.today).toBe(today);
    expect(result.events[0]).toMatchObject({ date: '2026-09-05', status, statusLabel, balance: '6000.15' });
  });

  it('keeps paid history settled regardless of whether its due date is past, today or future', async () => {
    client.bill.findMany.mockResolvedValue(['2026-09-04', '2026-09-05', '2026-09-06'].map((date) => ({
      ...bill, id: date, dueDate: new Date(date), status: 'PAID', payments: [],
    })));
    expect((await service.getEvents(range)).events.map((event) => [event.date, event.statusLabel])).toEqual([
      ['2026-09-04', 'Paid'], ['2026-09-05', 'Paid'], ['2026-09-06', 'Paid'],
    ]);
  });

  it('labels future lease dates as scheduled without adding a competing urgency threshold', async () => {
    client.lease.findMany.mockResolvedValue([{ ...lease, startDate: new Date('2026-09-05') }]);
    client.residentOnboarding.findMany.mockResolvedValue([onboarding]);
    expect((await service.getEvents(range)).events.map((event) => event.statusLabel)).toEqual([
      'Scheduled', 'Planned', 'Scheduled',
    ]);
  });

  it('shows a saved move-in even before the tenant is selected, but skips undated or unlinked drafts', async () => {
    client.residentOnboarding.findMany.mockResolvedValue([
      { ...onboarding, resident: null },
      { ...onboarding, id: 'undated', stepsState: {} },
      { ...onboarding, id: 'unlinked', unit: null },
    ]);
    const events = (await service.getEvents(range)).events;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ id: 'move-in:walk-1', resident: null });
  });

  it('refuses oversized results explicitly instead of silently omitting operational dates', async () => {
    client.bill.findMany.mockResolvedValue(Array.from({ length: 5001 }, () => bill));
    await expect(service.getEvents(range)).rejects.toThrow('Select a property or a shorter date range');
  });

  it.each([
    { start: '2026-09-01', end: '2026-09-01' },
    { start: '2026-10-01', end: '2026-09-01' },
    { start: '2026-01-01', end: '2027-01-01' },
    { start: '2026-02-30', end: '2026-03-31' },
    { start: 'invalid', end: '2026-09-01' },
  ])('rejects an invalid range before querying: %j', async (query) => {
    await expect(service.getEvents(query)).rejects.toBeInstanceOf(BadRequestException);
    expect(client.lease.findMany).not.toHaveBeenCalled();
  });

  it('keeps property choices scoped, including archived financial history', async () => {
    await service.getProperties();
    expect(client.property.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { organizationId: 'org-1' }, select: { id: true, name: true, isArchived: true },
    }));
  });
});

describe('calendar date contract', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true });
  const validate = (query: object) => pipe.transform(query, { type: 'query', metatype: CalendarQueryDTO });

  it.each([
    {}, { start: '2026-02-30', end: '2026-03-31' },
    { start: '2026-09-01T00:00:00Z', end: '2026-10-01' },
    { start: '2026-09-01', end: '2026-10-01', propertyId: 'not-a-uuid' },
    { start: '2026-09-01', end: '2026-10-01', organizationId: 'another-org' },
  ])('rejects malformed query %j', async (query) => {
    await expect(validate(query)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts leap days and real property identifiers', async () => {
    await expect(validate({ start: '2028-02-29', end: '2028-03-01',
      propertyId: 'c8d12a5d-f07e-4b80-b1e6-d85e5b29cb94',
    })).resolves.toBeInstanceOf(CalendarQueryDTO);
  });

  it('reads current and legacy move-in dates without changing saved steps', () => {
    const legacy = { 'lease-terms': { data: { startDate: '2026-09-12' } } };
    const snapshot = JSON.stringify(legacy);
    expect(plannedMoveIn(legacy)).toBe('2026-09-12');
    expect(JSON.stringify(legacy)).toBe(snapshot);
    expect(plannedMoveIn({ ...legacy, overview: { data: { startDate: '2026-09-14' } } })).toBe('2026-09-14');
    expect(plannedMoveIn({ overview: { data: { startDate: '2026-02-30' } } })).toBeNull();
    expect(plannedMoveIn({ overview: null })).toBeNull();
    expect(plannedMoveIn(null)).toBeNull();
  });
});
