import { BillType, Prisma, SoaSmsStatus } from '@prisma/client';
import { Workbook } from 'exceljs';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { SmsService } from '../../core/sms/sms.service';
import { R2StorageService } from '../../core/storage/r2-storage.service';
import { SoaService } from './soa.service';
import type { SoaLine } from './soa-workbook.util';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

describe('SoaService.generateSoa', () => {
  const client = {
    lease: { findFirst: jest.fn() },
    unitOwnership: { findFirst: jest.fn() },
    bill: { findMany: jest.fn() },
    organization: { findUnique: jest.fn() },
    soaStatement: { create: jest.fn(), findMany: jest.fn(), count: jest.fn() },
    smsLog: { create: jest.fn() },
  };
  const transactionClient = {
    $executeRaw: jest.fn(),
    soaCounter: { upsert: jest.fn() },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(transactionClient)),
  };
  const storage = {
    uploadObject: jest.fn(),
    deleteObject: jest.fn(),
  };
  const sms = {
    isConfigured: false,
    sendSms: jest.fn(),
  };

  const service = new SoaService(
    prisma as unknown as PrismaService,
    { client, organizationId: 'org-1' } as unknown as TenantPrismaService,
    storage as unknown as R2StorageService,
    sms as unknown as SmsService,
    propertyScopeServiceFor(),
  );

  beforeEach(() => {
    jest.clearAllMocks();
    client.organization.findUnique.mockResolvedValue({ name: 'Lease Linq' });
    transactionClient.soaCounter.upsert.mockResolvedValue({ value: 1 });
    storage.uploadObject.mockResolvedValue('soa/SOA-2026-0001.xlsx');
    client.soaStatement.create.mockImplementation(({ data }: { data: Record<string, unknown> }) => ({
      id: 'statement-1',
      ...data,
      smsStatus: SoaSmsStatus.NOT_SENT,
      createdAt: new Date('2026-08-22T00:00:00Z'),
      organizationId: 'org-1',
      lease: data['leaseId']
        ? {
            id: 'lease-1',
            resident: { id: 'resident-1', firstName: 'Mina', lastName: 'Santos' },
            unit: {
              id: 'unit-1',
              unitNo: 'B2',
              property: { id: 'property-1', name: 'Sunset Residences' },
            },
          }
        : null,
      ownership: data['ownershipId']
        ? {
            id: 'ownership-1',
            resident: { id: 'owner-1', firstName: 'Elena', lastName: 'Cruz' },
            unit: {
              id: 'unit-301',
              unitNo: '301',
              property: { id: 'property-1', name: 'Sunset Residences' },
            },
          }
        : null,
    }));
  });

  it('filters the statement list by search, property, SMS status and statement dates', async () => {
    client.soaStatement.findMany.mockResolvedValue([]);
    client.soaStatement.count.mockResolvedValue(0);

    await service.getAllSoaStatements({
      page: 1,
      limit: 10,
      q: 'santos',
      propertyId: 'property-1',
      residentId: 'resident-1',
      smsStatus: SoaSmsStatus.FAILED,
      statementFrom: '2026-11-01',
      statementTo: '2026-11-30',
    });

    const either = (where: object) => ({ OR: [{ lease: where }, { ownership: where }] });
    expect(client.soaStatement.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          smsStatus: SoaSmsStatus.FAILED,
          statementDate: { gte: new Date('2026-11-01'), lte: new Date('2026-11-30') },
          AND: [
            either({ residentId: 'resident-1' }),
            either({ unit: { propertyId: 'property-1' } }),
            {
              AND: [
                {
                  OR: [
                    { soaNo: { contains: 'santos', mode: 'insensitive' } },
                    either({ resident: { OR: [{ firstName: { contains: 'santos', mode: 'insensitive' } }, { lastName: { contains: 'santos', mode: 'insensitive' } }] } }),
                    either({ unit: { unitNo: { contains: 'santos', mode: 'insensitive' } } }),
                  ],
                },
              ],
            },
          ],
        },
      }),
    );
  });

  it('refuses a reversed statement window', async () => {
    await expect(
      service.getAllSoaStatements({ page: 1, limit: 10, statementFrom: '2026-12-01', statementTo: '2026-11-01' }),
    ).rejects.toThrow('The start date must be on or before the end date.');
  });

  it('snapshots a multi-line monthly charge on a rent line even when the bill is partially paid', async () => {
    client.lease.findFirst.mockResolvedValue(
      leaseRow([
        { name: 'Monthly Rent', billType: BillType.RENT, amount: 6500 },
        { name: 'Parking', billType: BillType.OTHER, description: 'Slot B2', amount: 1500 },
      ]),
    );
    client.bill.findMany.mockResolvedValue([rentBill([new Prisma.Decimal(1000)])]);

    const statement = await service.generateSoa(
      'lease-1',
      { billIds: ['bill-1'], sendSms: false },
      'Ada Lovelace',
    );

    const [line] = storedLines();
    expect(line).toEqual({
      kind: 'flat',
      label: 'Rent',
      description: 'Rent due 2026-08-31',
      dueDate: '2026-08-31',
      netDue: '7000.00',
      breakdown: [
        { label: 'Monthly Rent', amount: '6500.00' },
        { label: 'Parking · Slot B2', amount: '1500.00' },
      ],
    });
    expect(statement.lines).toEqual([line]);
  });

  it('leaves breakdown absent when the lease has no rent charge snapshot', async () => {
    client.lease.findFirst.mockResolvedValue(leaseRow(null));
    client.bill.findMany.mockResolvedValue([rentBill([])]);

    await service.generateSoa('lease-1', { billIds: ['bill-1'], sendSms: false }, 'Ada Lovelace');

    expect(storedLines()[0]).not.toHaveProperty('breakdown');
  });

  it('generates an ownership SOA from ordinary owner dues and utility bills', async () => {
    client.unitOwnership.findFirst.mockResolvedValue({
      id: 'ownership-1',
      resident: {
        id: 'owner-1',
        firstName: 'Elena',
        lastName: 'Cruz',
        contactNo: '09170000001',
      },
      unit: { unitNo: '301', propertyId: 'property-1', property: { name: 'Sunset Residences' } },
    });
    client.bill.findMany.mockResolvedValue([{
      ...rentBill([]),
      type: BillType.ASSOCIATION_DUES,
      amount: new Prisma.Decimal(1500),
    }]);

    const statement = await service.generateOwnershipSoa(
      'ownership-1',
      { billIds: ['bill-1'], sendSms: false },
      'Ada Lovelace',
    );

    expect(client.bill.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ ownershipId: 'ownership-1', status: 'UNPAID' }) as object,
      }),
    );
    expect(client.soaStatement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ leaseId: null, ownershipId: 'ownership-1' }) as object,
      }),
    );
    expect(statement.ownership?.id).toBe('ownership-1');
    expect(statement.lease).toBeNull();
  });

  it('itemizes a utility bill from the amounts stored on it, not from its rates', async () => {
    client.lease.findFirst.mockResolvedValue(leaseRow(null));
    client.bill.findMany.mockResolvedValue([utilityBill([])]);

    await service.generateSoa('lease-1', { billIds: ['bill-1'], sendSms: false }, 'Ada Lovelace');

    expect(storedLines()[0]).toEqual({
      kind: 'utility',
      label: 'Electricity',
      coveredPeriod: '2026-07-01 to 2026-07-31',
      previousReading: '3391.00',
      presentReading: '3534.00',
      consumed: '143.00',
      multiplier: '12.91',
      breakdown: [
        { label: 'Subtotal', amount: '1846.13' },
        { label: 'Admin fee', amount: '92.31' },
        { label: 'VAT (12%)', amount: '232.61' },
        { label: 'Total', amount: '2171.05' },
      ],
      netDue: '2171.05',
    });
  });

  it('adds what is already paid as a minus under a partly paid utility bill', async () => {
    client.lease.findFirst.mockResolvedValue(leaseRow(null));
    client.bill.findMany.mockResolvedValue([utilityBill([new Prisma.Decimal('1000')])]);

    await service.generateSoa('lease-1', { billIds: ['bill-1'], sendSms: false }, 'Ada Lovelace');

    const [line] = storedLines();
    expect(line.kind === 'utility' && line.breakdown.slice(-2)).toEqual([
      { label: 'Total', amount: '2171.05' },
      { label: 'Paid', amount: '-1000.00' },
    ]);
    expect(line.netDue).toBe('1171.05');
  });

  describe('statement date and number', () => {
    afterEach(() => jest.useRealTimers());

    it.each([
      ['just after midnight', '2026-12-19T16:00:00Z', '2026-12-20', 2026],
      ['at 3:25 AM', '2026-12-19T19:25:00Z', '2026-12-20', 2026],
      ['at 7:59 AM', '2026-12-19T23:59:59Z', '2026-12-20', 2026],
      ['in office hours', '2026-12-20T06:00:00Z', '2026-12-20', 2026],
      ['just before midnight on New Year’s Eve', '2026-12-31T15:59:59Z', '2026-12-31', 2026],
      ['just after midnight on New Year’s Day', '2026-12-31T16:00:00Z', '2027-01-01', 2027],
    ])('uses the Manila day and year %s', async (_when, now, day, year) => {
      setNow(now);
      client.lease.findFirst.mockResolvedValue(leaseRow(null));
      client.bill.findMany.mockResolvedValue([rentBill([])]);

      const statement = await service.generateSoa('lease-1', { billIds: ['bill-1'], sendSms: false }, 'Ada Lovelace');

      expect(statement.statementDate).toEqual(new Date(day));
      expect(statement.soaNo).toBe(`SOA-${year}-0001`);
      expect(storedStatement()).toMatchObject({ statementDate: new Date(day), soaNo: `SOA-${year}-0001` });
      expect(transactionClient.soaCounter.upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: { organizationId_year: { organizationId: 'org-1', year } } }),
      );
      const cells = await workbookText();
      expect(cells).toContain(day);
      expect(cells).toContain(`SOA-${year}-0001`);
    });

    it('keeps bill due dates and covered periods as stored when the Manila day is ahead of UTC', async () => {
      setNow('2026-12-31T16:30:00Z');
      client.lease.findFirst.mockResolvedValue(leaseRow(null));
      client.bill.findMany.mockResolvedValue([rentBill([]), utilityBill([])]);

      await service.generateSoa('lease-1', { billIds: ['bill-1', 'bill-1'], sendSms: false }, 'Ada Lovelace');

      expect(storedLines()).toMatchObject([
        { dueDate: '2026-08-31', description: 'Rent due 2026-08-31' },
        { coveredPeriod: '2026-07-01 to 2026-07-31' },
      ]);
      const cells = await workbookText();
      expect(cells).toContain('2026-08-31');
      expect(cells).toContain('2026-07-01 to 2026-07-31');
    });

    /** Both `new Date()` and `Date.now()` read the faked clock; the workbook's own timers stay real. */
    function setNow(iso: string): void {
      jest.useFakeTimers({ now: new Date(iso), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'queueMicrotask'] });
    }

    async function workbookText(): Promise<string> {
      const [[file]] = storage.uploadObject.mock.calls as [[{ buffer: Buffer }]];
      const workbook = new Workbook();
      await workbook.xlsx.load(file.buffer as unknown as ArrayBuffer);
      const text: string[] = [];
      workbook.worksheets[0].eachRow((row) => row.eachCell((cell) => text.push(cell.text)));
      return text.join('\n');
    }
  });

  function storedStatement(): Record<string, unknown> {
    const [call] = client.soaStatement.create.mock.calls as [[{ data: Record<string, unknown> }]];
    return call[0].data;
  }

  function storedLines(): SoaLine[] {
    const [call] = client.soaStatement.create.mock.calls as [[{ data: { lines: SoaLine[] } }]];
    return call[0].data.lines;
  }
});

