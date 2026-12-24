import { Logger } from '@nestjs/common';
import { BillType, ChargeItemSystemKey } from '@prisma/client';

import { PropertyScope } from '../../../core/auth/property-scope';
import type { TenantPrismaService } from '../../../core/database/tenant-prisma.service';
import { OWNERSHIP_DEPOSIT_REFUSAL } from '../../charge-items/charge-item.rules';
import { findResidentsNamed, type KitResident, type NamedResident } from '../residents/resident-lookup';
import { type BillDraftRequest, KitBillDraftService } from './bill-draft.service';

jest.mock('../residents/resident-lookup', () => ({
  ...jest.requireActual<typeof import('../residents/resident-lookup')>('../residents/resident-lookup'),
  findResidentsNamed: jest.fn(),
}));

const findResidentsNamedMock = jest.mocked(findResidentsNamed);

const MARIA: KitResident = { id: 'resident-maria', name: 'Maria Santos', unitNo: '4B', propertyName: 'Mabini Residences' };
const SCOPE = PropertyScope.forMember('manager', ['property-mabini', 'property-palm']);
const COMPLETE = { amount: 18000, dueDate: '2027-01-05' };

const SECURITY_DEPOSIT = {
  id: 'charge-deposit',
  name: 'Security Deposit',
  billType: BillType.OTHER,
  systemKey: ChargeItemSystemKey.SECURITY_DEPOSIT,
  isArchived: false,
  isDeposit: true,
};
const LATE_FEE = { ...SECURITY_DEPOSIT, id: 'charge-late', name: 'Late Fee', systemKey: ChargeItemSystemKey.LATE_FEE, isDeposit: false };
const KEY_REPLACEMENT = { ...SECURITY_DEPOSIT, id: 'charge-key', name: 'Key Replacement', systemKey: null, isDeposit: false };

function sourceRow(overrides: { id: string; residentId?: string; first?: string; unitNo?: string; property?: string } & Partial<{ billsWater: boolean }>) {
  return {
    id: overrides.id,
    startDate: new Date('2026-01-01T00:00:00.000Z'),
    billsElectricity: true,
    billsWater: overrides.billsWater ?? true,
    resident: { id: overrides.residentId ?? MARIA.id, firstName: overrides.first ?? 'Maria', lastName: 'Santos' },
    unit: {
      id: `unit-${overrides.unitNo ?? '4B'}`,
      unitNo: overrides.unitNo ?? '4B',
      property: { id: `property-${overrides.property ?? 'mabini'}`, name: overrides.property === 'palm' ? 'Palm Court' : 'Mabini Residences' },
    },
  };
}

function build() {
  const client = {
    chargeItem: { findMany: jest.fn().mockResolvedValue([SECURITY_DEPOSIT, LATE_FEE, KEY_REPLACEMENT]) },
    property: { findMany: jest.fn().mockResolvedValue([]) },
    lease: { findMany: jest.fn<Promise<unknown[]>, [{ where: unknown }]>().mockResolvedValue([]) },
    unitOwnership: { findMany: jest.fn().mockResolvedValue([]) },
  };
  const tenantPrisma = { organizationId: 'org-1', client };
  const service = new KitBillDraftService(tenantPrisma as unknown as TenantPrismaService);
  const request = (overrides: Partial<BillDraftRequest> = {}): BillDraftRequest => ({
    propertyScope: SCOPE,
    permissions: ['kit:use', 'bills:manage'],
    residents: [MARIA],
    recentResidentIds: [],
    ...overrides,
  });
  return { service, client, request };
}

beforeEach(() => jest.clearAllMocks());

