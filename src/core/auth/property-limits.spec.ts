import { ForbiddenException } from '@nestjs/common';
import { BillStatus, PricingBasis, Prisma, PropertyMode } from '@prisma/client';

import { BillsService } from '../../modules/bills/bills.service';
import { LeasesService } from '../../modules/leases/leases.service';
import { MaintenanceRequestsService } from '../../modules/maintenance-requests/maintenance-requests.service';
import { ParkingTerminalsService } from '../../modules/parking-terminals/parking-terminals.service';
import { PaymentDestinationsService } from '../../modules/payment-destinations/payment-destinations.service';
import { PropertiesService } from '../../modules/properties/properties.service';
import { UnitsService } from '../../modules/properties/units.service';
import { ReportsService } from '../../modules/reports/reports.service';
import { ResidentsService } from '../../modules/residents/residents.service';
import { PROPERTY_SCOPE_ERROR_CODES, PropertyScope } from './property-scope';
import { limitedTo, propertyScopeServiceFor } from './property-scope.fixture';

/**
 * Property limits across the property-bound services, on a two-property
 * portfolio held in memory. The fake client runs each query's `where`, so a
 * list is what Postgres would return for the same filter.
 */

const ORG = 'org-1';
const A = 'property-a';
const B = 'property-b';
const today = new Date();
const longAgo = new Date('2020-01-01');
const later = new Date('2099-01-01');

type Row = Record<string, unknown>;

const SCALAR_OPERATORS = new Set(['in', 'notIn', 'equals', 'not', 'lt', 'lte', 'gt', 'gte', 'contains', 'mode', 'hasSome']);

const toArray = (value: unknown): Row[] => (Array.isArray(value) ? value : [value]) as Row[];

const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : value);

function matchesScalar(value: unknown, filter: Row): boolean {
  const left = comparable(value);
  if ('in' in filter && !(filter.in as unknown[]).includes(value)) return false;
  if ('notIn' in filter && (filter.notIn as unknown[]).includes(value)) return false;
  if ('equals' in filter && left !== comparable(filter.equals)) return false;
  if ('not' in filter && left === comparable(filter.not)) return false;
  if ('lt' in filter && !((left as number) < (comparable(filter.lt) as number))) return false;
  if ('lte' in filter && !((left as number) <= (comparable(filter.lte) as number))) return false;
  if ('gt' in filter && !((left as number) > (comparable(filter.gt) as number))) return false;
  if ('gte' in filter && !((left as number) >= (comparable(filter.gte) as number))) return false;
  if ('contains' in filter && !String(value).toLowerCase().includes(String(filter.contains).toLowerCase())) return false;
  if ('hasSome' in filter && !(value as unknown[]).some((item) => (filter.hasSome as unknown[]).includes(item))) {
    return false;
  }
  return true;
}

/** Prisma `where` semantics for the operators these services use. */
function matchesWhere(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, condition]) => {
    if (condition === undefined) return true;
    if (key === 'AND') return toArray(condition).every((part) => matchesWhere(row, part));
    if (key === 'OR') return toArray(condition).some((part) => matchesWhere(row, part));
    if (key === 'NOT') return !toArray(condition).some((part) => matchesWhere(row, part));

    const value = row[key];
    const isFilter = condition !== null && typeof condition === 'object' && !(condition instanceof Date);
    if (!isFilter) return comparable(value) === comparable(condition);

    const filter = condition as Row;
    if (Object.keys(filter).every((operator) => SCALAR_OPERATORS.has(operator)) && Object.keys(filter).length > 0) {
      return matchesScalar(value, filter);
    }
    if (Array.isArray(value)) {
      if (filter.some) return value.some((item: Row) => matchesWhere(item, filter.some as Row));
      if (filter.none) return !value.some((item: Row) => matchesWhere(item, filter.none as Row));
      throw new Error(`Unsupported list filter on "${key}"`);
    }
    return value !== null && value !== undefined && matchesWhere(value as Row, filter);
  });
}

function delegate(rows: () => Row[]) {
  const find = (args?: { where?: Row }) => rows().filter((row) => matchesWhere(row, args?.where));
  return {
    findMany: jest.fn((args?: { where?: Row }) => Promise.resolve(find(args))),
    findFirst: jest.fn((args?: { where?: Row }) => Promise.resolve(find(args)[0] ?? null)),
    count: jest.fn((args?: { where?: Row }) => Promise.resolve(find(args).length)),
  };
}

