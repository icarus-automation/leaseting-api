import { BadRequestException } from '@nestjs/common';
import { BillType, Prisma } from '@prisma/client';

import { PrismaService } from '../../core/database/prisma.service';
import { TenantPrismaService } from '../../core/database/tenant-prisma.service';
import { CreateUtilityRunDTO, PreviewUtilityRunDTO } from './dto/utility-run.dto';
import { UtilityRunsService } from './utility-runs.service';
import { propertyScopeServiceFor } from '../../core/auth/property-scope.fixture';

let txMock: { bill: { findMany: jest.Mock; createMany: jest.Mock } };
jest.mock('../../core/database/tenant-context', () => ({
  runInTenantTransaction: (_prisma: unknown, _org: unknown, fn: (tx: unknown) => unknown) => fn(txMock),
}));

interface CreatedBillData {
  residentId: string;
  leaseId?: string | null;
  ownershipId?: string | null;
  amount: Prisma.Decimal;
  billingPeriod: Date;
  dueDate: Date;
  utilityDetail: Record<string, string>;
}

const createdBills = (mock: jest.Mock): CreatedBillData[] =>
  (mock.mock.calls as [[{ data: CreatedBillData[] }]])[0][0].data;

const firstCreatedBill = (mock: jest.Mock): CreatedBillData => createdBills(mock)[0];

const LEASE_A = '11111111-1111-4111-8111-111111111111';
const LEASE_B = '22222222-2222-4222-8222-222222222222';
const PROPERTY = '33333333-3333-4333-8333-333333333333';
const OWNERSHIP_A = '55555555-5555-4555-8555-555555555555';

interface StoredLease {
  id: string;
  residentId: string;
  dueDay: number;
  billsElectricity: boolean;
  billsWater: boolean;
  unit: { unitNo: string; propertyId: string };
  resident: { firstName: string; lastName: string };
}

interface LeaseQuery {
  where: { billsElectricity?: boolean; billsWater?: boolean; unit: { propertyId: string } };
}

interface StoredOwnership {
  id: string;
  residentId: string;
  billsElectricity: boolean;
  billsWater: boolean;
  unit: { unitNo: string; propertyId: string; duesDueDay: number };
  resident: { firstName: string; lastName: string };
}

const storedOwnerships = (): StoredOwnership[] => [{
  id: OWNERSHIP_A,
  residentId: 'owner-a',
  billsElectricity: false,
  billsWater: true,
  unit: { unitNo: '301', propertyId: PROPERTY, duesDueDay: 10 },
  resident: { firstName: 'Elena', lastName: 'Cruz' },
}];

const storedLeases = (): StoredLease[] => [
  {
    id: LEASE_A,
    residentId: 'resident-a',
    dueDay: 15,
    billsElectricity: true,
    billsWater: true,
    unit: { unitNo: '103', propertyId: PROPERTY },
    resident: { firstName: 'Mark', lastName: 'Bello' },
  },
  {
    id: LEASE_B,
    residentId: 'resident-b',
    dueDay: 5,
    billsElectricity: true,
    billsWater: true,
    unit: { unitNo: '1A', propertyId: PROPERTY },
    resident: { firstName: 'Felix', lastName: 'Dela Cruz' },
  },
];

/** Answers `lease.findMany` the way the database would for the utility filter and the property. */
function leaseStore(leases: StoredLease[]): jest.Mock {
  return jest.fn(({ where }: LeaseQuery) =>
    Promise.resolve(
      leases
        .filter((lease) => lease.unit.propertyId === where.unit.propertyId)
        .filter((lease) => where.billsElectricity === undefined || lease.billsElectricity === where.billsElectricity)
        .filter((lease) => where.billsWater === undefined || lease.billsWater === where.billsWater)
        .map(({ id, residentId, dueDay, unit, resident }) => ({
          id,
          residentId,
          dueDay,
          unit: { unitNo: unit.unitNo },
          resident,
        })),
    ),
  );
}

const basePayload = (): CreateUtilityRunDTO =>
  Object.assign(new CreateUtilityRunDTO(), {
    propertyId: PROPERTY,
    type: BillType.WATER,
    billingMonth: '2026-07',
    periodFrom: '2026-06-18',
    periodTo: '2026-07-18',
    adminFeeRate: 0.03,
    vatRate: 0,
    whtRate: 0,
    totalBillAmount: 27493.93,
    totalConsumption: 189,
    rows: [
      { leaseId: LEASE_A, previousReading: 668, presentReading: 804 },
      { leaseId: LEASE_B, previousReading: 752, presentReading: 800 },
    ],
  });