describe('KitBillDraftService', () => {
  it('refuses a user without Manage bills before reading anything', async () => {
    const { service, client, request } = build();

    const outcome = await service.draftBill(request({ permissions: ['kit:use', 'bills:view'] }), { type: 'RENT', ...COMPLETE });

    expect(outcome).toEqual({ kind: 'forbidden' });
    expect(client.chargeItem.findMany).not.toHaveBeenCalled();
    expect(client.lease.findMany).not.toHaveBeenCalled();
  });

  it('names every missing detail and reads nothing', async () => {
    const { service, client, request } = build();

    expect(await service.draftBill(request({ residents: [] }), {})).toEqual({
      kind: 'missing',
      fields: ['tenant', 'charge', 'amount', 'dueDate'],
    });
    expect(await service.draftBill(request(), { charge: 'rent' })).toEqual({ kind: 'missing', fields: ['amount', 'dueDate'] });
    expect(client.lease.findMany).not.toHaveBeenCalled();
  });

  it('drafts a lease bill for the picked tenant, by bill type in words, within the asker’s properties', async () => {
    const { service, client, request } = build();
    client.lease.findMany.mockResolvedValue([sourceRow({ id: 'lease-1' })]);

    const outcome = await service.draftBill(request(), { charge: 'rent', ...COMPLETE, notes: '  January  ' });

    expect(outcome).toEqual({
      kind: 'proposal',
      proposal: {
        kind: 'LEASE',
        leaseId: 'lease-1',
        chargeItemId: null,
        type: BillType.RENT,
        label: 'Rent',
        amount: 18000,
        dueDate: '2027-01-05',
        notes: 'January',
        tenant: { id: MARIA.id, name: 'Maria Santos' },
        unit: { id: 'unit-4B', unitNo: '4B' },
        property: { id: 'property-mabini', name: 'Mabini Residences' },
      },
    });
    expect(client.lease.findMany.mock.calls[0][0].where).toMatchObject({
      AND: [
        { organizationId: 'org-1', terminatedAt: null, residentId: { in: [MARIA.id] }, resident: { isArchived: false } },
        { unit: { propertyId: { in: ['property-mabini', 'property-palm'] } } },
      ],
    });
  });

  it('drafts a charge item by name as its own bill', async () => {
    const { service, client, request } = build();
    client.lease.findMany.mockResolvedValue([sourceRow({ id: 'lease-1' })]);

    const outcome = await service.draftBill(request(), { charge: 'key replacement', amount: 350, dueDate: '2027-01-10' });

    expect(outcome).toMatchObject({
      kind: 'proposal',
      proposal: { kind: 'LEASE', chargeItemId: 'charge-key', label: 'Key Replacement', type: BillType.OTHER },
    });
  });

  it('drafts a refundable deposit on the lease, and refuses one on an ownership', async () => {
    const { service, client, request } = build();
    client.lease.findMany.mockResolvedValueOnce([sourceRow({ id: 'lease-1' })]);
    client.unitOwnership.findMany.mockResolvedValueOnce([sourceRow({ id: 'ownership-1', unitNo: '7C', property: 'palm' })]);

    const onLease = await service.draftBill(request(), { charge: 'Security Deposit', amount: 36000, dueDate: '2027-01-05' });
    client.unitOwnership.findMany.mockResolvedValueOnce([sourceRow({ id: 'ownership-1', unitNo: '7C', property: 'palm' })]);
    const onOwnership = await service.draftBill(request(), { charge: 'Security Deposit', amount: 36000, dueDate: '2027-01-05' });

    expect(onLease).toMatchObject({
      kind: 'proposal',
      proposal: { kind: 'DEPOSIT', leaseId: 'lease-1', chargeItemId: 'charge-deposit', label: 'Security Deposit' },
    });
    expect(onOwnership).toEqual({ kind: 'refused', reason: OWNERSHIP_DEPOSIT_REFUSAL });
  });

  it('drafts a bill to a unit owner named in words', async () => {
    const { service, client, request } = build();
    const jose: NamedResident = { id: 'resident-jose', name: 'Jose Cruz', unitNo: '7C', propertyName: 'Palm Court', isArchived: false };
    findResidentsNamedMock.mockResolvedValue([jose]);
    client.unitOwnership.findMany.mockResolvedValue([
      { ...sourceRow({ id: 'ownership-1', unitNo: '7C', property: 'palm' }), resident: { id: jose.id, firstName: 'Jose', lastName: 'Cruz' } },
    ]);

    const outcome = await service.draftBill(request({ residents: [] }), {
      tenant: 'Jose Cruz',
      type: 'ASSOCIATION_DUES',
      amount: 2500,
      dueDate: '2027-01-15',
    });

    expect(outcome).toMatchObject({
      kind: 'proposal',
      proposal: {
        kind: 'OWNERSHIP',
        ownershipId: 'ownership-1',
        type: BillType.ASSOCIATION_DUES,
        label: 'Association Dues',
        tenant: { id: 'resident-jose', name: 'Jose Cruz' },
        unit: { unitNo: '7C' },
        property: { name: 'Palm Court' },
      },
    });
  });

  it('asks which person when two share a name, unless the unit settles it', async () => {
    const { service, client, request } = build();
    const other: NamedResident = { id: 'resident-maria-2', name: 'Maria Santos', unitNo: '102', propertyName: 'Palm Court', isArchived: false };
    findResidentsNamedMock.mockResolvedValue([{ ...MARIA, isArchived: false }, other]);
    client.lease.findMany.mockResolvedValue([sourceRow({ id: 'lease-102', residentId: other.id, unitNo: '102', property: 'palm' })]);

    const unsettled = await service.draftBill(request({ residents: [] }), { tenant: 'Maria Santos', type: 'RENT', ...COMPLETE });
    const settled = await service.draftBill(request({ residents: [] }), {
      tenant: 'Maria Santos',
      unit: 'unit 102',
      type: 'RENT',
      ...COMPLETE,
    });

    expect(unsettled).toMatchObject({ kind: 'ambiguous_tenant', search: 'Maria Santos' });
    expect(settled).toMatchObject({ kind: 'proposal', proposal: { leaseId: 'lease-102', unit: { unitNo: '102' } } });
    expect(client.lease.findMany.mock.calls.at(-1)?.[0].where).toMatchObject({
      AND: [
        { residentId: { in: [MARIA.id, other.id] }, unit: { unitNo: { equals: '102', mode: 'insensitive' } } },
        { unit: { propertyId: { in: ['property-mabini', 'property-palm'] } } },
      ],
    });
  });

  it('asks which place when the tenant can be billed on more than one', async () => {
    const { service, client, request } = build();
    client.lease.findMany.mockResolvedValue([sourceRow({ id: 'lease-1' })]);
    client.unitOwnership.findMany.mockResolvedValue([sourceRow({ id: 'ownership-1', unitNo: '7C', property: 'palm' })]);

    const outcome = await service.draftBill(request(), { type: 'RENT', ...COMPLETE });

    expect(outcome).toMatchObject({ kind: 'ambiguous_source', who: 'Maria Santos' });
  });

  it('says so when the tenant has no current lease or ownership, or no one has the name', async () => {
    const { service, request } = build();
    findResidentsNamedMock.mockResolvedValue([]);

    expect(await service.draftBill(request(), { type: 'RENT', ...COMPLETE })).toEqual({ kind: 'no_source', who: 'Maria Santos' });
    expect(await service.draftBill(request({ residents: [] }), { tenant: 'Nobody Here', type: 'RENT', ...COMPLETE })).toEqual({
      kind: 'no_tenant',
      search: 'Nobody Here',
    });
  });

  it('refuses what the Bills page refuses: a system charge, and a utility the lease does not bill', async () => {
    const { service, client, request } = build();
    client.lease.findMany.mockResolvedValue([sourceRow({ id: 'lease-1', billsWater: false })]);

    const lateFee = await service.draftBill(request(), { charge: 'Late Fee', ...COMPLETE });
    const water = await service.draftBill(request(), { type: 'WATER', ...COMPLETE });

    expect(lateFee).toMatchObject({ kind: 'refused', reason: expect.stringContaining('Late Fee is added by late fees') as string });
    expect(water).toEqual({
      kind: 'refused',
      reason: "Leaseting doesn't bill water on this lease. Turn it on under the lease's utility billing first.",
    });
  });

  it('offers their charges back when a typed one matches none', async () => {
    const { service, request } = build();

    const outcome = await service.draftBill(request(), { charge: 'pet fee', ...COMPLETE });

    expect(outcome).toEqual({ kind: 'no_charge', search: 'pet fee', known: ['Security Deposit', 'Key Replacement'] });
  });

  it('answers unavailable when a lookup errors', async () => {
    const { service, client, request } = build();
    client.chargeItem.findMany.mockRejectedValue(new Error('connection reset'));
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    expect(await service.draftBill(request(), { charge: 'rent', ...COMPLETE })).toEqual({ kind: 'unavailable' });
  });
});