function leaseRow(rentCharges: Prisma.JsonValue | null) {
  return {
    id: 'lease-1',
    rentCharges,
    resident: {
      id: 'resident-1',
      firstName: 'Mina',
      lastName: 'Santos',
      contactNo: '09171234567',
    },
    unit: { unitNo: 'B2', property: { name: 'Sunset Residences' } },
  };
}

/**
 * Stored rates that would work out differently today (VAT on usage alone would
 * be 221.54), so the line can only match by reading the stored amounts.
 */
function utilityBill(payments: Prisma.Decimal[]) {
  return {
    id: 'bill-1',
    type: BillType.ELECTRICITY,
    amount: new Prisma.Decimal('2171.05'),
    dueDate: new Date('2026-08-31'),
    notes: null,
    utilityDetail: {
      periodFrom: '2026-07-01',
      periodTo: '2026-07-31',
      previousReading: '3391.00',
      presentReading: '3534.00',
      multiplier: '12.91',
      adminFeeRate: '0.05',
      vatRate: '0.12',
      taxBasis: 'WHOLE_CHARGE',
      whtRate: '0',
      consumed: '143.00',
      subtotal: '1846.13',
      adminFee: '92.31',
      vat: '232.61',
      wht: '0.00',
    },
    payments: payments.map((amount) => ({ amount })),
  };
}

function rentBill(payments: Prisma.Decimal[]) {
  return {
    id: 'bill-1',
    type: BillType.RENT,
    amount: new Prisma.Decimal(8000),
    dueDate: new Date('2026-08-31'),
    notes: null,
    utilityDetail: null,
    payments: payments.map((amount) => ({ amount })),
  };
}
