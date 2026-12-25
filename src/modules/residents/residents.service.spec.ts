import { ConflictException, NotFoundException } from '@nestjs/common';
import { AuditAction, AuditTargetType, PricingBasis, Prisma } from '@prisma/client';

import { closeNameQueries } from '../../core/database/close-names.fixture';
import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { ResidentsService } from './residents.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('ResidentsService', () => {
  const closeCandidates: { id: string; name: string; email: string | null }[] = [];
  const client = {
    ...closeNameQueries(() => closeCandidates),
    resident: { create: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn(), count: jest.fn() },
    lease: { findFirst: jest.fn() },
    bill: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const storage = {
    uploadObject: jest.fn(),
    deleteObject: jest.fn(),
    publicUrl: jest.fn((key: string | null) => (key ? `https://cdn.test/${key}` : null)),
  };

  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({ ...client, $executeRaw: jest.fn() })),
  };
  const audit = { record: jest.fn().mockResolvedValue(undefined) };

  const service = new ResidentsService(
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    propertyScopeServiceFor(),
    prisma as unknown as PrismaService,
    audit as never,
  );

  const baseResident = {
    id: 'resident-1',
    firstName: 'Mark Anthony',
    lastName: 'Bello',
    email: 'ma.bello@gmail.com',
    contactNo: '09947639238',
    photoKey: null,
    notes: null,
    isArchived: false,
    organizationId: 'org-1',
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  beforeEach(() => jest.clearAllMocks());

  it('stamps the caller organization on create', async () => {
    client.resident.create.mockResolvedValue(baseResident);

    await service.createResident(
      { firstName: 'Mark Anthony', lastName: 'Bello', contactNo: '09947639238' },
      undefined,
    );

    expect(client.resident.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ organizationId: 'org-1' }) as object }),
    );
  });

  it('cleans up an uploaded photo when the create fails', async () => {
    storage.uploadObject.mockResolvedValue('residents/photo.png');
    client.resident.create.mockRejectedValue(new Error('boom'));

    await expect(
      service.createResident(
        { firstName: 'A', lastName: 'B', contactNo: '09170000000' },
        { buffer: Buffer.from(''), originalname: 'p.png', mimetype: 'image/png' } as Express.Multer.File,
      ),
    ).rejects.toBeInstanceOf(Error);
    expect(storage.deleteObject).toHaveBeenCalledWith('residents/photo.png');
  });

  it('filters name search case-insensitively, every word in the first name, last name or email', async () => {
    client.resident.findMany.mockResolvedValue([]);
    client.resident.count.mockResolvedValue(0);

    await service.getAllResidents({ page: 1, limit: 10, q: 'Juan  Bello' });

    const wordMatch = (word: string) => ({
      OR: [
        { OR: [{ firstName: { contains: word, mode: 'insensitive' } }, { lastName: { contains: word, mode: 'insensitive' } }] },
        { email: { contains: word, mode: 'insensitive' } },
      ],
    });
    expect(client.resident.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ AND: [{ AND: [wordMatch('juan'), wordMatch('bello')] }] }) as object,
      }),
    );
  });

  it('keeps the name search when a property is picked too', async () => {
    client.resident.findMany.mockResolvedValue([]);
    client.resident.count.mockResolvedValue(0);

    await service.getAllResidents({
      page: 1,
      limit: 10,
      q: 'bello',
      propertyId: '6f1c2c64-8a4f-4c1e-9d3e-2b7a0d1e5f10',
    });

    const where = (client.resident.findMany.mock.calls as [[{ where: { AND: object[]; OR?: unknown } }]])[0][0].where;
    expect(where.OR).toBeUndefined();
    expect(where.AND).toHaveLength(2);
    expect(JSON.stringify(where.AND[0])).toContain('bello');
    expect(JSON.stringify(where.AND[1])).toContain('6f1c2c64-8a4f-4c1e-9d3e-2b7a0d1e5f10');
  });

  describe('with a misspelled word', () => {
    beforeEach(() => {
      closeCandidates.push(
        { id: 'resident-close', name: 'Maria Pasiliao', email: null },
        { id: 'resident-far', name: 'Maria Pascual', email: null },
      );
      client.resident.count.mockResolvedValueOnce(1).mockResolvedValueOnce(1);
      client.resident.findMany
        .mockResolvedValueOnce([{ ...baseResident, id: 'resident-exact' }])
        .mockResolvedValueOnce([{ ...baseResident, id: 'resident-close' }]);
    });

    afterEach(() => {
      closeCandidates.length = 0;
    });

    it('lists tenants that match as typed, then the close ones, and counts both', async () => {
      const { data, meta } = await service.getAllResidents({ page: 1, limit: 10, q: 'pasilao' });

      expect(data.map((resident) => resident.id)).toEqual(['resident-exact', 'resident-close']);
      expect(meta).toEqual({ total: 2, page: 1, limit: 10, lastPage: 1 });
    });

    it('reads only close names the caller may see, under the same filters', async () => {
      await service.getAllResidents({ page: 1, limit: 10, q: 'pasilao', scope: 'archived' });

      const [[exact], [close]] = client.resident.findMany.mock.calls as [{ where: object; take: number }][];
      expect(exact.where).toMatchObject({ isArchived: true });
      expect(close).toMatchObject({ where: { isArchived: true }, skip: 0, take: 9 });
      expect(JSON.stringify(close.where)).toContain('{"id":{"in":["resident-close"]}}');
    });
  });

  it('rejects archiving a tenant with an active lease', async () => {
    client.resident.findFirst.mockResolvedValue(baseResident);
    client.lease.findFirst.mockResolvedValue({ id: 'lease-1' });

    await expect(service.archiveResident('resident-1')).rejects.toBeInstanceOf(ConflictException);
    expect(client.resident.update).not.toHaveBeenCalled();
  });

  describe('restoreResident', () => {
    const staff = { id: 'user-staff', name: 'Leaseting Admin', email: 'admin@leaseting.com' };

    it('brings an archived tenant back and records RESIDENT_RESTORED in the same transaction', async () => {
      client.resident.findFirst.mockResolvedValue({ ...baseResident, isArchived: true });
      client.resident.update.mockResolvedValue(baseResident);

      const restored = await service.restoreResident('resident-1', staff);

      expect(restored.id).toBe('resident-1');
      expect(client.resident.update).toHaveBeenCalledWith({ where: { id: 'resident-1' }, data: { isArchived: false } });
      expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ resident: client.resident }), {
        organizationId: 'org-1',
        action: AuditAction.RESIDENT_RESTORED,
        actor: staff,
        target: { type: AuditTargetType.RESIDENT, id: 'resident-1', label: 'Mark Anthony Bello' },
        before: { status: 'Archived' },
        after: { status: 'Active' },
      });
    });

    it('refuses a tenant who is not archived', async () => {
      client.resident.findFirst.mockResolvedValue(baseResident);

      await expect(service.restoreResident('resident-1', staff)).rejects.toBeInstanceOf(ConflictException);
      expect(client.resident.update).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    });

    it('404s on an unknown tenant', async () => {
      client.resident.findFirst.mockResolvedValue(null);

      await expect(service.restoreResident('missing', staff)).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  it('throws NotFound for unknown tenants', async () => {
    client.resident.findFirst.mockResolvedValue(null);

    await expect(service.getResident('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns per-sqm lease columns as numbers beside the signed monthly rent', async () => {
    client.resident.findFirst.mockResolvedValue({
      ...baseResident,
      documents: [],
      leases: [
        {
          id: 'lease-1',
          startDate: new Date('2026-01-01'),
          endDate: new Date('2027-01-01'),
          monthlyRent: new Prisma.Decimal(29575),
          rentPricingBasis: PricingBasis.PER_SQM,
          rentFloorAreaSqm: new Prisma.Decimal('45.5'),
          rentRatePerSqm: new Prisma.Decimal(650),
          dueDay: 5,
          terminatedAt: null,
          unit: { id: 'unit-1', unitNo: '108', property: { id: 'property-1', name: 'Brickstone' } },
          bills: [],
        },
      ],
    });

    const resident = await service.getResident('resident-1');

    expect(resident.leases[0].monthlyRent.toNumber()).toBe(29575);
    expect(resident.leases[0].rentPricingBasis).toBe(PricingBasis.PER_SQM);
    expect(resident.leases[0].rentFloorAreaSqm).toBe(45.5);
    expect(resident.leases[0].rentRatePerSqm).toBe(650);
  });

  it('totals the confirmed payments on each lease and ownership bill', async () => {
    const unit = { id: 'unit-1', unitNo: '108', property: { id: 'property-1', name: 'Brickstone' } };
    const bill = (id: string, payments: number[]) => ({
      id,
      type: 'ELECTRICITY',
      chargeName: null,
      amount: new Prisma.Decimal(16600),
      dueDate: new Date('2026-12-30'),
      status: 'UNPAID',
      paidAt: null,
      payments: payments.map((amount) => ({ amount: new Prisma.Decimal(amount) })),
    });
    client.resident.findFirst.mockResolvedValue({
      ...baseResident,
      documents: [],
      leases: [
        {
          id: 'lease-1',
          monthlyRent: new Prisma.Decimal(8000),
          rentPricingBasis: PricingBasis.FIXED,
          rentFloorAreaSqm: null,
          rentRatePerSqm: null,
          unit,
          bills: [bill('lease-bill', [5000, 300]), bill('untouched', [])],
        },
      ],
      ownerships: [{ id: 'ownership-1', price: null, unit, bills: [bill('dues', [1200])] }],
    });

    const resident = await service.getResident('resident-1');

    expect(resident.leases[0].bills.map((item) => item.paidAmount.toNumber())).toEqual([5300, 0]);
    expect(resident.ownerships[0].bills[0].paidAmount.toNumber()).toBe(1200);
    expect(resident.leases[0].bills[0]).not.toHaveProperty('payments');
    const [query] = client.resident.findFirst.mock.calls.at(-1) as [unknown];
    const confirmedOnly = { where: { voidedAt: null }, select: { amount: true } };
    expect(query).toHaveProperty('include.leases.select.bills.select.payments', confirmedOnly);
    expect(query).toHaveProperty('include.ownerships.select.bills.select.payments', confirmedOnly);
  });

  it('sums every unpaid bill the resident owes, read by resident rather than through their leases', async () => {
    client.resident.findFirst.mockResolvedValue({ ...baseResident, documents: [], leases: [] });
    client.bill.findMany.mockResolvedValueOnce([
      { amount: new Prisma.Decimal(4500), dueDate: new Date('2026-10-05'), payments: [] },
      { amount: new Prisma.Decimal(820), dueDate: new Date('2026-09-28'), payments: [] },
    ]);

    const resident = await service.getResident('resident-1');

    expect(client.bill.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { residentId: 'resident-1', status: 'UNPAID' } }),
    );
    expect(resident.outstandingBalance.toNumber()).toBe(5320);
    expect(resident.unpaidBillCount).toBe(2);
    expect(resident.nextDueDate).toEqual(new Date('2026-09-28'));
  });

  it('takes confirmed partial payments off the outstanding balance, never below zero per bill', async () => {
    client.resident.findFirst.mockResolvedValue({ ...baseResident, documents: [], leases: [] });
    client.bill.findMany.mockResolvedValueOnce([
      {
        amount: new Prisma.Decimal(16600),
        dueDate: new Date('2026-12-30'),
        payments: [{ amount: new Prisma.Decimal(5000) }, { amount: new Prisma.Decimal(300) }],
      },
      { amount: new Prisma.Decimal(3500), dueDate: new Date('2026-12-15'), payments: [] },
      {
        amount: new Prisma.Decimal(1000),
        dueDate: new Date('2026-12-01'),
        payments: [{ amount: new Prisma.Decimal(1200) }],
      },
    ]);

    const resident = await service.getResident('resident-1');

    const [query] = client.bill.findMany.mock.calls.at(-1) as [unknown];
    expect(query).toHaveProperty('select.payments', { where: { voidedAt: null }, select: { amount: true } });
    expect(resident.outstandingBalance.toNumber()).toBe(14800);
  });
});
