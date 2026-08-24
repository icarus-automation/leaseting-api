import { z } from 'zod';

import { dateOnlyToday } from '../../../common/utils/date.util';
import { fetchOutstandingBills } from '../../reports/receivables.query';
import { toNumber } from './dataset-format.util';
import { SCOPE_PHRASE, archivedFilter, defineDataset, scopeSchema } from './dataset.types';

const params = z.object({ scope: scopeSchema });

/** One row per property: size, occupancy, what it bills, what it is owed. */
export const propertiesDataset = defineDataset({
  id: 'properties',
  title: 'Properties',
  summary:
    'The portfolio one row per property: address, unit count, how many are occupied or ' +
    'vacant, occupancy rate, monthly rent roll and total outstanding. Use for portfolio ' +
    'summaries, occupancy overviews, owner reports, "how are my properties doing".',
  paramsDoc: 'scope (active | archived | all)',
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
  describe: (filters) => ['one row per property', SCOPE_PHRASE[filters.scope]],

  defaultColumns: [
    'name',
    'city',
    'unitCount',
    'occupiedCount',
    'vacantCount',
    'occupancyRate',
    'rentRoll',
  ],

  async fetch(client, filters, limit) {
    const today = dateOnlyToday();

    const properties = await client.property.findMany({
      where: archivedFilter(filters.scope),
      orderBy: { name: 'asc' },
      take: limit,
      select: {
        name: true,
        addressLine: true,
        city: true,
        isArchived: true,
        propertyType: { select: { name: true } },
        units: {
          // Archived units are not stock; counting them would understate every
          // occupancy rate on the page.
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

    const balances = await balancesByProperty(client, today);

    return properties.map((property) => {
      const unitCount = property.units.length;
      const occupied = property.units.filter((unit) => unit.leases.length > 0);
      const rentRoll = occupied.reduce(
        (sum, unit) => sum + (toNumber(unit.leases[0]?.monthlyRent) ?? 0),
        0,
      );

      return {
        name: property.name,
        propertyType: property.propertyType.name,
        addressLine: property.addressLine,
        city: property.city,
        unitCount,
        occupiedCount: occupied.length,
        vacantCount: unitCount - occupied.length,
        // A property with no units has no rate — 0% would read as a problem.
        occupancyRate: unitCount === 0 ? null : occupied.length / unitCount,
        rentRoll,
        openBalance: balances.get(property.name) ?? 0,
        status: property.isArchived ? 'Archived' : 'Active',
      };
    });
  },
});

/** Property names are unique per organization, so they key this safely. */
async function balancesByProperty(
  client: Parameters<typeof fetchOutstandingBills>[0],
  asOf: Date,
): Promise<Map<string, number>> {
  const bills = await fetchOutstandingBills(client, { asOf });
  const balances = new Map<string, number>();

  for (const bill of bills) {
    const balance = bill.amount.minus(bill.paid).toNumber();
    balances.set(bill.propertyName, (balances.get(bill.propertyName) ?? 0) + balance);
  }
  return balances;
}