/** Two properties, a resident at each, one resident not placed anywhere yet, and their records. */
function portfolio() {
  const propertyType = { id: 'type-1', name: 'Apartment' };
  const property = (id: string, name: string) => ({
    id,
    name,
    organizationId: ORG,
    isArchived: false,
    addressLine: '1 Main St.',
    city: 'Makati',
    imageKey: null,
    mode: 'RENTAL',
    defaultRatePerSqm: null,
    propertyType,
    floors: [],
    units: [] as Row[],
    createdAt: today,
    updatedAt: today,
  });
  const properties = [property(A, 'Brickstone'), property(B, 'Sunrise Tower')];

  const unit = (id: string, propertyRow: Row) => ({
    id,
    unitNo: id.toUpperCase(),
    propertyId: propertyRow.id,
    property: propertyRow,
    floor: { id: `floor-${id}`, level: 1 },
    floorId: `floor-${id}`,
    isArchived: false,
    monthlyRent: new Prisma.Decimal(5000),
    pricingBasis: PricingBasis.FIXED,
    floorAreaSqm: null,
    ratePerSqmOverride: null,
    mapCoordinates: null,
    notes: null,
    leases: [] as Row[],
    ownerships: [] as Row[],
    createdAt: today,
    updatedAt: today,
  });
  const units = [unit('unit-a', properties[0]), unit('unit-b', properties[1])];
  properties[0].units.push(units[0]);
  properties[1].units.push(units[1]);

  const resident = (id: string, firstName: string) => ({
    id,
    firstName,
    lastName: 'Reyes',
    email: null,
    contactNo: '09170000000',
    photoKey: null,
    notes: null,
    isArchived: false,
    organizationId: ORG,
    leases: [] as Row[],
    ownerships: [] as Row[],
    onboardings: [],
    documents: [],
    createdAt: today,
    updatedAt: today,
  });
  const residents = [resident('resident-a', 'Ana'), resident('resident-b', 'Ben'), resident('resident-new', 'Cora')];

  const leases = units.map((unitRow, index) => {
    const residentRow = residents[index];
    const lease = {
      id: `lease-${index === 0 ? 'a' : 'b'}`,
      unitId: unitRow.id,
      unit: { ...unitRow, property: { id: unitRow.propertyId, name: (unitRow.property).name } },
      residentId: residentRow.id,
      resident: residentRow,
      startDate: longAgo,
      endDate: later,
      terminatedAt: null,
      monthlyRent: new Prisma.Decimal(5000),
      rentCharges: null,
      rentPricingBasis: PricingBasis.FIXED,
      rentFloorAreaSqm: null,
      rentRatePerSqm: null,
      dueDay: 5,
      notes: null,
      bills: [] as Row[],
      organizationId: ORG,
      createdAt: today,
      updatedAt: today,
    };
    unitRow.leases.push(lease);
    residentRow.leases.push(lease);
    return lease;
  });

  const bills = leases.map((lease) => {
    const bill = {
      id: `bill-${lease.id.slice(-1)}`,
      leaseId: lease.id,
      lease,
      type: 'RENT',
      amount: new Prisma.Decimal(5000),
      dueDate: longAgo,
      status: BillStatus.UNPAID,
      paidAt: null,
      notes: null,
      utilityDetail: null,
      billingPeriod: null,
      chargeName: null,
      payments: [],
      organizationId: ORG,
      createdAt: longAgo,
      updatedAt: longAgo,
    };
    lease.bills.push(bill);
    return bill;
  });

  const terminals = properties.map((propertyRow) => ({
    id: `terminal-${propertyRow.id.slice(-1)}`,
    name: 'Gate',
    isActive: true,
    propertyId: propertyRow.id,
    property: propertyRow,
    createdAt: today,
    updatedAt: today,
  }));

  const requests = leases.map((lease) => ({
    id: `request-${lease.id.slice(-1)}`,
    unitId: lease.unitId,
    unit: lease.unit,
    resident: lease.resident,
    leaseId: lease.id,
    title: 'Leak',
    notes: 'Kitchen sink',
    status: 'OPEN',
    photoKeys: [],
    resolveNote: null,
    startedAt: null,
    resolvedAt: null,
    startedBy: null,
    resolvedBy: null,
    createdAt: today,
    updatedAt: today,
  }));

  const destination = (id: string, propertyId: string | null) => ({
    id,
    displayName: id,
    type: 'E_WALLET',
    providerName: 'GCash',
    accountName: 'Brickstone Realty',
    accountNumber: '0917',
    qrImageKey: 'qr',
    instructions: null,
    isEnabled: true,
    displayOrder: 0,
    propertyId,
    organizationId: ORG,
    createdAt: today,
    updatedAt: today,
  });
  const destinations = [destination('every-property', null), destination('brickstone-gcash', A), destination('sunrise-gcash', B)];

  const client = {
    property: delegate(() => properties),
    unit: delegate(() => units),
    resident: delegate(() => residents),
    lease: delegate(() => leases),
    bill: delegate(() => bills),
    parkingTerminal: delegate(() => terminals),
    maintenanceRequest: delegate(() => requests),
    paymentDestination: delegate(() => destinations),
  };
  return { client, tenantPrisma: { client, organizationId: ORG } as never };
}