const setup = (options: {
  existing?: { leaseId?: string | null; ownershipId?: string | null }[];
  leases?: StoredLease[];
  ownerships?: StoredOwnership[];
} = {}) => {
  txMock = {
    bill: {
      findMany: jest.fn().mockResolvedValue(options.existing ?? []),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const leases = options.leases ?? storedLeases();
  const leaseFindMany = leaseStore(leases);
  const ownershipFindMany = jest.fn(({ where }: { where: { billsElectricity?: boolean; billsWater?: boolean } }) =>
    Promise.resolve(
      (options.ownerships ?? [])
        .filter((row) => where.billsElectricity === undefined || row.billsElectricity === where.billsElectricity)
        .filter((row) => where.billsWater === undefined || row.billsWater === where.billsWater)
        .map((row) => ({
          id: row.id,
          residentId: row.residentId,
          unit: { unitNo: row.unit.unitNo, property: { duesDueDay: row.unit.duesDueDay } },
          resident: row.resident,
        })),
    ),
  );
  const tenantPrisma = {
    organizationId: 'org-1',
    client: {
      property: { findFirst: jest.fn().mockResolvedValue({ id: PROPERTY }) },
      lease: { findMany: leaseFindMany },
      unitOwnership: { findMany: ownershipFindMany },
      bill: { findMany: jest.fn().mockResolvedValue([]) },
    },
  } as unknown as TenantPrismaService;

  return {
    service: new UtilityRunsService(tenantPrisma, {} as PrismaService, propertyScopeServiceFor()),
    leases,
    leaseFindMany,
    ownershipFindMany,
  };
};

const preview = (type: BillType): PreviewUtilityRunDTO =>
  Object.assign(new PreviewUtilityRunDTO(), { propertyId: PROPERTY, type });

describe('UtilityRunsService.createRun', () => {
  it('derives the rate from the provider totals and creates one bill per row, in one insert', async () => {
    const { service } = setup();
    const result = await service.createRun(basePayload());

    expect(result.created).toBe(2);
    expect(txMock.bill.createMany).toHaveBeenCalledTimes(1);
    expect(createdBills(txMock.bill.createMany).map((bill) => bill.leaseId)).toEqual([LEASE_A, LEASE_B]);
    expect(result.skipped).toEqual([]);
    const first = firstCreatedBill(txMock.bill.createMany);
    expect(first.amount.toFixed(2)).toBe('20377.51');
    expect(first.billingPeriod.toISOString().slice(0, 10)).toBe('2026-07-01');
    expect(first.dueDate.toISOString().slice(0, 10)).toBe('2026-07-15');
    expect(first.utilityDetail['multiplier']).toBe('145.4705');
    expect(first.utilityDetail['adminFeeRate']).toBe('0.03');
    expect(first.utilityDetail['totalBillAmount']).toBe('27493.93');
  });

  it('stores the breakdown with each bill, taxes on the whole charge by default', async () => {
    const { service } = setup();
    await service.createRun(Object.assign(basePayload(), { vatRate: 0.12, whtRate: 0.02 }));

    const first = firstCreatedBill(txMock.bill.createMany);
    // 136 cu.m × 145.4705 = 19,783.99; 3% fee 593.52; on the whole 20,377.51: 12% = 2,445.30, 2% = 407.55
    expect(first.utilityDetail).toMatchObject({
      taxBasis: 'WHOLE_CHARGE',
      subtotal: '19783.99',
      adminFee: '593.52',
      vat: '2445.30',
      wht: '407.55',
    });
    expect(first.amount.toFixed(2)).toBe('22415.26');
  });

  it('charges VAT and withholding on the admin fee alone when the run says so', async () => {
    const { service } = setup();
    await service.createRun(Object.assign(basePayload(), { vatRate: 0.12, whtRate: 0.02, taxBasis: 'ADMIN_FEE' }));

    const first = firstCreatedBill(txMock.bill.createMany);
    // 12% of 593.52 = 71.22; 2% of 593.52 = 11.87
    expect(first.utilityDetail).toMatchObject({ taxBasis: 'ADMIN_FEE', vat: '71.22', wht: '11.87' });
    expect(first.amount.toFixed(2)).toBe('20436.86');
  });

  it('stores zero extras when admin fee, VAT and withholding are left blank', async () => {
    const { service } = setup();
    await service.createRun(Object.assign(basePayload(), { adminFeeRate: 0, vatRate: 0, whtRate: 0 }));

    const first = firstCreatedBill(txMock.bill.createMany);
    expect(first.utilityDetail).toMatchObject({ subtotal: '19783.99', adminFee: '0.00', vat: '0.00', wht: '0.00' });
    expect(first.amount.toFixed(2)).toBe('19783.99');
  });

  it("raises each bill for the lease's resident, with the lease as its billing source", async () => {
    const { service } = setup();
    await service.createRun(basePayload());

    const first = firstCreatedBill(txMock.bill.createMany);
    expect(first.residentId).toBe('resident-a');
    expect(first.leaseId).toBe(LEASE_A);
  });

  it('rejects both rate sources at once, and neither', async () => {
    const { service } = setup();
    await expect(
      service.createRun(Object.assign(basePayload(), { ratePerUnit: 13.04 })),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.createRun(
        Object.assign(basePayload(), { totalBillAmount: undefined, totalConsumption: undefined }),
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects rows that are not active leases of the property', async () => {
    const { service } = setup();
    const payload = basePayload();
    payload.rows = [{ leaseId: '44444444-4444-4444-8444-444444444444', previousReading: 1, presentReading: 2 }];
    await expect(service.createRun(payload)).rejects.toThrow(BadRequestException);
  });

  it('refuses a row for a lease where Leaseting does not bill that utility, and creates nothing', async () => {
    const leases = storedLeases();
    leases[1].billsWater = false;
    const { service } = setup({ leases });

    await expect(service.createRun(basePayload())).rejects.toThrow(
      'Every row must be an active lease of the selected property where Leaseting bills water',
    );
    expect(txMock.bill.createMany).not.toHaveBeenCalled();
  });

  it('reports already-billed rows as skipped instead of double-billing', async () => {
    const { service } = setup({ existing: [{ leaseId: LEASE_A }] });
    const result = await service.createRun(basePayload());

    expect(result.created).toBe(1);
    expect(result.skipped).toEqual([
      { leaseId: LEASE_A, unitNo: '103', reason: 'Already billed for this month' },
    ]);
  });

  it('skips zero-consumption rows rather than creating ₱0 bills', async () => {
    const { service } = setup();
    const payload = basePayload();
    payload.rows = [{ leaseId: LEASE_A, previousReading: 668, presentReading: 668 }];
    const result = await service.createRun(payload);

    expect(result.created).toBe(0);
    expect(result.skipped[0].reason).toBe('Computed amount is zero');
  });
});

describe('UtilityRunsService.previewRun', () => {
  const unitsListed = async (service: UtilityRunsService, type: BillType) =>
    (await service.previewRun(preview(type))).map((row) => row.unitNo);

  it('asks only for leases where Leaseting bills the utility being run', async () => {
    const { service, leaseFindMany } = setup();

    await service.previewRun(preview(BillType.ELECTRICITY));
    await service.previewRun(preview(BillType.WATER));

    const [[electricity], [water]] = leaseFindMany.mock.calls as [[LeaseQuery], [LeaseQuery]];
    expect(electricity.where).toMatchObject({ billsElectricity: true, unit: { propertyId: PROPERTY } });
    expect(electricity.where).not.toHaveProperty('billsWater');
    expect(water.where).toMatchObject({ billsWater: true, unit: { propertyId: PROPERTY } });
    expect(water.where).not.toHaveProperty('billsElectricity');
  });

  it('leaves a lease with electricity off out of the electricity run but keeps it in the water run', async () => {
    const leases = storedLeases();
    leases[0].billsElectricity = false;
    const { service } = setup({ leases });

    expect(await unitsListed(service, BillType.ELECTRICITY)).toEqual(['1A']);
    expect(await unitsListed(service, BillType.WATER)).toEqual(['103', '1A']);
  });

  it('brings the lease back into the electricity run once electricity is billed again', async () => {
    const leases = storedLeases();
    leases[0].billsElectricity = false;
    const { service } = setup({ leases });
    expect(await unitsListed(service, BillType.ELECTRICITY)).toEqual(['1A']);

    leases[0].billsElectricity = true;

    expect(await unitsListed(service, BillType.ELECTRICITY)).toEqual(['103', '1A']);
  });

  it('lists nothing when no lease at the property bills the utility', async () => {
    const leases = storedLeases().map((lease) => ({ ...lease, billsWater: false }));
    const { service } = setup({ leases });

    expect(await service.previewRun(preview(BillType.WATER))).toEqual([]);
  });

  it('refuses a run for a bill type that is not a metered utility', async () => {
    const { service, leaseFindMany } = setup();

    await expect(service.previewRun(preview(BillType.RENT))).rejects.toThrow(BadRequestException);
    expect(leaseFindMany).not.toHaveBeenCalled();
  });

  it('lists current owners only for utilities enabled on their ownership', async () => {
    const { service } = setup({ leases: [], ownerships: storedOwnerships() });

    expect(await service.previewRun(preview(BillType.ELECTRICITY))).toEqual([]);
    expect(await service.previewRun(preview(BillType.WATER))).toEqual([
      expect.objectContaining({ ownershipId: OWNERSHIP_A, unitNo: '301', dueDay: 10 }),
    ]);
  });

  it('raises an enabled owner utility bill against the ownership source', async () => {
    const { service } = setup({ leases: [], ownerships: storedOwnerships() });
    const body = Object.assign(basePayload(), {
      rows: [{ ownershipId: OWNERSHIP_A, previousReading: 10, presentReading: 12 }],
    });

    await service.createRun(body);
    expect(firstCreatedBill(txMock.bill.createMany)).toMatchObject({
      residentId: 'owner-a',
      leaseId: null,
      ownershipId: OWNERSHIP_A,
    });
  });
});
