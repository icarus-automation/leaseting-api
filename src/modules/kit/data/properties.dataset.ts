import { z } from 'zod';

import { dateOnlyToday } from '../../../common/utils/date.util';
import type { PropertyScope } from '../../../core/auth/property-scope';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import { toNumber } from './dataset-format.util';
import { SCOPE_PHRASE, archivedFilter, defineDataset, idSchema, scopeSchema } from './dataset.types';
import { propertyEntity, withEntities } from './kit-entity';

const params = z.object({ scope: scopeSchema, propertyId: idSchema });

export const propertiesDataset = defineDataset({
  id: 'properties',
  title: 'Properties',
  summary:
    'The portfolio one row per property: address, unit count, how many are occupied or ' +
    'vacant, occupancy rate, monthly rent roll and total outstanding. Use for portfolio ' +
    'summaries, occupancy overviews, owner reports, "how are my properties doing".',
  paramsDoc: 'scope (active | archived | all), property (property name)',
  params,
  columns: [
    { id: 'name', header: 'Property', kind: 'text' },
    { id: 'propertyType', header: 'Type', kind: 'text' },
    { id: 'addressLine', header: 'Address', kind: 'text' },
    { id: 'city', header: 'City', kind: 'text' },
    { id: 'unitCount', header: 'Units', kind: 'number' },
    { id: 'occupiedCount', header: 'Occupied', kind: 'number' },
    { id: 'vacantCount', header: 'Vacant', kind: 'number' },
    { id: 'occupancyRate', header: 'Occupancy', kind: 'percent' },
    { id: 'rentRoll', header: 'Monthly Rent Roll', kind: 'money', hint: 'live leases only' },
    { id: 'openBalance', header: 'Outstanding', kind: 'money' },
    { id: 'status', header: 'Status', kind: 'text' },
  ],
  describe: (filters) =>
    filters.propertyId ? ['one property', SCOPE_PHRASE[filters.scope]] : ['one row per property', SCOPE_PHRASE[filters.scope]],

  defaultColumns: [
    'name',
    'city',
    'unitCount',
    'occupiedCount',
    'vacantCount',
    'occupancyRate',
    'rentRoll',
  ],

  async fetch({ client, organizationId, propertyScope }, filters, limit) {
    const today = dateOnlyToday();

    const properties = await client.property.findMany({
      where: propertyScope.propertyWhere({
        organizationId,
        ...archivedFilter(filters.scope),
        ...(filters.propertyId ? { id: filters.propertyId } : {}),
      }),
      orderBy: { name: 'asc' },
      take: limit,
      select: {
        id: true,
        name: true,
        addressLine: true,
        city: true,
        isArchived: true,
        propertyType: { select: { name: true } },
        units: {
          where: { isArchived: false },
          select: {
            leases: {
              where: { terminatedAt: null, startDate: { lte: today }, endDate: { gte: today } },
              take: 1,
              select: { monthlyRent: true },
            },
          },
        },
      },
    });

    const balances = await balancesByProperty(client, organizationId, today, propertyScope);

    return properties.map((property) => {
      const unitCount = property.units.length;
      const occupied = property.units.filter((unit) => unit.leases.length > 0);
      const rentRoll = occupied.reduce(
        (sum, unit) => sum + (toNumber(unit.leases[0]?.monthlyRent) ?? 0),
        0,
      );

      return withEntities({
        name: property.name,
        propertyType: property.propertyType.name,
        addressLine: property.addressLine,
        city: property.city,
        unitCount,
        occupiedCount: occupied.length,
        vacantCount: unitCount - occupied.length,
        occupancyRate: unitCount === 0 ? null : occupied.length / unitCount,
        rentRoll,
        openBalance: balances.get(property.name) ?? 0,
        status: property.isArchived ? 'Archived' : 'Active',
      }, [propertyEntity(property)]);
    });
  },
});

async function balancesByProperty(
  client: Parameters<typeof fetchOutstandingBills>[0],
  organizationId: string,
  asOf: Date,
  propertyScope: PropertyScope,
): Promise<Map<string, number>> {
  const bills = await fetchOutstandingBills(client, { organizationId, asOf, propertyScope });
  const balances = new Map<string, number>();

  for (const bill of bills) {
    const balance = bill.amount.minus(bill.paid).toNumber();
    balances.set(bill.propertyName, (balances.get(bill.propertyName) ?? 0) + balance);
  }
  return balances;
}