const storage = {
  publicUrl: (key: string | null) => (key ? `https://cdn.test/${key}` : null),
  uploadObject: jest.fn(),
  deleteObject: jest.fn(),
};

/** The real services, over the in-memory portfolio, for one caller's scope. */
function servicesFor(scope: PropertyScope) {
  const { client, tenantPrisma } = portfolio();
  const propertyScope = propertyScopeServiceFor(scope, tenantPrisma);
  return {
    client,
    properties: new PropertiesService(tenantPrisma, storage as never, propertyScope, {} as never, {} as never),
    units: new UnitsService(tenantPrisma, propertyScope, {} as never, {} as never),
    leases: new LeasesService(tenantPrisma, {} as never, propertyScope, {} as never),
    bills: new BillsService(tenantPrisma, storage as never, propertyScope, {} as never, {} as never),
    residents: new ResidentsService(tenantPrisma, storage as never, propertyScope, {} as never, {} as never),
    terminals: new ParkingTerminalsService(tenantPrisma, propertyScope),
    maintenance: new MaintenanceRequestsService(tenantPrisma, storage as never, propertyScope),
    reports: new ReportsService(tenantPrisma, propertyScope),
    destinations: new PaymentDestinationsService({} as never, tenantPrisma, storage as never, propertyScope, {} as never),
  };
}

async function refusalCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    if (!(error instanceof ForbiddenException)) throw error;
    return (error.getResponse() as { code?: string }).code;
  }
  throw new Error('expected a 403');
}

const page = { page: 1, limit: 50 };
const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

describe('property limits', () => {
  describe('a staff member limited to one property', () => {
    const limited = () => servicesFor(limitedTo(A));

    it('lists only that property and its units, leases, bills, terminals and occupancy', async () => {
      const services = limited();

      expect(ids((await services.properties.getAllProperties(page)).data)).toEqual([A]);
      expect(ids(await services.units.getAllUnits({}))).toEqual(['unit-a']);
      expect(ids((await services.leases.getAllLeases(page)).data)).toEqual(['lease-a']);
      expect(ids((await services.bills.getAllBills(page)).data)).toEqual(['bill-a']);
      expect(ids(await services.terminals.getAllParkingTerminals({}))).toEqual(['terminal-a']);
      expect((await services.reports.getOccupancy()).map((row) => row.propertyId)).toEqual([A]);
      expect((await services.bills.getBillsSummary()).unpaid.count).toBe(1);
    });

    it('lists the tenants of that property and the ones not placed anywhere yet, not the other property', async () => {
      expect(ids((await limited().residents.getAllResidents(page)).data)).toEqual(['resident-a', 'resident-new']);
    });

    it('keeps the organization-wide payment destinations next to that property', async () => {
      expect(ids(await limited().destinations.getAllDestinations())).toEqual(['brickstone-gcash', 'every-property']);
    });

    it('gets 403 on records at the other property', async () => {
      const services = limited();
      const denied = PROPERTY_SCOPE_ERROR_CODES.accessDenied;

      await expect(refusalCode(services.properties.getProperty(B))).resolves.toBe(denied);
      await expect(refusalCode(services.units.getUnit('unit-b'))).resolves.toBe(denied);
      await expect(refusalCode(services.leases.getLease('lease-b'))).resolves.toBe(denied);
      await expect(refusalCode(services.bills.getBill('bill-b'))).resolves.toBe(denied);
      await expect(refusalCode(services.residents.getResident('resident-b'))).resolves.toBe(denied);
      await expect(refusalCode(services.maintenance.getMaintenanceRequest('request-b'))).resolves.toBe(denied);
    });

    it('gets 403 for a list filtered on the other property', async () => {
      const services = limited();

      await expect(refusalCode(services.leases.getAllLeases({ ...page, propertyId: B }))).resolves.toBe(
        PROPERTY_SCOPE_ERROR_CODES.accessDenied,
      );
      await expect(refusalCode(services.bills.getAllBills({ ...page, propertyId: B }))).resolves.toBe(
        PROPERTY_SCOPE_ERROR_CODES.accessDenied,
      );
      await expect(refusalCode(services.terminals.getAllParkingTerminals({ propertyId: B }))).resolves.toBe(
        PROPERTY_SCOPE_ERROR_CODES.accessDenied,
      );
    });

    it('opens records at their own property and a tenant who is not placed yet', async () => {
      const services = limited();

      await expect(services.properties.getProperty(A)).resolves.toMatchObject({ id: A });
      await expect(services.leases.getLease('lease-a')).resolves.toMatchObject({ id: 'lease-a' });
      await expect(services.residents.getResident('resident-new')).resolves.toMatchObject({ id: 'resident-new' });
    });

    it('cannot add a property or an organization-wide destination', async () => {
      const services = limited();
      const allRequired = PROPERTY_SCOPE_ERROR_CODES.allPropertiesRequired;

      await expect(
        refusalCode(
          services.properties.createProperty(
            {
              name: 'New wing',
              propertyTypeId: 'type-1',
              addressLine: '2 Main St.',
              city: 'Makati',
              mode: PropertyMode.RENTAL,
            },
            undefined,
          ),
        ),
      ).resolves.toBe(allRequired);
      await expect(
        refusalCode(
          services.destinations.createDestination(
            {
              displayName: 'Bank',
              type: 'BANK_TRANSFER',
              providerName: 'BDO',
              accountName: 'Realty',
              accountNumber: '1',
            } as never,
            {} as Express.Multer.File,
          ),
        ),
      ).resolves.toBe(allRequired);
      expect(services.client.property.findFirst).not.toHaveBeenCalled();
    });
  });

  describe.each([
    ['a staff member with no limits', PropertyScope.forMember('admin', [])],
    ['an owner, even with a stale list stored', PropertyScope.forMember('owner', [A])],
  ])('%s', (_label, scope) => {
    it('sees every property and everything at them', async () => {
      const services = servicesFor(scope);

      expect(ids((await services.properties.getAllProperties(page)).data)).toEqual([A, B]);
      expect(ids(await services.units.getAllUnits({}))).toEqual(['unit-a', 'unit-b']);
      expect(ids((await services.leases.getAllLeases(page)).data)).toEqual(['lease-a', 'lease-b']);
      expect(ids((await services.bills.getAllBills(page)).data)).toEqual(['bill-a', 'bill-b']);
      expect(ids((await services.residents.getAllResidents(page)).data)).toEqual(['resident-a', 'resident-b', 'resident-new']);
      expect(ids(await services.destinations.getAllDestinations())).toHaveLength(3);
    });

    it('opens records at any property', async () => {
      const services = servicesFor(scope);

      await expect(services.properties.getProperty(B)).resolves.toMatchObject({ id: B });
      await expect(services.bills.getBill('bill-b')).resolves.toMatchObject({ id: 'bill-b' });
      await expect(services.residents.getResident('resident-b')).resolves.toMatchObject({ id: 'resident-b' });
      await expect(services.maintenance.getMaintenanceRequest('request-b')).resolves.toMatchObject({ id: 'request-b' });
    });
  });
});
